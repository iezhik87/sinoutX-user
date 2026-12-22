import { ru, be, enUS } from 'date-fns/locale'
import type { Locale } from 'date-fns'
import { languageRegistry, type Language } from './translations'

const locales: Record<Language, Locale> = { ru, be, en: enUS }

export function getDateLocale(language: Language): Locale | undefined {
  return locales[language]
}

// BCP-47 tag for Intl / toLocaleDateString. Passing `undefined` there falls back
// to the OS locale, which showed Russian dates in the English UI.
export function getIntlLocale(language: Language): string {
  return languageRegistry[language].locale
}
