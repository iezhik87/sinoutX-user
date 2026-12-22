import { aiSettingsApi, type AIProvider, type AISettings, type AISettingsPatch } from '@/api/client'
import { useT } from '@/i18n'
import { ProviderConnect } from './ProviderConnect'

const ALL_PROVIDERS: AIProvider[] = ['anthropic', 'openai', 'openrouter', 'groq', 'mistral', 'google', 'xai', 'together', 'perplexity', 'deepseek', 'ollama', 'custom']

export function LanguageProviderConnect({ workspaceId, provider, serverSettings, saveSlot }: {
  workspaceId: string
  provider: AIProvider
  serverSettings?: AISettings
  saveSlot: (patch: AISettingsPatch) => Promise<void>
}) {
  const t = useT()
  const langCurrent = {
    hasKey: !!serverSettings?.providers?.[provider]?.apiKey,
    provider: serverSettings?.provider && serverSettings.provider !== 'sinoutx' ? serverSettings.provider : undefined,
    model: serverSettings?.providers?.[provider]?.model,
    baseUrl: serverSettings?.providers?.[provider]?.baseUrl,
  }
  return (
    <ProviderConnect
      title={t.settings.ai.languageModel}
      providers={ALL_PROVIDERS}
      current={langCurrent}
      keyless={(pv) => pv === 'ollama'}
      listModels={(x) => aiSettingsApi.testConnection({ provider: x.provider as AIProvider, apiKey: x.apiKey, baseUrl: x.baseUrl }, workspaceId).then((r) => ({ ok: r.ok, error: r.error, models: r.models }))}
      save={(x) => saveSlot({ provider: x.provider as AIProvider, providerConfig: { provider: x.provider as AIProvider, apiKey: x.apiKey, model: x.model, baseUrl: x.baseUrl } })}
      reset={() => saveSlot({ resetProvider: (serverSettings?.provider ?? 'anthropic') as AIProvider })}
    />
  )
}
