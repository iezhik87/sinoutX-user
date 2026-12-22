// Build the frontend first. All API and asset requests are intercepted.
const { chromium } = require('@playwright/test')
const assert = require('node:assert/strict')
const fs = require('node:fs')

async function scenario(browser, language, width, connect, existing = false) {
  const context = await browser.newContext({ locale: language, viewport: { width, height: 850 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const user = { id: 'owner', role: 'OWNER', name: 'Alex', email: 'alex@example.org', setupStep: 0, createdAt: new Date().toISOString() }
  const ws = { id: 'ws', name: 'Personal', isPersonal: true, memberRole: 'OWNER' }
  let created = existing, tested = 0, saved = 0, settings = { provider: 'anthropic', providers: {} }
  const steps = []
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url())
    if (url.origin !== 'http://setup.invalid') return route.abort()
    if (!url.pathname.startsWith('/api/v1/')) {
      const file = 'packages/frontend/dist' + (/^\/assets\/[\w.-]+$/.test(url.pathname) ? url.pathname : '/index.html')
      return fs.existsSync(file) ? route.fulfill({ path: file }) : route.abort()
    }
    const path = url.pathname.slice(7)
    const send = json => route.fulfill({ json })
    if (path === '/config') return send({ solo: true, cloud: false, needsOwner: !created })
    if (path === '/auth/register') {
      assert(!created)
      created = true
      user.setupStep = 3
      return send({ token: 'fixture', user })
    }
    if (path === '/auth/me') return send(user)
    if (path === '/auth/setup') {
      const { from, step } = req.postDataJSON()
      assert.equal(from, user.setupStep)
      steps.push(step)
      user.setupStep = step
      return send({ setupStep: step })
    }
    if (path === '/workspaces') return send([ws])
    if (path === '/workspaces/ws' && req.method() === 'PATCH') ws.name = req.postDataJSON().name
    if (path === '/workspaces/personal' || path === '/workspaces/ws') return send(ws)
    if (path === '/ai/settings/test') {
      tested++
      return send({ ok: true, models: [{ id: 'demo', label: 'Demo' }] })
    }
    if (path === '/ai/settings') {
      if (req.method() === 'PUT') {
        saved++
        const { providerConfig: config } = req.postDataJSON()
        assert.equal(config.apiKey, 'mock-provider-key')
        settings.providers[config.provider] = { model: config.model, apiKey: 'masked' }
      }
      return send({ settings, defaults: {}, catalog: [] })
    }
    if (path === '/ai/settings/models') return send({ managed: { available: false }, imageModels: {} })
    return send([])
  })
  const next = () => page.locator('.setup-next').click()
  const fit = async () => assert(await page.evaluate(() => {
    const el = document.querySelector('.first-run')
    return el && el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth
  }))
  await page.goto('http://setup.invalid/')
  if (existing) {
    await page.locator('input[type=password]').first().waitFor()
    assert.equal(await page.locator('.first-run').count(), 0)
    await context.close()
    return
  }
  await page.locator('.setup-languages button[lang=' + language + ']').click()
  await fit()
  if (process.env.SETUP_PREVIEW && width > 800) await page.screenshot({ path: process.env.SETUP_PREVIEW })
  await next()
  await page.fill('input[name=name]', user.name)
  await page.fill('input[name=email]', user.email)
  await page.fill('input[name=password]', 'mock-password')
  await next()
  await page.locator('.setup-frame article > label input').fill('Studio')
  await fit()
  await next()
  await page.locator('.setup-frame article > div select').first().waitFor()
  assert.equal(ws.name, 'Studio')
  await page.reload()
  const provider = page.locator('.setup-frame article > div select').first()
  await provider.waitFor()
  await fit()
  if (connect) {
    await provider.selectOption('anthropic')
    const key = page.locator('.setup-frame input[type=password]')
    await key.fill('mock-provider-key')
    await key.press('Enter')
    await page.locator('.setup-frame article > div select').nth(1).selectOption('demo')
    await page.locator('.setup-frame article > div button.btn-primary').click()
    await page.locator('.setup-frame [role=status]').waitFor()
    await page.reload()
    await page.locator('.setup-frame [role=status]').waitFor()
    assert.equal(settings.providers.anthropic.model, 'demo')
  }
  await next()
  await page.locator('.setup-themes button').last().click()
  await page.locator('.setup-check input').first().uncheck()
  await fit()
  await next()
  await page.locator('.setup-done').waitFor()
  await next()
  await page.locator('.first-run').waitFor({ state: 'detached' })
  await page.reload()
  await page.locator('.home-panel').first().waitFor()
  assert.equal(await page.locator('[data-panel=day]').count(), 0)
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'aurora')
  assert.equal(await page.locator('.first-run').count(), 0)
  assert.deepEqual(steps, [4, 5, 6, 0])
  assert.equal(saved, connect ? 1 : 0)
  assert.equal(tested > 0, connect)
  const storage = await page.evaluate(() => JSON.stringify(localStorage))
  assert(!storage.includes('mock-password') && !storage.includes('mock-provider-key'))
  assert.deepEqual(errors, [])
  await context.close()
  console.log('PASS', language, width, connect ? 'provider' : 'skip')
}

;(async () => {
  const browser = await chromium.launch({ channel: process.env.STUDIO_BROWSER || undefined })
  try {
    await scenario(browser, 'ru', 1280, true)
    await scenario(browser, 'en', 375, false)
    await scenario(browser, 'be', 360, false)
    await scenario(browser, 'ru', 390, false, true)
    console.log('PASS existing installation stays on login')
  } finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
