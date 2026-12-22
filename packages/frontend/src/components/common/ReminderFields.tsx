import { useT } from '@/i18n'
import { localDateTime } from '@/lib/planning'

export function ReminderFields({ value, onChange }: { value: string[]; onChange: (value: string[]) => void }) {
  const a = useT().calendar
  return <div className="space-y-2">
    <span className="text-xs text-slate-400">{a.reminders}</span>
    {value.map((at, index) => <div key={index} className="flex gap-2">
      <input aria-label={`${a.reminder} ${index + 1}`} type="datetime-local" required value={localDateTime(at)}
        onChange={e => { if (e.target.value) onChange(value.map((v, i) => i === index ? new Date(e.target.value).toISOString() : v)) }}
        className="min-w-0 flex-1 bg-surface-950 border border-slate-700 rounded p-2 text-sm" />
      <button type="button" aria-label={a.removeReminder} onClick={() => onChange(value.filter((_, i) => i !== index))}>×</button>
    </div>)}
    <button type="button" className="text-sm text-primary-400" onClick={() => onChange([...value, new Date(Date.now() + 3600000).toISOString()])}>+ {a.addReminder}</button>
  </div>
}
