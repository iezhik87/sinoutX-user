import { create } from 'zustand'

export const themes = ['aurora', 'aurora-light', 'dark', 'light', 'glass', 'hud', 'latte', 'dawn'] as const
export type Theme = typeof themes[number]

interface ThemeState {
  theme: Theme
  setTheme: (t: Theme) => void
}

// Keep the existing Zustand storage format for explicit choices. A cached
// instance default avoids flashing light on subsequent cloud visits.
const preferenceKey = 'sinoutx-theme'
const defaultKey = 'sinoutx-default-theme'
function readPreference(): Theme | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null')?.state?.theme
    return themes.includes(value) ? value : undefined
  } catch { return undefined }
}

function initialDefault(): Theme {
  try { return localStorage.getItem(defaultKey) === 'aurora' ? 'aurora' : 'light' }
  catch { return 'light' }
}

let preference = readPreference()
export const useThemeStore = create<ThemeState>((set) => ({
  theme: preference ?? initialDefault(),
  setTheme: (theme) => {
    preference = theme
    set({ theme })
    initTheme()
    try {
      localStorage.setItem(preferenceKey, JSON.stringify({ state: { theme }, version: 0 }))
    } catch { /* Private mode: keep the selection for this session. */ }
  },
}))

export function initTheme() {
  document.documentElement.setAttribute('data-theme', useThemeStore.getState().theme)
}

export function applyInstanceTheme(cloud: boolean) {
  const theme = cloud ? 'aurora' : 'light'
  try { localStorage.setItem(defaultKey, theme) } catch { /* Storage unavailable. */ }
  // The user may have selected a theme while /config was loading.
  if (preference || useThemeStore.getState().theme === theme) return
  useThemeStore.setState({ theme })
  initTheme()
}
