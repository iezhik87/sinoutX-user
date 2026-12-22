export function localDateTime(value?: string | null): string {
  if (!value) return ''
  const d = new Date(value)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
export function savedDate(value: string, original?: string | null) {
  return value === localDateTime(original) ? original ?? null : value ? new Date(value).toISOString() : null
}
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
