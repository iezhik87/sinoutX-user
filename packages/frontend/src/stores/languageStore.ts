import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { languages, type Language } from '@/i18n/translations'

interface LanguageState {
  language: Language
  setLanguage: (lang: Language) => void
}

function detectBrowserLanguage(): Language {
  const lang = navigator.language?.toLowerCase() ?? ''
  return languages.find(code => code === lang.split('-')[0]) ?? 'en'
}

export const useLanguageStore = create<LanguageState>()(
  persist(
    (set) => ({
      language: detectBrowserLanguage(),
      setLanguage: (language) => set({ language }),
    }),
    {
      name: 'sinoutx-language',
      merge: (stored, current) => {
        const language = (stored as Partial<LanguageState>)?.language
        return language && languages.includes(language) ? { ...current, language } : current
      },
    },
  ),
)
