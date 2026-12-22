import { test, expect } from '@playwright/test'
import { getFirstProjectId, dismissMorningBrief } from './helpers'

test('старая ссылка на граф открывает 3D, доступны только доски и карта', async ({ page }) => {
  await page.goto('/graph')
  await dismissMorningBrief(page)
  await expect(page.locator('.space-scene canvas')).toBeVisible()
  const modes = page.locator('.space-modes button')
  await expect(modes).toHaveCount(2)
  await expect(modes.last()).toHaveAttribute('aria-pressed','true')
  await modes.first().click()
  await expect(page.locator('.bg-bar .btn-primary')).toBeVisible()
})

test('ссылки на граф проекта сохраняют контекст проекта', async ({ page }) => {
  const pid = await getFirstProjectId(page)
  if (!pid) return test.skip(true, 'Нет проектов')
  await page.goto(`/projects/${pid}/graph`)
  await dismissMorningBrief(page)
  await expect(page.locator('.space-scene canvas')).toBeVisible()
  await expect(page.locator('.space-modes button')).toHaveCount(2)
  await page.locator('.space-modes button').first().click()
  await expect(page.locator('.bg-bar .btn-primary')).toBeVisible()
  expect(new URL(page.url()).pathname).toContain('/projects/' + pid)
})
