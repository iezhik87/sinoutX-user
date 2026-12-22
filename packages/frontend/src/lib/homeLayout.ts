export const blocks = ['day', 'tasks', 'pages'] as const
export type Block = typeof blocks[number]
export type Layout = { order: Block[]; hidden: Block[]; pinned: string[] }

export function loadLayout(key: string): Layout {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}')
    const order = new Set<Block>(saved.order)
    return { order: [...order, ...blocks.filter(b => !order.has(b))].filter(b => blocks.includes(b)),
      pinned: Array.isArray(saved.pinned) ? [...new Set<string>(saved.pinned.filter((id: unknown) => typeof id === 'string'))] : [],
      hidden: blocks.filter(b => saved.hidden?.includes(b)) }
  } catch { return { order: [...blocks], hidden: [], pinned: [] } }
}
