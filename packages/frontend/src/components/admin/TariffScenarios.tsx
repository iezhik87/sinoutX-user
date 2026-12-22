import { useState } from 'react'
import { useT } from '@/i18n'
import { compareMonth, defaultScenario, projectMonth, type RecordedMonth } from '@/lib/tariffScenarios'

const planFields = ['share', 'price', 'credit', 'markup', 'gb'] as const
const assumptions = ['newFree', 'usage', 'discount', 'fee', 'storageRate', 'fixed'] as const
const metrics = ['revenue', 'ai', 'fees', 'storage', 'fixed', 'balance'] as const

interface Props {
  locale: string
  month?: string
  recorded?: RecordedMonth | null
  minimumAccounts: number
}

export function TariffScenarios(props: Props) {
  const { locale } = props
  const [reset, setReset] = useState(0)
  const t = useT().tariffScenarios
  const [draft, setDraft] = useState(defaultScenario)
  const result = projectMonth(draft)
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' }).format
  const input = (key: typeof planFields[number] | typeof assumptions[number], value: number,
    update: (n: number) => void, name?: string) => (
    <label className="block min-w-0">
      {t[key]}
      <input type="number" min={0} step={key === 'share' ? 1 : 'any'}
        max={['share', 'newFree', 'usage', 'discount', 'fee'].includes(key) ? 100 : undefined}
        aria-label={name ? name + ' · ' + t[key] : t[key]}
        value={Number.isNaN(value) ? '' : value} required
        onChange={e => update(e.currentTarget.valueAsNumber)}
        className="mt-1 block w-full rounded-lg border border-slate-700 bg-surface-900 p-2 text-sm text-slate-200 invalid:border-red-400" />
    </label>
  )

  return (
    <details className="min-w-0 rounded-xl border border-slate-700 p-4 text-xs text-slate-400">
      <summary className="cursor-pointer text-sm font-semibold text-slate-200">{t.title}</summary>
      <div className="mt-3 space-y-4">
        <p>{t.intro}</p>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {draft.plans.map((plan, i) => (
            <fieldset key={plan.name} className="min-w-0 rounded-lg border border-slate-700 p-3">
              <legend className="px-1 text-sm font-semibold text-slate-200">{plan.name}</legend>
              <div className="grid grid-cols-2 gap-2">
                {planFields.map(key => plan.name === 'Free' && key === 'price' ? null :
                  <div key={key}>{input(key, plan[key], n => setDraft({
                    ...draft, plans: draft.plans.map(p => p === plan ? { ...p, [key]: n } : p),
                  }), plan.name)}</div>)}
              </div>
              {result && <p className="mt-3">{t.perAccount} <strong>{money(result.plans[i].balance)}</strong></p>}
            </fieldset>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {assumptions.map(key => <div key={key}>{input(key, draft[key], n => setDraft({ ...draft, [key]: n }))}</div>)}
        </div>
        {result ? <div className="overflow-x-auto">
          <table className="w-full whitespace-nowrap text-right tabular-nums text-slate-200">
            <thead><tr><th className="p-2 text-left">{t.accounts}</th>
              {metrics.map(key => <th className="p-2" key={key}>{key === 'fixed' ? t.other : t[key]}</th>)}
            </tr></thead>
            <tbody>{result.totals.map(row => (
              <tr key={row.accounts} className="border-t border-slate-700">
                <th scope="row" className="p-2 text-left">{row.accounts}</th>
                {metrics.map(key => <td key={key} className={'p-2 ' + (key === 'balance' ? 'font-bold' : '')}>{money(row[key])}</td>)}
              </tr>
            ))}</tbody>
          </table>
        </div> : <p role="alert" className="text-amber-400">{t.invalid}</p>}
        <p>{t.note}</p>
        <MonthlyComparison key={props.month + '-' + reset} {...props} result={result} />
        <button type="button" className="btn-ghost" onClick={() => { setDraft(defaultScenario); setReset(n => n + 1) }}>{t.reset}</button>
      </div>
    </details>
  )
}

function MonthlyComparison({ locale, month, recorded, minimumAccounts, result }:
  Props & { result: ReturnType<typeof projectMonth> }) {
  const t = useT().tariffScenarios
  const [count, setCount] = useState('')
  if (!month) return <p>{t.choose}</p>
  if (recorded === null) return <p>{t.empty}</p>
  if (!recorded || recorded.month !== month || recorded.managedAnswers == null) return <p>{t.unavailable}</p>
  if (!recorded.managedAnswers) return <p>{t.empty}</p>
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: 6 }).format
  const min = Math.max(1, minimumAccounts)
  const comparison = compareMonth(result, recorded, Number(count), min)
  const complete = month < new Date().toISOString().slice(0, 7)
  const hasCost = recorded.managedAnswers > recorded.zeroCostAnswers
  return (
    <section className="space-y-3 border-t border-slate-700 pt-4">
      <h4 className="font-semibold text-sm text-slate-200">{t.heading} · {month} UTC</h4>
      <p>{t.counted} · {recorded.managedAnswers}</p>
      {recorded.zeroCostAnswers > 0 && <p className="text-amber-400">{t.zero} · {recorded.zeroCostAnswers}</p>}
      {recorded.unattributedAnswers > 0 && <p className="text-amber-400">{t.anonymous} · {recorded.unattributedAnswers}</p>}
      {!complete ? <p>{t.unfinished}</p> : !hasCost ? <p>{t.unavailable}</p> :
        <label className="block">{t.total} ({t.minimum} · {minimumAccounts})
          <input type="number" min={min} step={1} value={count} onChange={e => setCount(e.target.value)}
            className="mt-1 block w-full max-w-xs rounded-lg border border-slate-700 bg-surface-900 p-2 text-sm text-slate-200 invalid:border-red-400" />
        </label>}
      {hasCost && <dl className="grid gap-3 sm:grid-cols-3" aria-live="polite">
        <div><dt>{t.actual}</dt><dd className="font-semibold">{money(recorded.costUsd)}</dd></div>
        {comparison && <>
          <div><dt>{t.budget}</dt><dd>{money(comparison.budget)}</dd></div>
          <div><dt>{t.difference}</dt><dd className="font-semibold">{money(comparison.difference)}</dd></div>
        </>}
      </dl>}
      <p>{t.limits}</p>
    </section>
  )
}
