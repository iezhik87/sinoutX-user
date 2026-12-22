import { test, expect } from '@playwright/test'
import { dismissMorningBrief, getWorkspaceId } from './helpers'

test('галерея досок открывается', async ({ page }) => {
  await page.goto('/canvas')
  await dismissMorningBrief(page)
  await expect(page.locator('.board-gallery')).toBeVisible()
  await expect(page.locator('.bg-bar .btn-primary')).toBeVisible()
})

test('на доску можно добавить заметку и она ресайзится', async ({ page }) => {
  await page.goto('/canvas')
  await dismissMorningBrief(page)
  await expect(page.locator('.bg-link, .bg-empty').first()).toBeVisible()
  if (!await page.locator('.bg-link').count()) {
    test.skip(true, 'Нет ни одной доски в фикстуре')
    return
  }
  await page.locator('.bg-link').first().click()
  await expect(page.locator('.react-flow')).toBeVisible()

  // Precise add-note button (not "Добавить контент"): button named exactly "Заметка"/"Note"/"Нататка"
  const addNoteBtn = page.getByRole('button', { name: /^(Заметка|Note|Нататка)$/ }).first()
  await expect(addNoteBtn).toBeVisible({ timeout: 5000 })
  await addNoteBtn.click()
  await page.waitForTimeout(1000)

  const node = page.locator('.react-flow__node').first()
  await expect(node).toBeVisible({ timeout: 5000 })

  // Select node → NodeResizer control handles should appear
  await node.click()
  await page.waitForTimeout(500)
  await expect(page.locator('.react-flow__resize-control').first()).toBeVisible({ timeout: 3000 })
})

test('быстрое переключение сохраняет карточку только на исходной доске', async ({ page }) => {
  await page.goto('/')
  await dismissMorningBrief(page)
  const workspaceId = await getWorkspaceId(page)
  expect(workspaceId).toBeTruthy()
  const boards = ['First', 'Second'].map(name => ({
    name, id: name.toLowerCase(), workspaceId, nodes: [] as unknown[], edges: [],
    viewport: { x: 0, y: 0, zoom: 1 }, updatedAt: new Date().toISOString(),
  }))
  const writes: string[] = []
  await page.route('**/api/v1/canvas**', async route => {
    const request = route.request()
    const id = new URL(request.url()).pathname.split('/').pop()
    if (id === 'canvas') return route.fulfill({ json: boards })
    const board = boards.find(b => b.id === id)!
    if (request.method() === 'PATCH') {
      writes.push(board.id)
      board.nodes = request.postDataJSON().nodes
      board.updatedAt = new Date().toISOString()
    }
    await route.fulfill({ json: board })
  })
  await page.goto('/canvas/first')
  const add = page.getByRole('button', { name: /^(Заметка|Note|Нататка)$/ })
  await add.click()
  await page.locator('header button').filter({ hasText: 'First' }).click()
  await page.getByText('Second', { exact: true }).click()
  await expect(page).toHaveURL(/canvas\/second$/)
  await expect.poll(() => boards[0].nodes.length).toBe(1)
  await expect(page.locator('.react-flow__node')).toHaveCount(0)
  expect(writes).toEqual(['first'])
  expect(boards[1].nodes).toHaveLength(0)
  await add.click()
  await page.keyboard.press('Control+z')
  await expect(page.locator('.react-flow__node')).toHaveCount(0)
  await page.keyboard.press('Control+Shift+z')
  await expect(page.locator('.react-flow__node')).toHaveCount(1)
  await expect.poll(() => boards[1].nodes.length).toBe(1)
  const modes = page.locator('.space-modes button')
  const snapshot = JSON.stringify(boards[1].nodes)
  await expect(modes).toHaveCount(2)
  await modes.last().click()
  await expect(page.locator('.space-scene canvas')).toBeVisible()
  await modes.first().click()
  await expect(page.locator('.react-flow__node')).toHaveCount(1)
  expect(JSON.stringify(boards[1].nodes)).toBe(snapshot)
  await page.locator('.zoom-value').click()
  await page.locator('.zoom-list').getByText('150%', {exact:true}).click()
  await expect(page.locator('.zoom-value')).toHaveText('150%')
  await page.reload()
  await expect(page.locator('.zoom-value')).toHaveText('150%')
})

test('предложение ИИ сохраняется как связь только по подтверждению', async ({ page }) => {
  await page.goto('/')
  await dismissMorningBrief(page)
  const workspaceId = await getWorkspaceId(page)
  const board = {
    id: 'relations', name: 'Relations', workspaceId, updatedAt: new Date().toISOString(),
    nodes: ['Alpha', 'Beta'].map((text, index) => ({
      type: 'text', id: text, data: { text }, position: { x: 300 * index, y: 0 },
    })),
    edges: [] as {source: string; target: string}[],
    viewport: { x: 0, y: 0, zoom: 1 },
  }
  await page.route('**/api/v1/canvas**', async route => {
    const req = route.request()
    if (req.method() === 'PATCH') {
      board.edges = req.postDataJSON().edges
      board.updatedAt = new Date().toISOString()
    }
    await route.fulfill({ json: new URL(req.url()).pathname.endsWith('/canvas') ? [board] : board })
  })
  await page.route('**/api/v1/graph/assist', async route => {
    const {question} = route.request().postDataJSON()
    await route.fulfill({ json: { indices: question ? [0] : [1] } })
  })
  await page.goto('/canvas/relations')
  await page.locator('.space-modes button').last().click()
  await page.locator('.space-ai-toggle').click()
  await page.locator('.space-assist textarea').fill('Alpha')
  await page.locator('.space-assist button[type=submit]').click()
  await expect(page.locator('.space-info strong')).toHaveText('Alpha')
  await page.locator('.space-assist button[type=button]').click()
  const match = page.locator('.space-suggestion')
  await expect(match).toContainText('Beta')
  expect(board.edges).toHaveLength(0)
  await match.locator('button').last().click()
  await expect.poll(() => board.edges).toEqual([expect.objectContaining({source:'Alpha',target:'Beta'})])
})
