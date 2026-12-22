import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultScenario as draft, projectMonth, compareMonth } from '../packages/frontend/src/lib/tariffScenarios'

test('proposal uses supplier cost before markup, rounds only after aggregation', () => {
  const result = projectMonth(draft)!
  assert.equal(result.plans[2].ai.toFixed(2), '3.85')
  assert.equal(result.plans[2].balance.toFixed(2), '8.15')
  assert.deepEqual(result.totals.map(r => [r.accounts, r.revenue, r.balance.toFixed(2)]),
    [[100, 390, '249.68'], [500, 1950, '1248.41'], [1000, 3900, '2496.81']])
})

test('only new Free accounts consume one-time credit', () => {
  const plans = draft.plans.map(p => ({ ...p, share: p.name === 'Free' ? 100 : 0 }))
  for (const newFree of [0, 25, 100]) {
    const row = projectMonth({ ...draft, plans, newFree, usage: 50 })!.totals[0]
    assert.equal(row.revenue, 0)
    assert.equal(row.balance.toFixed(2), (-newFree * 0.1).toFixed(2))
  }
})

test('fees apply to discounted revenue, fixed costs once, storage to all accounts', () => {
  const result = projectMonth({ ...draft, discount: 15, fee: 2, storageRate: 1, fixed: 50, usage: 0 })!
  for (const row of result.totals) {
    const scale = row.accounts / 100
    assert.equal(row.balance.toFixed(2), ((390 * 0.85 * 0.98 - 262) * scale - 50).toFixed(2))
  }
})

test('invalid assumptions hide stale estimates', () => {
  for (const change of [{ usage: NaN }, { fee: 101 }, { fixed: -1 }, { discount: Infinity },
    { plans: draft.plans.slice(1) }, { plans: draft.plans.map(p => ({ ...p, markup: -1 })) }]) {
    assert.equal(projectMonth({ ...draft, ...change }), null)
  }
})

test('compare managed ledger cost to the budget for the supplied population', () => {
  const projection = projectMonth(draft)
  const month = { month: '2025-12', managedAnswers: 7, zeroCostAnswers: 1, unattributedAnswers: 1, costUsd: 150 }
  const now = new Date('2026-01-01T00:00:00Z')
  const comparison = compareMonth(projection, month, 100, 2, now)!
  assert.equal(comparison.budget.toFixed(2), '140.32')
  assert.equal(comparison.difference.toFixed(2), '9.68')
  assert.equal(compareMonth(projection, month, 50, 2, now)!.budget, comparison.budget / 2)
  for (const count of [0, 1, 3.5, Infinity]) assert.equal(compareMonth(projection, month, count, 2, now), null)
  for (const change of [{ managedAnswers: 0 }, { zeroCostAnswers: 7 }, { month: '2026-01' }, { month: '2026-02' }]) {
    assert.equal(compareMonth(projection, { ...month, ...change }, 100, 2, now), null)
  }
  assert.equal(compareMonth(null, month, 100, 2, now), null)
})
