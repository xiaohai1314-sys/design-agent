/**
 * 侧栏「更多」可钉项（对齐知末 SIDEBAR_PINNABLE_NAV + NAV_PINNED_STORAGE_KEY 形态）：
 * 菜单里的低频入口可由用户钉成侧栏一级项，pin 集合存 localStorage。
 * 默认全不钉——首次观感与旧版一致，钉选是用户显式选择。
 */
import { BookOpenCheck, LayoutGrid, Library, Wrench, Compass } from 'lucide-react'
import type { ComponentType } from 'react'

export interface PinnableNavEntry {
  key: string
  label: string
  icon: ComponentType<{ className?: string }>
  /** 「更多」菜单里右侧的小字说明 */
  hint: string
}

export const PINNABLE_NAV: PinnableNavEntry[] = [
  { key: 'toolbox', label: '工具箱', icon: Wrench, hint: '入口' },
  { key: 'canvas', label: 'AI 画布', icon: LayoutGrid, hint: '入口' },
  { key: 'library', label: '资料库', icon: Library, hint: '入口' },
  { key: 'calibration', label: '图纸校准台', icon: Compass, hint: '入口' },
  { key: 'projects', label: '项目列表', icon: BookOpenCheck, hint: '入口' }
]

const STORAGE_KEY = 'design-agent:pinned-nav'

/** 读取钉选集合（只保留 PINNABLE_NAV 里存在的 key，防脏数据） */
export function readPinnedNavKeys(): string[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    const valid = new Set(PINNABLE_NAV.map((e) => e.key))
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string' && valid.has(k)) : []
  } catch {
    return []
  }
}

export function writePinnedNavKeys(keys: string[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(keys))
  } catch {
    // localStorage 不可用时钉选退化为会话内状态
  }
}

export function togglePinnedNavKey(keys: string[], key: string): string[] {
  return keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]
}
