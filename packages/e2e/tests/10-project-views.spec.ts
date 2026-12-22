import { test, expect } from '@playwright/test'
import { apiCall, getWorkspaceId, getFirstProjectId, dismissMorningBrief } from './helpers'

test('Kanban доска загружается', async ({ page }) => {
  const pid = await getFirstProjectId(page)
  if (!pid) test.skip(true, 'Нет проектов')

  await page.goto(`/projects/${pid}/tasks`)
  await page.waitForTimeout(1000)
  await dismissMorningBrief(page)
  await page.waitForTimeout(1000)
  await expect(page.locator('.animate-spin')).toHaveCount(0)

  const boardBtn = page.locator('button').filter({ hasText: /Board|Доска|Канбан/ }).first()
  if (await boardBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
    await boardBtn.click()
    await page.waitForTimeout(1000)
  }
  await expect(page.locator('body')).toBeVisible()
})

test('Календарь проекта загружается', async ({ page }) => {
  const pid = await getFirstProjectId(page)
  if (!pid) test.skip(true, 'Нет проектов')

  await page.goto(`/projects/${pid}/calendar`)
  await page.waitForTimeout(2000)
  await expect(page.locator('.animate-spin')).toHaveCount(0)
  // Календарь показывает сетку дней
  await expect(page.locator('body')).toBeVisible()
})

test('Бюджет проекта загружается', async ({ page }) => {
  const pid = await getFirstProjectId(page)
  if (!pid) test.skip(true, 'Нет проектов')

  await page.goto(`/projects/${pid}/budget`)
  await page.waitForTimeout(2000)
  await expect(page.locator('.animate-spin')).toHaveCount(0)
  await expect(page.locator('text=/Бюджет|Budget/i').first()).toBeVisible()
})

test('Старая ссылка проекта открывает 3D', async ({ page }) => {
  const pid = await getFirstProjectId(page)
  if (!pid) test.skip(true, 'Нет проектов')

  await page.goto(`/projects/${pid}/graph`)
  await page.waitForTimeout(3000)
  await expect(page.locator('.animate-spin')).toHaveCount(0)
  await expect(page.locator('.space-scene canvas')).toBeVisible({ timeout: 10_000 })
})

test('Старая общая ссылка открывает 3D', async ({ page }) => {
  await page.goto('/graph')
  await page.waitForTimeout(3000)
  await expect(page.locator('.animate-spin')).toHaveCount(0)
  await expect(page.locator('.space-scene canvas')).toBeVisible({ timeout: 10_000 })
})

test('Заметки проекта загружаются', async ({ page }) => {
  const pid = await getFirstProjectId(page)
  if (!pid) test.skip(true, 'Нет проектов')

  await page.goto(`/projects/${pid}/notes`)
  await page.waitForTimeout(2000)
  await expect(page.locator('.animate-spin')).toHaveCount(0)
  await expect(page.locator('body')).toBeVisible()
})

test('Страница рисования загружается', async ({ page }) => {
  await page.goto('/draw')
  await page.waitForTimeout(3000)
  await expect(page.locator('.animate-spin')).toHaveCount(0)
  await expect(page.locator('canvas, [class*="excalidraw"], [class*="draw"]').first()).toBeVisible({ timeout: 10_000 })
})

test('Лента активности загружается', async ({ page }) => {
  await page.goto('/activity')
  await page.waitForTimeout(2000)
  await expect(page.locator('.animate-spin')).toHaveCount(0)
  // Заголовок страницы: 'Лента активности'
  await expect(page.locator('h1').first()).toBeVisible()
})

test('Файлы загружаются', async ({ page }) => {
  await page.goto('/files')
  await page.waitForTimeout(2000)
  await expect(page.locator('.animate-spin')).toHaveCount(0)
  await expect(page.locator('body')).toBeVisible()
})

test('404 страница отображается', async ({ page }) => {
  await page.goto('/this-page-does-not-exist-12345')
  await expect(page.locator('text=/404|не найден|not found/i').first()).toBeVisible({ timeout: 5000 })
})

test('Все разделы «Ещё» сохраняют панель и ID открытого проекта', async ({page}) => {
  await page.goto('/')
  const workspaceId = await getWorkspaceId(page)
  if (!workspaceId) return test.skip(true, 'Нет рабочего пространства')
  const result = await apiCall(page, 'GET', '/workspaces/'+workspaceId+'/projects')
  expect(result.ok).toBeTruthy()
  const projects = result.data as {id:string; isSystem?:boolean; isModule?:boolean; status:string}[]
  const id = projects.find(p=>!p.isSystem && !p.isModule && p.status==='ACTIVE')?.id
  if (!id) return test.skip(true, 'Нет обычного проекта')
  await page.goto('/projects/' + id)
  await dismissMorningBrief(page)
  const picker = page.locator('.ps-project')
  await expect(picker).toHaveValue(id)
  const more = page.locator('.ps-more-views')
  await more.locator('summary').click()
  const entries = more.locator('button')
  await expect(entries).toHaveCount(5)
  const visited = new Set<string | null>()
  for (let i = 0; i < 5; i++) {
    await entries.nth(i).click()
    await expect(entries.nth(i)).toHaveAttribute('aria-current', 'page')
    await expect(picker).toHaveValue(id)
    const url = new URL(page.url())
    expect(url.pathname).toBe('/projects/' + id)
    visited.add(url.searchParams.get('item'))
  }
  expect(visited).toEqual(new Set(['notes','pages','sources','details','ideas']))
})
