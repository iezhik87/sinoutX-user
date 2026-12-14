import { reviseMemory } from './memoryVersions.js'
import { memoryIssues } from './memoryQuality.js'
import type { FastifyInstance } from 'fastify'
import { agentMemoryStore } from '../../lib/modules/service.js'
import { maskRecord } from '../../lib/recordSecrets.js'
import { Prisma, type PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { createHmac } from 'crypto'
import { getEmbeddingsConfig, getUserAISettings, saveAISettings, AI_DEFAULTS, completeOnce, embeddingsCfgFromParts, type AIProvider } from './ai.service.js'
import { embed, indexRecord } from '../../lib/embeddings.js'
import { listVisionModels, runExtraction } from '../../lib/modules/vision.js'
import { listEmbeddingModels } from '../../lib/modelCatalog.js'
import { config } from '../../config/index.js'
import { getManagedAi, getManagedKey, getManagedVision, getManagedImage, getManagedEmbeddings, managedSummary, WORKER_SLOTS } from '../../lib/managed.js'
import { getCustomTools, saveCustomTools, maskCustomTool, executeCustomTool, SKILL_BUILDER_SYSTEM, buildAssemblyUserMessage, parseAssembled, type CustomTool } from './ai.customtools.js'
import { TOOL_CATALOG } from './ai.tools.js'
import { denyIfNotMember, denyIfNotAdmin } from '../../lib/requireAccess.js'
import { getPersonalWorkspaceId } from '../../lib/personal.js'
import { writeAuditLog } from '../../lib/audit.js'

function klingBearerToken(apiKey: string): string {
  const colonIdx = apiKey.indexOf(':')
  if (colonIdx === -1) return apiKey
  const accessKey = apiKey.slice(0, colonIdx)
  const secretKey = apiKey.slice(colonIdx + 1)
  const header  = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const now     = Math.floor(Date.now() / 1000)
  const payload = Buffer.from(JSON.stringify({ iss: accessKey, exp: now + 1800, nbf: now - 5 })).toString('base64url')
  const sig     = createHmac('sha256', secretKey).update(`${header}.${payload}`).digest('base64url')
  return `${header}.${payload}.${sig}`
}

// Every value AIProvider can hold. It listed five of thirteen, so saving Groq,
// Mistral, xAI, Together, Perplexity, Google, a custom gateway — or switching to
// the built-in model — failed with a bare «Validation Error».
const providerEnum = z.enum([
  'sinoutx', 'anthropic', 'openai', 'openrouter', 'ollama', 'deepseek',
  'groq', 'mistral', 'xai', 'together', 'perplexity', 'google', 'custom',
])
const imageProviderEnum = z.enum(['pollinations', 'openai', 'openrouter', 'flux', 'stability', 'fal', 'custom'])

const aiSettingsSchema = z.object({
  provider:           providerEnum.optional(),
  resetProvider:      providerEnum.optional(),
  resetImage:         z.boolean().optional(),
  resetEmbeddings:    z.boolean().optional(),
  resetVision:        z.boolean().optional(),
  temperature:        z.number().min(0).max(2).optional(),
  maxTokens:          z.number().min(256).max(32768).optional(),
  customSystemPrompt: z.string().optional(),
  assistantName:      z.string().max(80).optional(),
  assistantPersona:   z.string().max(4000).optional(),
  enabledTools:       z.array(z.string()).optional(),
  // Per-provider config patch
  providerConfig: z.object({
    provider: providerEnum,
    apiKey:   z.string().optional(),
    baseUrl:  z.string().optional(),
    model:    z.string().optional(),
  }).optional(),
  // Image generation provider
  imageGeneration: z.object({
    provider: imageProviderEnum,
    apiKey:   z.string().optional(),
    model:    z.string().optional(),
  }).optional(),
  // Audio generation provider
  audioGeneration: z.object({
    provider: z.enum(['openai', 'elevenlabs', 'playht', 'pollinations', 'browser', 'custom']),
    apiKey:   z.string().optional(),
    model:    z.string().optional(),
    baseUrl:  z.string().optional(),
  }).optional(),
  // Embeddings provider (separate BYOK key — semantic memory recall)
  embeddings: z.object({
    provider: z.enum(['openai', 'openrouter', 'together', 'mistral', 'local', 'custom']),
    apiKey:   z.string().optional(),
    model:    z.string().optional(),
    baseUrl:  z.string().optional(),
  }).optional(),
  // Document recognition (vision/OCR). Provider stays a free string: the curated
  // list lives in lib/modules/vision.ts and is served from /modules/ocr-providers,
  // so repeating it as an enum here would be a second copy to keep in sync.
  vision: z.object({
    provider: z.string().min(1).max(64),
    apiKey:   z.string().optional(),
    model:    z.string().optional(),
    baseUrl:  z.string().optional(),
  }).optional(),
  searchRegion: z.string().optional(),
  timezone: z.string().optional(),
})

// The provider's own wording is a JSON dump aimed at a developer. Say what went
// wrong and what to do about it; keep the original only when we don't recognise it.
function humanVisionError(raw: string): string {
  const s = raw.toLowerCase()
  if (s.includes('401') || s.includes('unauthorized') || s.includes('user not found') || s.includes('invalid api key')) {
    return 'Ключ не принят провайдером. Проверьте, что скопировали его целиком и он не удалён в личном кабинете.'
  }
  if (s.includes('no endpoints') || s.includes('404') || s.includes('not a valid model') || s.includes('model_not_found')) {
    return 'Эта модель недоступна у провайдера. Выберите другую из списка.'
  }
  if (s.includes('402') || s.includes('insufficient') || s.includes('credit') || s.includes('quota') || s.includes('billing')) {
    return 'Провайдер отклонил запрос из-за нехватки средств или исчерпанной квоты. Пополните баланс.'
  }
  if (s.includes('429') || s.includes('rate limit')) {
    return 'Провайдер временно ограничил частоту запросов. Попробуйте через минуту.'
  }
  if (s.includes('403') || s.includes('forbidden') || s.includes('region') || s.includes('country')) {
    return 'Провайдер отказал в доступе — возможно, модель недоступна в вашем регионе.'
  }
  if (s.includes('timeout') || s.includes('abort')) {
    return 'Провайдер не ответил вовремя. Проверьте доступ к интернету с сервера и попробуйте снова.'
  }
  return raw.slice(0, 300)
}

function maskKey(k: string | undefined): string {
  if (!k) return ''
  return `${'*'.repeat(Math.max(0, k.length - 6))}${k.slice(-6)}`
}

function maskProviders(providers: Record<string, { apiKey?: string; baseUrl?: string; model?: string }>) {
  const result: typeof providers = {}
  for (const p of Object.keys(providers)) {
    result[p] = { ...providers[p], apiKey: maskKey(providers[p].apiKey) }
  }
  return result
}

export async function aiSettingsRoutes(app: FastifyInstance, prisma: PrismaClient) {
  // GET /ai/settings?workspaceId=xxx — load settings + tool catalog
  app.get('/ai/settings', async (req, reply) => {
    const { workspaceId } = z.object({ workspaceId: z.string() }).parse(req.query)
    if (await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply)) return
    const settings = await getUserAISettings(req.authUser!.id, prisma)
    const maskedImg = settings.imageGeneration
      ? { ...settings.imageGeneration, apiKey: maskKey(settings.imageGeneration.apiKey) }
      : undefined
    const maskedAud = settings.audioGeneration
      ? { ...settings.audioGeneration, apiKey: maskKey(settings.audioGeneration.apiKey) }
      : undefined
    const maskedEmb = settings.embeddings
      ? { ...settings.embeddings, apiKey: maskKey(settings.embeddings.apiKey) }
      : undefined
    const maskedVis = settings.vision
      ? { ...settings.vision, apiKey: maskKey(settings.vision.apiKey) }
      : undefined
    const customTools = (await getCustomTools(workspaceId, prisma)).map(maskCustomTool)
    return reply.send({
      settings: { ...settings, providers: maskProviders(settings.providers), imageGeneration: maskedImg, audioGeneration: maskedAud, embeddings: maskedEmb, vision: maskedVis },
      defaults: AI_DEFAULTS,
      catalog: TOOL_CATALOG,
      customTools,
    })
  })

  // PUT /ai/settings?workspaceId=xxx — update settings
  app.put('/ai/settings', async (req, reply) => {
    const { workspaceId } = z.object({ workspaceId: z.string() }).parse(req.query)
    if (await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply)) return
    const body = aiSettingsSchema.parse(req.body)

    // If apiKey is all-asterisks (masked, not changed) — don't overwrite
    let providerConfig = body.providerConfig
    if (providerConfig?.apiKey && /^\*+.{0,6}$/.test(providerConfig.apiKey)) {
      providerConfig = { ...providerConfig, apiKey: undefined }
    }

    let imageGeneration = body.imageGeneration
    if (imageGeneration?.apiKey && /^\*+.{0,6}$/.test(imageGeneration.apiKey)) {
      imageGeneration = { ...imageGeneration, apiKey: undefined }
    }


    let audioGeneration = body.audioGeneration
    if (audioGeneration?.apiKey && /^\*+.{0,6}$/.test(audioGeneration.apiKey)) {
      audioGeneration = { ...audioGeneration, apiKey: undefined }
    }

    let embeddings = body.embeddings
    if (embeddings?.apiKey && /^\*+.{0,6}$/.test(embeddings.apiKey)) {
      embeddings = { ...embeddings, apiKey: undefined }
    }

    let vision = body.vision
    if (vision?.apiKey && /^\*+.{0,6}$/.test(vision.apiKey)) {
      vision = { ...vision, apiKey: undefined }
    }

    const updated = await saveAISettings(req.authUser!.id, { ...body, providerConfig, imageGeneration, audioGeneration, embeddings, vision }, prisma)
    await writeAuditLog(prisma, { action: 'ai_settings.updated', workspaceId, userId: req.authUser!.id, ip: req.ip })
    const maskedImg = updated.imageGeneration
      ? { ...updated.imageGeneration, apiKey: maskKey(updated.imageGeneration.apiKey) }
      : undefined
    const maskedAudUpd = updated.audioGeneration
      ? { ...updated.audioGeneration, apiKey: maskKey(updated.audioGeneration.apiKey) }
      : undefined
    const maskedEmbUpd = updated.embeddings
      ? { ...updated.embeddings, apiKey: maskKey(updated.embeddings.apiKey) }
      : undefined
    const maskedVisUpd = updated.vision
      ? { ...updated.vision, apiKey: maskKey(updated.vision.apiKey) }
      : undefined
    return reply.send({ ok: true, settings: { ...updated, providers: maskProviders(updated.providers), imageGeneration: maskedImg, audioGeneration: maskedAudUpd, embeddings: maskedEmbUpd, vision: maskedVisUpd } })
  })

  // ── Custom tools (user-defined HTTP navыки) ─────────────────────────────────

  // GET /ai/custom-tools — list (masked secrets)
  app.get('/ai/custom-tools', async (req, reply) => {
    const { workspaceId } = z.object({ workspaceId: z.string() }).parse(req.query)
    if (await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply, { allowViewer: true })) return
    return reply.send({ tools: (await getCustomTools(workspaceId, prisma)).map(maskCustomTool) })
  })

  // POST /ai/custom-tools — create or update one (upsert by id)
  app.post('/ai/custom-tools', async (req, reply) => {
    const { workspaceId } = z.object({ workspaceId: z.string() }).parse(req.query)
    if (await denyIfNotAdmin(prisma, workspaceId, req.authUser!.id, reply)) return
    const body = z.object({ tool: z.any() }).parse(req.body)
    const incoming = { ...(body.tool as Partial<CustomTool>), createdBy: req.authUser!.id }
    const existing = await getCustomTools(workspaceId, prisma)
    const merged = [...existing.filter((t) => t.id !== incoming.id), incoming]
    const saved = await saveCustomTools(workspaceId, prisma, merged)
    await writeAuditLog(prisma, { action: 'ai_settings.updated', workspaceId, userId: req.authUser!.id, ip: req.ip })
    return reply.send({ tools: saved.map(maskCustomTool) })
  })

  // DELETE /ai/custom-tools/:id
  app.delete('/ai/custom-tools/:id', async (req, reply) => {
    const { workspaceId } = z.object({ workspaceId: z.string() }).parse(req.query)
    const { id } = z.object({ id: z.string() }).parse(req.params)
    if (await denyIfNotAdmin(prisma, workspaceId, req.authUser!.id, reply)) return
    const existing = await getCustomTools(workspaceId, prisma)
    const saved = await saveCustomTools(workspaceId, prisma, existing.filter((t) => t.id !== id))
    return reply.send({ tools: saved.map(maskCustomTool) })
  })

  // POST /ai/custom-tools/assemble — AI builds a draft from a description (+curl/docs)
  app.post('/ai/custom-tools/assemble', async (req, reply) => {
    const { workspaceId } = z.object({ workspaceId: z.string() }).parse(req.query)
    if (await denyIfNotAdmin(prisma, workspaceId, req.authUser!.id, reply)) return
    const body = z.object({ description: z.string().min(1), curl: z.string().optional(), docs: z.string().optional(), lang: z.string().optional() }).parse(req.body)
    const lang = body.lang ?? 'ru'
    const sys = SKILL_BUILDER_SYSTEM.split('{LANG}').join(lang)
    const user = buildAssemblyUserMessage({ lang, description: body.description, curl: body.curl, docs: body.docs })
    let lastErr: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const text = await completeOnce(workspaceId, sys, user, prisma)
        return reply.send({ draft: parseAssembled(text) })
      } catch (e) { lastErr = e }
    }
    return reply.status(422).send({ error: lastErr instanceof Error ? lastErr.message : 'Assembly failed' })
  })

  // POST /ai/custom-tools/test — run an (unsaved) tool with sample input
  app.post('/ai/custom-tools/test', async (req, reply) => {
    const { workspaceId } = z.object({ workspaceId: z.string() }).parse(req.query)
    if (await denyIfNotAdmin(prisma, workspaceId, req.authUser!.id, reply)) return
    const body = z.object({ tool: z.any(), input: z.record(z.any()).optional() }).parse(req.body)
    try {
      const result = await executeCustomTool(body.tool as CustomTool, body.input ?? {})
      return reply.send({ result })
    } catch (e) {
      return reply.status(422).send({ error: e instanceof Error ? e.message : 'Test failed' })
    }
  })

  // POST /ai/settings/test — test connection to provider, return available models
  // Default endpoints for the OpenAI-shaped providers, so a test needs no Base URL.
  const providerBaseUrlFor = (p: string): string => ({
    groq:       'https://api.groq.com/openai/v1',
    mistral:    'https://api.mistral.ai/v1',
    xai:        'https://api.x.ai/v1',
    together:   'https://api.together.xyz/v1',
    perplexity: 'https://api.perplexity.ai',
    google:     'https://generativelanguage.googleapis.com/v1beta/openai',
  }[p] ?? '')

  app.post('/ai/settings/test', async (req, reply) => {
    const { workspaceId } = z.object({ workspaceId: z.string().optional() }).parse(req.query)
    if (workspaceId && await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply)) return
    // Any provider, not the five that happened to have a hand-written branch:
    // rejecting the rest with a 400 made the button look broken rather than the
    // provider unsupported.
    const body = z.object({
      provider: z.string().min(1).max(64),
      apiKey:   z.string().optional(),
      baseUrl:  z.string().optional(),
      model:    z.string().optional(),
      slot:     z.enum(['ai', 'vision', 'code', 'codeLight', 'codeStrong', 'codeRouter', ...Object.values(WORKER_SLOTS)]).optional(),
    }).parse(req.body)

    const { provider, baseUrl, model } = body

    // If the key looks masked (sent back from GET), resolve the real key from DB.
    // A BLANK key means the same thing on reopening a saved slot: the form never
    // shows a stored key, so «Change» must fall back to it to list models again.
    let apiKey = body.apiKey
    if (apiKey && /^\*+.{0,6}$/.test(apiKey)) apiKey = undefined
    if (workspaceId && !apiKey) {
      const stored = await getUserAISettings(req.authUser!.id, prisma)
      apiKey = stored.providers?.[provider as AIProvider]?.apiKey
    }
    // Admin managed-slot flow (no workspaceId): "Connect" with a blank key means
    // "keep testing the already-saved one" — without this, changing only the
    // model forces re-pasting a working key just to see the model list again.
    if (!workspaceId && !apiKey && body.slot) {
      if (req.authUser?.role !== 'OWNER' && req.authUser?.role !== 'ADMIN') return reply.status(403).send({ error: 'Admin access required' })
      if (body.slot !== 'ai' && body.slot !== 'vision') {
        apiKey = getManagedKey(body.slot, provider)
      } else {
        const managed = body.slot === 'vision' ? getManagedVision() : getManagedAi()
        if (managed?.provider === provider) apiKey = managed.apiKey
      }
    }

    try {
      if (provider === 'ollama') {
        // Ollama: GET /api/tags — lists installed models
        const base = (baseUrl ?? 'http://host.docker.internal:11434').replace(/\/v1\/?$/, '')
        const res  = await fetch(`${base}/api/tags`, {
          signal: AbortSignal.timeout(5_000),
        })
        if (!res.ok) return reply.send({ ok: false, error: `Ollama responded with HTTP ${res.status}` })
        const data = await res.json() as { models?: Array<{ name: string; size: number; modified_at: string }> }
        const models = (data.models ?? []).map((m) => ({ id: m.name, label: m.name }))
        return reply.send({ ok: true, models, message: `Ollama доступна. Найдено ${models.length} моделей.` })
      }

      if (provider === 'openrouter') {
        if (!apiKey) return reply.send({ ok: false, error: 'API ключ обязателен для OpenRouter' })
        const res = await fetch('https://openrouter.ai/api/v1/models', {
          headers: { 'Authorization': `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) {
          const err = await res.text()
          return reply.send({ ok: false, error: `OpenRouter: ${res.status} — ${err.slice(0, 200)}` })
        }
        const data = await res.json() as { data?: Array<{ id: string; name: string; context_length: number }> }
        const models = (data.data ?? [])
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((m) => ({ id: m.id, label: `${m.name ?? m.id} (ctx: ${m.context_length ?? '?'})` }))
        return reply.send({ ok: true, models, message: `OpenRouter подключён. Доступно ${models.length} моделей.` })
      }

      if (provider === 'openai') {
        if (!apiKey) return reply.send({ ok: false, error: 'API ключ обязателен для OpenAI' })
        const base = (baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')
        const res  = await fetch(`${base}/models`, {
          headers: { 'Authorization': `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) {
          const err = await res.text()
          return reply.send({ ok: false, error: `OpenAI: ${res.status} — ${err.slice(0, 200)}` })
        }
        const data = await res.json() as { data?: Array<{ id: string }> }
        const models = (data.data ?? [])
          .filter((m) => m.id.startsWith('gpt') || m.id.startsWith('o1') || m.id.startsWith('o3') || m.id.startsWith('o4'))
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((m) => ({ id: m.id, label: m.id }))
        return reply.send({ ok: true, models, message: `OpenAI подключена. GPT-моделей: ${models.length}.` })
      }

      if (provider === 'deepseek') {
        if (!apiKey) return reply.send({ ok: false, error: 'API ключ обязателен для DeepSeek' })
        // DeepSeek models endpoint is at root, not under /v1
        const base = (baseUrl ?? 'https://api.deepseek.com/v1')
          .replace(/\/$/, '')
          .replace(/\/v1$/, '')
        const res  = await fetch(`${base}/models`, {
          headers: { 'Authorization': `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) {
          const err = await res.text()
          return reply.send({ ok: false, error: `DeepSeek: ${res.status} — ${err.slice(0, 200)}` })
        }
        const data = await res.json() as { data?: Array<{ id: string }> }
        const models = (data.data ?? [])
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((m) => ({ id: m.id, label: m.id }))
        return reply.send({ ok: true, models, message: `DeepSeek подключён. Моделей: ${models.length}.` })
      }

      if (provider === 'anthropic') {
        if (!apiKey) return reply.send({ ok: false, error: 'API ключ обязателен для Anthropic' })
        // Make a minimal test request — list models endpoint
        const res = await fetch('https://api.anthropic.com/v1/models', {
          headers: {
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) {
          const err = await res.text()
          const parsed = (() => { try { return JSON.parse(err) } catch { return null } })()
          const msg = parsed?.error?.message ?? err.slice(0, 200)
          return reply.send({ ok: false, error: `Anthropic: ${res.status} — ${msg}` })
        }
        const data = await res.json() as { data?: Array<{ id: string; display_name: string }> }
        const models = (data.data ?? []).map((m) => ({
          id: m.id,
          label: m.display_name ?? m.id,
        }))
        const currentModel = model ?? 'claude-sonnet-4-6'
        const hasModel = models.some((m) => m.id === currentModel) || models.length === 0
        return reply.send({
          ok: true,
          models,
          message: `Anthropic подключена.${hasModel ? '' : ` Модель ${currentModel} не найдена в списке.`}`,
        })
      }

      // Everyone else speaks the OpenAI shape: GET {baseUrl}/models with a bearer
      // token. Groq, Mistral, xAI, Together, Google's compat endpoint, a custom
      // gateway — all answer this, and the ones that do not say so themselves.
      const base = (baseUrl || providerBaseUrlFor(provider)).replace(/\/$/, '')
      if (!base) return reply.send({ ok: false, error: 'Укажите Base URL для этого провайдера' })
      if (!apiKey) return reply.send({ ok: false, error: `API ключ обязателен для ${provider}` })

      const res = await fetch(`${base}/models`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) {
        const err = await res.text()
        return reply.send({ ok: false, error: `${provider}: ${res.status} — ${err.slice(0, 200)}` })
      }
      const data = await res.json() as { data?: Array<{ id: string }> }
      const models = (data.data ?? [])
        .map((m) => ({ id: m.id, label: m.id }))
        .sort((a, b) => a.id.localeCompare(b.id))
      return reply.send({ ok: true, models, message: `${provider}: подключено, моделей ${models.length}.` })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('ECONNREFUSED') || msg.includes('ENOTFOUND')) {
        return reply.send({ ok: false, error: `Не удаётся подключиться. Проверь что ${provider === 'ollama' ? 'Ollama запущена' : 'URL правильный'}.` })
      }
      if (msg.includes('timeout') || msg.includes('TimeoutError')) {
        return reply.send({ ok: false, error: 'Превышено время ожидания. Сервис недоступен.' })
      }
      return reply.send({ ok: false, error: msg.slice(0, 300) })
    }
  })

  // GET /ai/settings/models — list known models per provider
  app.get('/ai/settings/models', async (_req, reply) => {
    const managedAi = getManagedAi()
    return reply.send({
      // The managed provider is only offered when this server actually has a key
      // for it. Nothing here reveals the key — only that one exists, and which
      // model stands behind the name (disclosing it is honest, and required:
      // the data goes to a third party).
      // Only whether a built-in mode exists. Which models stand behind it is the
      // operator's business and lives in the admin panel; the settings screen no
      // longer names them.
      managed: { available: managedSummary().available },
      sinoutx: managedAi ? [{ id: managedAi.model, label: `SinoutX (${managedAi.model})` }] : [],
      anthropic: [
        { id: 'claude-sonnet-5',              label: 'Claude Sonnet 5 (баланс, рекоменд.)' },
        { id: 'claude-opus-4-8',              label: 'Claude Opus 4.8 (макс. качество)' },
        { id: 'claude-haiku-4-5',             label: 'Claude Haiku 4.5 (быстрый/дешёвый)' },
        { id: 'claude-fable-5',               label: 'Claude Fable 5 (топ, дорогой)' },
        { id: 'claude-opus-4-6',              label: 'Claude Opus 4.6' },
        { id: 'claude-sonnet-4-6',            label: 'Claude Sonnet 4.6' },
      ],
      openai: [
        { id: 'gpt-4o',          label: 'GPT-4o' },
        { id: 'gpt-4o-mini',     label: 'GPT-4o Mini' },
        { id: 'gpt-4-turbo',     label: 'GPT-4 Turbo' },
        { id: 'gpt-3.5-turbo',   label: 'GPT-3.5 Turbo' },
        { id: 'o3',              label: 'o3' },
        { id: 'o4-mini',         label: 'o4-mini' },
      ],
      // Last-resort list, used only when OpenRouter itself cannot be asked. Kept
      // short and checked against the live catalogue — a stale id here sends the
      // user to a model that answers «no endpoints found».
      openrouter: [
        { id: 'openai/gpt-4o',        label: 'GPT-4o (via OR)' },
        { id: 'deepseek/deepseek-r1', label: 'DeepSeek R1 (via OR)' },
        { id: 'qwen/qwen3-235b-a22b', label: 'Qwen3 235B (via OR)' },
      ],
      ollama: [
        { id: 'llama3.2',    label: 'Llama 3.2' },
        { id: 'llama3.1',    label: 'Llama 3.1' },
        { id: 'mistral',     label: 'Mistral' },
        { id: 'qwen2.5',     label: 'Qwen 2.5' },
        { id: 'phi4',        label: 'Phi-4' },
        { id: 'gemma3',      label: 'Gemma 3' },
        { id: 'deepseek-r1', label: 'DeepSeek R1' },
      ],
      deepseek: [
        { id: 'deepseek-v4-pro',   label: 'DeepSeek V4 Pro' },
        { id: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash (дешевле, слабее на инструментах)' },
      ],
      imageModels: {
        pollinations: [
          { id: 'flux',         label: 'FLUX (по умолчанию)' },
          { id: 'flux-realism', label: 'FLUX Realism' },
          { id: 'flux-anime',   label: 'FLUX Anime' },
          { id: 'flux-3d',      label: 'FLUX 3D' },
          { id: 'turbo',        label: 'Turbo (быстрый)' },
        ],
        openai: [
          { id: 'dall-e-3', label: 'DALL-E 3' },
          { id: 'dall-e-2', label: 'DALL-E 2' },
        ],
        openrouter: [
            { id: 'openai/gpt-5-image',                       label: 'GPT-5 Image (via OR)' },
          { id: 'openai/gpt-5-image-mini',                  label: 'GPT-5 Image Mini (via OR)' },
          { id: 'google/gemini-2.5-flash-image',            label: 'Gemini 2.5 Flash Image (via OR)' },
          { id: 'google/gemini-3-pro-image-preview',        label: 'Gemini 3 Pro Image (via OR)' },
        ],
        flux: [
          { id: 'flux-pro-1.1',   label: 'FLUX 1.1 Pro (лучший)' },
          { id: 'flux-pro',       label: 'FLUX Pro' },
          { id: 'flux-dev',       label: 'FLUX Dev' },
          { id: 'flux-schnell',   label: 'FLUX Schnell (быстрый)' },
        ],
        stability: [
          { id: 'stable-image-ultra', label: 'Stable Image Ultra (лучший)' },
          { id: 'stable-image-core',  label: 'Stable Image Core' },
          { id: 'stable-diffusion-3', label: 'Stable Diffusion 3' },
        ],
        fal: [
          { id: 'fal-ai/flux/schnell',      label: 'FLUX.1 Schnell (быстрый, бесплатный)' },
          { id: 'fal-ai/flux/dev',          label: 'FLUX.1 Dev' },
          { id: 'fal-ai/flux-pro',          label: 'FLUX.1 Pro (лучший)' },
          { id: 'fal-ai/flux-pro/v1.1',     label: 'FLUX.1.1 Pro' },
          { id: 'fal-ai/stable-diffusion-v35-large', label: 'Stable Diffusion 3.5 Large' },
          { id: 'fal-ai/aura-flow',         label: 'AuraFlow' },
          { id: 'fal-ai/recraft-v3',        label: 'Recraft V3' },
        ],
      },
    })
  })

  // POST /ai/settings/test-image — test image provider connection
  app.post('/ai/settings/test-image', async (req, reply) => {
    const { workspaceId } = z.object({ workspaceId: z.string().optional() }).parse(req.query)
    if (workspaceId && await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply)) return
    const body = z.object({
      provider: imageProviderEnum,
      apiKey:   z.string().optional(),
      slot:     z.literal('image').optional(),
    }).parse(req.body)

    // A masked key means «unchanged», a blank one means «use the stored one»:
    // reopening a saved slot must list models without retyping the key.
    let apiKey = body.apiKey
    if (apiKey && /^\*+.{0,6}$/.test(apiKey)) apiKey = undefined
    if (workspaceId && !apiKey) {
      const stored = await getUserAISettings(req.authUser!.id, prisma)
      if (stored.imageGeneration?.provider === body.provider) apiKey = stored.imageGeneration.apiKey
    }
    if (!workspaceId && !apiKey && body.slot === 'image') {
      const managed = getManagedImage()
      if (managed?.provider === body.provider) apiKey = managed.apiKey
    }

    try {
      if (body.provider === 'pollinations') {
        return reply.send({ ok: true, message: 'Pollinations доступна — бесплатно, без ключа.' })
      }

      if (!apiKey) return reply.send({ ok: false, error: 'API ключ обязателен' })

      if (body.provider === 'openai') {
        const res = await fetch('https://api.openai.com/v1/models', {
          headers: { 'Authorization': `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) {
          const err = await res.text()
          return reply.send({ ok: false, error: `OpenAI: ${res.status} — ${err.slice(0, 200)}` })
        }
        const data = await res.json() as { data?: Array<{ id: string }> }
        const models = (data.data ?? [])
          .filter((m) => m.id.startsWith('dall-e'))
          .map((m) => ({ id: m.id, label: m.id }))
        return reply.send({ ok: true, models, message: `OpenAI подключена. DALL-E моделей: ${models.length}.` })
      }

      if (body.provider === 'openrouter') {
        const res = await fetch('https://openrouter.ai/api/v1/models', {
          headers: { 'Authorization': `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(10_000),
        })
        if (res.status === 401 || res.status === 403) return reply.send({ ok: false, error: 'OpenRouter: неверный API ключ' })
        if (!res.ok) return reply.send({ ok: false, error: `OpenRouter: HTTP ${res.status}` })
        const data = await res.json() as { data?: Array<{ id: string; name?: string; architecture?: { output_modalities?: string[] } }> }
        // Ask the model what it EMITS. The previous test guessed from the name
        // («image», «flux», «dall-e»…), which happens to be right today and
        // silently misses the first image model named something else.
        const models = (data.data ?? [])
          .filter((m) => m.architecture?.output_modalities?.includes('image'))
          // The auto-routers claim every modality but choose a model per request.
          .filter((m) => !m.id.startsWith('openrouter/'))
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((m) => ({ id: m.id, label: m.name ?? m.id }))
        return reply.send({ ok: true, models, message: `OpenRouter подключён. Найдено ${models.length} image-моделей.` })
      }

      if (body.provider === 'flux') {
        // Black Forest Labs direct API — check account/models
        const res = await fetch('https://api.us1.bfl.ai/v1/get_result?id=00000000-0000-0000-0000-000000000000', {
          headers: { 'X-Key': apiKey },
          signal: AbortSignal.timeout(10_000),
        })
        // 404 on fake task = valid key; 401/403 = invalid key
        if (res.status === 401 || res.status === 403) {
          return reply.send({ ok: false, error: `FLUX (BFL): ${res.status} — неверный API ключ` })
        }
        return reply.send({ ok: true, message: 'FLUX (Black Forest Labs) подключён. Ключ действителен.' })
      }

      if (body.provider === 'stability') {
        const res = await fetch('https://api.stability.ai/v1/user/account', {
          headers: { 'Authorization': `Bearer ${apiKey}`, 'Accept': 'application/json' },
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) {
          const err = await res.text()
          return reply.send({ ok: false, error: `Stability AI: ${res.status} — ${err.slice(0, 200)}` })
        }
        const data = await res.json() as { email?: string; credits?: number }
        return reply.send({ ok: true, message: `Stability AI подключена. Баланс: ${data.credits?.toFixed(2) ?? '?'} credits.` })
      }

      if (body.provider === 'fal') {
        const res = await fetch('https://fal.run/fal-ai/flux/schnell', {
          method: 'POST',
          headers: { 'Authorization': `Key ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: 'test', num_images: 1, image_size: 'square_hd' }),
          signal: AbortSignal.timeout(15_000),
        })
        if (res.status === 401 || res.status === 403) return reply.send({ ok: false, error: 'fal.ai: неверный API ключ' })
        if (!res.ok) {
          const err = await res.text()
          return reply.send({ ok: false, error: `fal.ai: ${res.status} — ${err.slice(0, 200)}` })
        }
        return reply.send({ ok: true, message: 'fal.ai подключён. Ключ действителен.' })
      }

      return reply.send({ ok: false, error: 'Неизвестный провайдер' })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('timeout') || msg.includes('TimeoutError')) return reply.send({ ok: false, error: 'Превышено время ожидания.' })
      return reply.send({ ok: false, error: msg.slice(0, 300) })
    }
  })

  // POST /ai/settings/test-vision — the provider's live vision-model list, and,
  // when a model is named, a real call to prove that key + model actually work.
  // Both in one round trip: the settings screen needs the list to offer, and the
  // Save button must never store a combination that cannot read a document.
  app.post('/ai/settings/test-vision', async (req, reply) => {
    const { workspaceId } = z.object({ workspaceId: z.string().optional() }).parse(req.query)
    if (workspaceId && await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply)) return
    const body = z.object({
      provider: z.string().min(1).max(64),
      apiKey:   z.string().optional(),
      baseUrl:  z.string().optional(),
      model:    z.string().optional(),
      slot:     z.literal('vision').optional(),
    }).parse(req.body)

    // The form never re-sends a key it only ever showed masked; fall back to the
    // one already stored — for a user, his own; for an admin, the instance's.
    let apiKey = body.apiKey
    if (apiKey && /^\*+.{0,6}$/.test(apiKey)) apiKey = undefined
    if (!apiKey && workspaceId) {
      const stored = await getUserAISettings(req.authUser!.id, prisma)
      if (stored.vision?.provider === body.provider) apiKey = stored.vision.apiKey
    }
    if (!apiKey && !workspaceId && body.slot === 'vision') {
      const managed = getManagedVision()
      if (managed?.provider === body.provider) apiKey = managed.apiKey
    }

    const models = await listVisionModels(body.provider, apiKey, body.baseUrl)

    // Listing only — the screen is still being filled in.
    if (!body.model) return reply.send({ ok: true, models })

    if (!apiKey) return reply.send({ ok: false, error: 'Нужен API-ключ', models })
    try {
      // A text-only probe: it reaches the same endpoint the recogniser will use,
      // so a dead key (401) or a retired model id (404) surfaces here, at Save,
      // instead of when the user sends his first document.
      await runExtraction({ provider: body.provider, model: body.model, apiKey, baseUrl: body.baseUrl }, {}, 'ping')
      return reply.send({ ok: true, models })
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e)
      return reply.send({ ok: false, error: humanVisionError(raw), models })
    }
  })

  // POST /ai/settings/test-embeddings — test the embeddings provider
  app.post('/ai/settings/test-embeddings', async (req, reply) => {
    const { workspaceId } = z.object({ workspaceId: z.string().optional() }).parse(req.query)
    if (workspaceId && await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply)) return
    const body = z.object({
      provider: z.enum(['openai', 'openrouter', 'together', 'mistral', 'local', 'custom']),
      apiKey:   z.string().optional(),
      baseUrl:  z.string().optional(),
      model:    z.string().optional(),
      slot:     z.literal('embeddings').optional(),
    }).parse(req.body)

    // Same rule as the other slots: blank = fall back to what is stored.
    let apiKey = body.apiKey
    if (apiKey && /^\*+.{0,6}$/.test(apiKey)) apiKey = undefined
    if (workspaceId && !apiKey) {
      const stored = await getUserAISettings(req.authUser!.id, prisma)
      if (stored.embeddings?.provider === body.provider) apiKey = stored.embeddings.apiKey
    }
    if (!workspaceId && !apiKey && body.slot === 'embeddings') {
      const managed = getManagedEmbeddings()
      if (managed) apiKey = managed.apiKey
    }
    // The embedder that runs inside the stack has no key and needs none —
    // demanding one here is what made the whole local path unreachable.
    if (!apiKey && body.provider !== 'local') {
      return reply.send({ ok: false, error: 'API ключ обязателен' })
    }

    // Ask the provider which embedding models it actually serves. The list we
    // used to ship went stale: both OpenRouter ids in it were retired, and
    // OpenRouter now offers no embedding model at all.
    const models = await listEmbeddingModels(body.provider, apiKey, body.baseUrl)

    // Listing only — the form is still being filled in.
    if (!body.model) {
      return reply.send({
        ok: true,
        models,
        ...(models.length ? {} : { error: 'Этот провайдер не отдаёт моделей эмбеддингов — впишите id вручную или выберите другого.' }),
      })
    }

    const cfg = embeddingsCfgFromParts(body.provider, apiKey ?? '', body.baseUrl, body.model)
    try {
      const vecs = await embed(['ping'], cfg)
      if (!vecs || !vecs[0]?.length) {
        return reply.send({ ok: false, models, error: `Эмбеддинг не получен. Проверьте ключ/модель/URL (${cfg.baseUrl}/embeddings, model=${cfg.model}).` })
      }
      return reply.send({ ok: true, models, message: `OK — ${cfg.model}, размерность ${vecs[0].length}` })
    } catch (e) {
      return reply.send({ ok: false, error: e instanceof Error ? e.message : 'Ошибка соединения' })
    }
  })

  // POST /ai/settings/test-audio — test audio/TTS provider connection
  app.post('/ai/settings/test-audio', async (req, reply) => {
    const { workspaceId } = z.object({ workspaceId: z.string().optional() }).parse(req.query)
    if (workspaceId && await denyIfNotMember(prisma, workspaceId, req.authUser!.id, reply)) return
    const body = z.object({
      provider: z.enum(['openai', 'elevenlabs', 'playht', 'pollinations', 'browser', 'custom']),
      apiKey:   z.string().optional(),
      baseUrl:  z.string().optional(),
    }).parse(req.body)

    let apiKey = body.apiKey
    if (workspaceId && apiKey && /^\*+.{0,6}$/.test(apiKey)) {
      const stored = await getUserAISettings(req.authUser!.id, prisma)
      apiKey = stored.audioGeneration?.apiKey ?? apiKey
    }

    if (body.provider === 'browser') {
      return reply.send({ ok: true, message: 'Browser TTS: использует встроенный синтез речи браузера.' })
    }

    if (!apiKey) return reply.send({ ok: false, error: 'API ключ обязателен' })

    try {
      if (body.provider === 'elevenlabs') {
        const res = await fetch('https://api.elevenlabs.io/v1/user/subscription', {
          headers: { 'xi-api-key': apiKey! },
          signal: AbortSignal.timeout(10_000),
        })
        if (res.status === 401 || res.status === 403) {
          // If key is valid but lacks permissions, the error status is "missing_permissions"
          // An invalid key returns "invalid_api_key"
          let body_text = ''
          try { body_text = await res.text() } catch { /* ignore */ }
          if (body_text.includes('missing_permissions')) {
            return reply.send({ ok: true, message: 'ElevenLabs подключён. Ключ действителен.' })
          }
          return reply.send({ ok: false, error: 'ElevenLabs: неверный API ключ' })
        }
        if (!res.ok) {
          const err = await res.text()
          return reply.send({ ok: false, error: `ElevenLabs: ${res.status} — ${err.slice(0, 200)}` })
        }
        const data = await res.json() as { tier?: string; character_limit?: number; character_count?: number }
        const remaining = (data.character_limit ?? 0) - (data.character_count ?? 0)
        return reply.send({ ok: true, message: `ElevenLabs подключён (${data.tier ?? '?'}). Символов осталось: ${remaining.toLocaleString()}.` })
      }

      if (body.provider === 'playht') {
        const [userId, secretKey] = (apiKey ?? '').split(':')
        if (!userId || !secretKey) return reply.send({ ok: false, error: 'PlayHT: формат ключа — userId:secretKey' })
        const res = await fetch('https://api.play.ht/api/v2/cloned-voices', {
          headers: { 'Authorization': `Bearer ${secretKey}`, 'X-User-ID': userId },
          signal: AbortSignal.timeout(10_000),
        })
        if (res.status === 401 || res.status === 403) return reply.send({ ok: false, error: 'PlayHT: неверный API ключ' })
        if (!res.ok) {
          const err = await res.text()
          return reply.send({ ok: false, error: `PlayHT: ${res.status} — ${err.slice(0, 200)}` })
        }
        return reply.send({ ok: true, message: 'PlayHT подключён. Ключ действителен.' })
      }

      if (body.provider === 'pollinations') {
        const res = await fetch('https://api.streamelements.com/kappa/v2/speech?voice=Tatyana&text=test', {
          signal: AbortSignal.timeout(15_000),
        })
        if (!res.ok) {
          const err = await res.text()
          return reply.send({ ok: false, error: `StreamElements TTS: ${res.status} — ${err.slice(0, 200)}` })
        }
        return reply.send({ ok: true, message: 'StreamElements TTS подключён. API ключ не требуется.' })
      }

      if (body.provider === 'openai' || body.provider === 'custom') {
        const base = (body.provider === 'custom' && body.baseUrl) ? body.baseUrl.replace(/\/$/, '') : 'https://api.openai.com/v1'
        const res = await fetch(`${base}/models`, {
          headers: { 'Authorization': `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(10_000),
        })
        if (res.status === 401 || res.status === 403) return reply.send({ ok: false, error: 'OpenAI TTS: неверный API ключ' })
        if (!res.ok) {
          const err = await res.text()
          return reply.send({ ok: false, error: `OpenAI TTS: ${res.status} — ${err.slice(0, 200)}` })
        }
        const label = body.provider === 'custom' ? 'Custom TTS' : 'OpenAI TTS'
        return reply.send({ ok: true, message: `${label} подключён. Ключ действителен.` })
      }

      return reply.send({ ok: false, error: 'Неизвестный провайдер' })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('timeout') || msg.includes('TimeoutError')) return reply.send({ ok: false, error: 'Превышено время ожидания.' })
      return reply.send({ ok: false, error: msg.slice(0, 300) })
    }
  })

  // Only the authenticated owner's personal space. Never trust a workspace
  // or collection id supplied by a client for this view.
  app.get('/ai/memory', async (req, reply) => {
    const { kind, q, offset } = z.object({
      kind: z.enum(['core','facts','entities','episodes','code','review']).default('facts'),
      q: z.string().trim().max(200).default(''),
      offset: z.coerce.number().int().min(0).default(0),
    }).parse(req.query)
    const wsId = await getPersonalWorkspaceId(prisma, req.authUser!.id)
    if (!wsId) return reply.status(404).send({ error: 'Personal space not found' })
    if (await denyIfNotAdmin(prisma, wsId, req.authUser!.id, reply)) return
    const store = await agentMemoryStore(prisma, wsId)
    const ids = Object.fromEntries((store?.collections ?? []).map(c => [c.key, c.id]))
    if (kind === 'review') {
      const rows = await prisma.$queryRaw<Array<{ id: string; data: Prisma.JsonValue; updatedAt: Date }>>`
        SELECT id, data, updated_at AS "updatedAt" FROM collection_records
        WHERE collection_id IN (${ids.core ?? null}, ${ids.facts ?? null})
          AND COALESCE(data->>'_superseded','') = ''
          AND COALESCE(data->>'topic','') NOT LIKE 'code:%'
        ORDER BY updated_at DESC, id DESC`
      const issues = memoryIssues(rows)
      const selected = rows.filter(r => issues.has(r.id))
      // Keep the entire group in search results when one version matches.
      const matches = (r: typeof rows[number]) => JSON.stringify(maskRecord(r).data).toLowerCase().includes(q.toLowerCase())
      const groups = new Set(q ? selected.filter(matches).map(r => issues.get(r.id)!.group) : [])
      const items = selected.filter(r => !q || (issues.get(r.id)!.group ? groups.has(issues.get(r.id)!.group) : matches(r)))
        .map(r => ({ ...maskRecord(r), ...issues.get(r.id)! }))
        .sort((a,b) => a.issue.localeCompare(b.issue) || a.group.localeCompare(b.group))
      return { items: items.slice(offset,offset+40).map(({group, ...item}) => item), more: items.length > offset+40 }
    }
    const tab = kind === 'code' ? 'facts' : kind
    if (!ids[tab]) return { items: [], more: false }
    const rows = await prisma.$queryRaw<Array<{ id: string; data: Prisma.JsonValue; updatedAt: Date }>>`
      SELECT id, data, updated_at AS "updatedAt" FROM collection_records
      WHERE collection_id = ${ids[tab]}
        AND COALESCE(data->>'_superseded','') = ''
        AND (COALESCE(data->>'topic','') LIKE 'code:%') = ${kind === 'code'}
        AND strpos(lower(data::text),lower(${q})) > 0
      ORDER BY CASE WHEN ${kind === 'core'} AND data->>'pinned' IN ('true','yes') THEN 0 ELSE 1 END,
        updated_at DESC, id DESC LIMIT 41 OFFSET ${offset}`
    return { items: rows.slice(0,40).map(maskRecord), more: rows.length > 40 }
  })

  app.post('/ai/memory', async (req, reply) => {
    const { text, key, pinned } = z.object({
      text: z.string().trim().min(1).max(4000),
      key: z.string().trim().min(1).max(100).optional(), pinned: z.boolean().default(true),
    }).parse(req.body)
    const wsId = await getPersonalWorkspaceId(prisma, req.authUser!.id)
    if (!wsId) return reply.status(404).send({ error: 'Personal space not found' })
    if (await denyIfNotAdmin(prisma, wsId, req.authUser!.id, reply)) return
    const store = await agentMemoryStore(prisma, wsId, true)
    const collectionId = store?.collections.find(c => c.key === (key ? 'core' : 'facts'))?.id
    if (!collectionId) return reply.status(503).send({ error: 'Memory unavailable' })
    const saved = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM collections WHERE id = ${collectionId} FOR UPDATE`
      const [existing] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM collection_records WHERE collection_id = ${collectionId}
        AND lower(trim(data->>${key ? 'key' : 'text'}::text)) = lower(${key ?? text}) AND COALESCE(data->>'_superseded','') = ''
        AND COALESCE(data->>'topic','') NOT LIKE 'code:%' LIMIT 1`
      if (existing) return null
      return tx.collectionRecord.create({ data: { collectionId, createdBy: req.authUser!.id,
        data: key ? { key, content: text, pinned: pinned ? 'yes' : 'no' }
          : { text, source: 'user', importance: 'medium', date: new Date().toISOString() } } })
    })
    if (saved) void getEmbeddingsConfig(wsId, prisma).then(cfg => cfg && indexRecord(prisma, saved, wsId, cfg)).catch(() => {})
    return { duplicate: !saved }
  })

  app.post('/ai/memory/revise', async (req, reply) => {
    const { kind, entries, text, pinned } = z.object({
      kind: z.enum(['facts','core','entities']),
      entries: z.array(z.object({ id: z.string().min(1).max(100), updatedAt: z.string().datetime() })).min(1).max(40),
      text: z.string().trim().min(1).max(16000), pinned: z.boolean().optional(),
    }).parse(req.body)
    if (entries.length > 1 && kind !== 'facts') return reply.status(400).send({ error: 'Only facts can be merged' })
    const wsId = await getPersonalWorkspaceId(prisma, req.authUser!.id)
    if (!wsId) return reply.status(404).send({ error: 'Personal space not found' })
    if (await denyIfNotAdmin(prisma, wsId, req.authUser!.id, reply)) return
    const store = await agentMemoryStore(prisma, wsId)
    const collectionId = store?.collections.find(c => c.key === kind)?.id
    if (!collectionId) return reply.status(404).send({ error: 'Memory unavailable' })
    const field = kind === 'core' ? 'content' : kind === 'entities' ? 'attributes' : 'text'
    const saved = await reviseMemory(prisma, collectionId, entries, text, field, pinned)
    if (!saved) return reply.status(409).send({ error: 'Selection changed' })
    void getEmbeddingsConfig(wsId, prisma).then(cfg => cfg && indexRecord(prisma, saved, wsId, cfg)).catch(() => {})
    return { id: saved.id }
  })

  app.get('/ai/memory/history', async (req, reply) => {
    const { id, offset, code } = z.object({
      code: z.literal('1').optional(),
      id: z.string().min(1).max(100), offset: z.coerce.number().int().min(0).default(0),
    }).parse(req.query)
    const wsId = await getPersonalWorkspaceId(prisma, req.authUser!.id)
    if (!wsId) return reply.status(404).send({ error: 'Personal space not found' })
    if (await denyIfNotAdmin(prisma, wsId, req.authUser!.id, reply)) return
    const store = await agentMemoryStore(prisma, wsId)
    const ids = store?.collections.filter(c => ['core','facts','entities'].includes(c.key)).map(c => c.id)
    const row = ids?.length && await prisma.collectionRecord.findFirst({
      where: { id, collectionId: { in: ids } },
      select: { data: true, revisions: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 21, skip: offset } },
    })
    const data = row && row.data as Prisma.JsonObject
    if (!row || !data || data._superseded || String(data.topic).startsWith('code:') !== !!code) {
      return reply.status(404).send({ error: 'Memory unavailable' })
    }
    return { items: row.revisions.slice(0,20), more: row.revisions.length > 20 }
  })

  app.post('/ai/memory/code/restore', async (req,reply) => {
    const {id,updatedAt,revisionId} = z.object({
      id:z.string().min(1).max(100), updatedAt:z.string().datetime(), revisionId:z.string().min(1).max(100),
    }).parse(req.body)
    const wsId = await getPersonalWorkspaceId(prisma,req.authUser!.id)
    if (!wsId) return reply.status(404).send({error:'Personal space not found'})
    if (await denyIfNotAdmin(prisma,wsId,req.authUser!.id,reply)) return
    const store = await agentMemoryStore(prisma,wsId)
    const collectionId = store?.collections.find(c=>c.key==='facts')?.id
    if (!collectionId) return reply.status(404).send({error:'Memory unavailable'})
    const restored = await prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM collections WHERE id = ${collectionId} FOR UPDATE`
      const [record] = await tx.$queryRaw<{data:Prisma.JsonObject;updatedAt:Date}[]>`
        SELECT data,updated_at AS "updatedAt" FROM collection_records WHERE collection_id=${collectionId}
        AND id=${id} AND data->>'topic' LIKE 'code:%' AND COALESCE(data->>'_superseded','')='' FOR UPDATE`
      if (!record || record.updatedAt.toISOString()!==updatedAt || typeof record.data.text!=='string') return false
      const revision = await tx.memoryRevision.findFirst({where:{id:revisionId,recordId:id,action:'code'}})
      if (!revision) return false
      await tx.memoryRevision.create({data:{recordId:id,action:'code',text:record.data.text}})
      await tx.collectionRecord.update({where:{id},data:{data:{...record.data,text:revision.text,date:new Date().toISOString()}}})
      await tx.recordEmbedding.deleteMany({where:{recordId:id}})
      return true
    })
    if (!restored) return reply.status(409).send({error:'Selection changed'})
    return {ok:true}
  })

  // Copy selected Code entries, keeping the originals. The target is a
  // namespace in this same owner's storage, never a remote workspace or path.
  app.post('/ai/memory/code/copy', async (req, reply) => {
    const { topic, entries } = z.object({
      topic: z.string().trim().max(512).regex(/^code:[^/\\\r\n]+@[a-f0-9]{16}$/),
      entries: z.array(z.object({
        id: z.string().min(1).max(100), updatedAt: z.string().datetime(),
        title: z.string().trim().min(1).max(500),
      })).min(1).max(40),
    }).parse(req.body)
    const wsId = await getPersonalWorkspaceId(prisma, req.authUser!.id)
    if (!wsId) return reply.status(404).send({ error: 'Personal space not found' })
    if (await denyIfNotAdmin(prisma, wsId, req.authUser!.id, reply)) return
    const store = await agentMemoryStore(prisma, wsId)
    const collectionId = store?.collections.find(c => c.key === 'facts')?.id
    if (!collectionId) return reply.status(404).send({ error: 'Memory unavailable' })
    const result = await prisma.$transaction(async tx => {
      // Same lock as MCP writes. Check the whole selection before creating any copies.
      await tx.$queryRaw`SELECT id FROM collections WHERE id = ${collectionId} FOR UPDATE`
      const sources = await tx.$queryRaw<Array<{ id: string; updatedAt: Date; data: Prisma.JsonObject }>>`
        SELECT id, updated_at AS "updatedAt", data FROM collection_records
        WHERE collection_id = ${collectionId} AND id IN (${Prisma.join(entries.map(e => e.id))})
          AND data->>'topic' LIKE 'code:%' AND COALESCE(data->>'_superseded','') = ''
        ORDER BY updated_at DESC, id FOR UPDATE`
      if (sources.length !== entries.length) return null
      const notes = []
      for (const source of sources) {
        const entry = entries.find(e => e.id === source.id)!
        const old = String(source.data.topic)
        const text = source.data.text
        if (old === topic || typeof text !== 'string' || source.updatedAt.getTime() !== Date.parse(entry.updatedAt)) return null
        const prefix = '[SinoutX Code · проект ' + old.slice(5) + ']'
        const body = (text.startsWith(prefix) ? text.slice(prefix.length) : text).trim()
        if (!body) return null
        const oldTitle = String(source.data.memoryTitle || body.split(/ — |: |\n/)[0]).trim()
        const renamed = oldTitle === entry.title ? body
          : body.startsWith(oldTitle + ': ') || body.startsWith(oldTitle + ' — ')
            ? entry.title + body.slice(oldTitle.length) : entry.title + ': ' + body
        notes.push({ memoryType: String(source.data.memoryType || 'project'), sourceId: source.id, title: entry.title, text: '[SinoutX Code · проект ' + topic.slice(5) + '] ' + renamed })
      }
      let copied = 0
      const skipped: string[] = []
      for (const note of notes) {
        const [existing] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM collection_records WHERE collection_id = ${collectionId}
          AND data->>'topic' = ${topic} AND (
            lower(trim(data->>'memoryTitle')) = lower(${note.title})
            OR data->>'copiedFrom' = ${note.sourceId} OR data->>'text' = ${note.text}
          ) LIMIT 1`
        if (existing) { skipped.push(note.title); continue }
        await tx.collectionRecord.create({ data: { collectionId, createdBy: req.authUser!.id, data: {
          text: note.text, topic, memoryTitle: note.title, memoryType: note.memoryType, copiedFrom: note.sourceId, date: new Date().toISOString(),
        } } })
        copied++
      }
      return { copied, skipped }
    })
    if (!result) return reply.status(409).send({ error: 'Invalid or changed selection. Refresh before copying.' })
    return result
  })

  // Clearing personal facts must not erase Code's separate project notes.
  app.post('/ai/memory/clear', async (req, reply) => {
    const wsId = await getPersonalWorkspaceId(prisma, req.authUser!.id)
    if (!wsId) return reply.send({ cleared: 0 })
    if (await denyIfNotAdmin(prisma, wsId, req.authUser!.id, reply)) return
    const store = await agentMemoryStore(prisma, wsId)
    if (!store) return { cleared: 0 }
    const count = await prisma.$executeRaw`
      DELETE FROM collection_records r USING collections c
      WHERE r.collection_id = c.id AND c.project_id = ${store.id}
        AND c.key IN ('facts','entities','episodes','core') AND COALESCE(r.data->>'topic','') NOT LIKE 'code:%'`
    await writeAuditLog(prisma, { action: 'ai_settings.updated', workspaceId: wsId, userId: req.authUser!.id, ip: req.ip })
    return reply.send({ cleared: count })
  })
}
