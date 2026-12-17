import { useState } from 'react'

const STORAGE_KEY = 'design-agent:sidebar-collapsed-v2'
export const SIDEBAR_EXPAND_EVENT = 'design-agent:expand-sidebar'

/**
 * 侧栏折叠状态（含 localStorage 记忆）。
 * 首次启动默认收成窄条：首页已承担模式与新建入口，侧栏保留高频图标。
 * 从 App.tsx 抽出，控制其 900 行预算（ADR #13）。
 */
export function useSidebarCollapsed(): [boolean, () => void, () => void] {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY)
      return stored === null ? true : stored === '1'
    } catch {
      return true
    }
  })
  const toggle = (): void => {
    setCollapsed((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0')
      } catch {
        // ignore storage errors
      }
      return next
    })
  }
  /** 强制展开（聚焦搜索时用）：已展开则无副作用 */
  const expand = (): void => {
    setCollapsed((prev) => {
      if (!prev) return prev
      try {
        window.localStorage.setItem(STORAGE_KEY, '0')
      } catch {
        // ignore storage errors
      }
      return false
    })
  }
  return [collapsed, toggle, expand]
}
