import { useCallback, useEffect, useState } from 'react'
import type { PageTabView } from '../components/layout/PageTabs'

const PAGE_TAB_SET = new Set<string>(['toolbox', 'library', 'projects', 'canvas', 'regulation-library'])

/**
 * 轻页面 Tab 化状态（对齐知末 Tab 系统）：
 * 打开过的轻页面（工具箱/资料库/项目空间/画布）保持挂载（App 层 CSS hidden），
 * 切走不丢状态；chat 为主页面不进 Tab。关闭活动 Tab 时回退到最近一个 Tab 或 chat。
 */
export function usePageTabs(
  activeView: string,
  setActiveView: (v: 'chat' | PageTabView | 'calibration') => void
): {
  openPages: PageTabView[]
  openPage: (view: PageTabView) => void
  closePage: (view: PageTabView) => void
} {
  const [openPages, setOpenPages] = useState<PageTabView[]>([])

  // 任意入口（如交付卡「发送到画布」）直接切到轻页面时，也自动补进顶部 PageTabs
  useEffect(() => {
    if (PAGE_TAB_SET.has(activeView)) {
      const tab = activeView as PageTabView
      setOpenPages((prev) => (prev.includes(tab) ? prev : [...prev, tab]))
    }
  }, [activeView])

  const openPage = useCallback(
    (view: PageTabView): void => {
      setActiveView(view)
      setOpenPages((prev) => (prev.includes(view) ? prev : [...prev, view]))
    },
    [setActiveView]
  )
  const closePage = useCallback(
    (view: PageTabView): void => {
      const remaining = openPages.filter((v) => v !== view)
      setOpenPages(remaining)
      if (activeView === view) {
        setActiveView(remaining.length > 0 ? remaining[remaining.length - 1] : 'chat')
      }
    },
    [activeView, openPages, setActiveView]
  )
  return { openPages, openPage, closePage }
}
