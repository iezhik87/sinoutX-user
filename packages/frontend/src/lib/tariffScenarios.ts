// Draft assumptions only. No connection to wallet or billing settings.
export const defaultScenario = {
  plans: [
    { name: 'Free', share: 60, price: 0, credit: 0.3, markup: 50, gb: 0.2 },
    { name: 'Personal', share: 25, price: 5, credit: 1, markup: 40, gb: 2 },
    { name: 'Pro', share: 10, price: 12, credit: 5, markup: 30, gb: 10 },
    { name: 'Ultimate', share: 5, price: 29, credit: 18, markup: 25, gb: 20 },
  ],
  newFree: 100, usage: 100, discount: 0, fee: 0, storageRate: 0, fixed: 0,
}

export function projectMonth(s: typeof defaultScenario) {
  const percent = (x: number) => x >= 0 && x <= 100
  const amount = (x: number) => x >= 0 && Number.isFinite(x)
  if (![s.newFree, s.usage, s.discount, s.fee].every(percent) ||
    ![s.storageRate, s.fixed].every(amount) ||
    s.plans.some(p => !Number.isInteger(p.share) || !percent(p.share) ||
      ![p.price, p.credit, p.markup, p.gb].every(amount)) ||
    s.plans.reduce((sum, p) => sum + p.share, 0) !== 100) return null

  const plans = s.plans.map(p => {
    const ai = p.credit * (s.usage / 100) / (1 + p.markup / 100) *
      (p.name === 'Free' ? s.newFree / 100 : 1)
    const revenue = p.price * (1 - s.discount / 100)
    const fees = revenue * (s.fee / 100)
    const storage = p.gb * s.storageRate
    return { share: p.share, ai, revenue, fees, storage, balance: revenue - fees - ai - storage }
  })
  const totals = [100, 500, 1000].map(accounts => {
    const sum = (key: 'ai' | 'revenue' | 'fees' | 'storage') =>
      plans.reduce((n, p) => n + accounts / 100 * p.share * p[key], 0)
    const revenue = sum('revenue'), ai = sum('ai'), fees = sum('fees'), storage = sum('storage')
    return { accounts, revenue, ai, fees, storage, fixed: s.fixed, balance: revenue - ai - fees - storage - s.fixed }
  })
  if ([...plans, ...totals].some(row => !Object.values(row).every(Number.isFinite))) return null
  return { plans, totals }
}

export interface RecordedMonth {
  month: string
  costUsd: number
  managedAnswers: number
  zeroCostAnswers: number
  unattributedAnswers: number
}

// Use the unrounded 100-account scenario as an expected average, including inactive accounts.
export function compareMonth(projection: ReturnType<typeof projectMonth>, recorded: RecordedMonth,
  accounts: number, minimumAccounts: number, now = new Date()) {
  if (!projection || recorded.month >= now.toISOString().slice(0, 7) ||
    !recorded.managedAnswers || recorded.zeroCostAnswers >= recorded.managedAnswers ||
    !Number.isSafeInteger(accounts) || accounts < Math.max(1, minimumAccounts)) return null
  const base = projection.totals[0]
  const budget = base.ai / 100 * accounts
  const difference = recorded.costUsd - budget
  if (![budget, difference].every(Number.isFinite)) return null
  return { budget, difference }
}
