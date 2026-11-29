import type { AppThemeMode } from '@shared/ipc'

const THEME_STORAGE_KEY = 'design-agent:theme-mode'

let currentMode: AppThemeMode = 'light'
let mediaQuery: MediaQueryList | null = null
let mediaListenerAttached = false

function resolveDark(mode: AppThemeMode): boolean {
  if (mode === 'dark') return true
  if (mode === 'light') return false
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
}

function paintDocumentTheme(mode: AppThemeMode): void {
  if (typeof document === 'undefined') return
  const isDark = resolveDark(mode)
  const root = document.documentElement
  root.classList.toggle('dark', isDark)
  root.dataset.theme = isDark ? 'dark' : 'light'
  root.style.colorScheme = isDark ? 'dark' : 'light'
}

export function applyThemeMode(mode: AppThemeMode, persistCache = true): void {
  currentMode = mode
  if (persistCache && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode)
    } catch {
      // ignore storage quota errors
    }
  }
  paintDocumentTheme(mode)
  if (typeof window !== 'undefined' && !mediaListenerAttached) {
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
    mediaQuery.addEventListener('change', () => {
      if (currentMode === 'system') paintDocumentTheme('system')
    })
    mediaListenerAttached = true
  }
}

export function initThemeFromCache(): AppThemeMode {
  // 没有缓存时按 system 起步：主进程已把 nativeTheme.themeSource 设成设置里的模式，
  // prefers-color-scheme 会跟着走，避免深色用户首屏先闪一下浅色。
  let cached: AppThemeMode = 'system'
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(THEME_STORAGE_KEY)
      if (raw === 'light' || raw === 'dark' || raw === 'system') cached = raw
    } catch {
      // ignore
    }
  }
  applyThemeMode(cached, false)
  return cached
}

export function nextThemeMode(cur: AppThemeMode): AppThemeMode {
  if (cur === 'light') return 'dark'
  if (cur === 'dark') return 'system'
  return 'light'
}

export function themeModeLabel(mode: AppThemeMode): string {
  if (mode === 'dark') return '深色'
  if (mode === 'system') return '跟随系统'
  return '浅色'
}
