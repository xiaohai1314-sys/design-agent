import { useCallback, useState } from 'react'
import type { PageTabView } from '../components/layout/PageTabs'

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
  const openPage = useCallback(
    (view: PageTabView): void => {
      setActiveView(view)
      setOpenPages((prev) => (prev.includes(view) ? prev : [...prev, view]))
    },
    [setActiveView]
  )
  const closePage = useCallback(
    (view: PageTabView): void => {
      setOpenPages((prev) => {
        const next = prev.filter((v) => v !== view)
        if (activeView === view) {
          setActiveView(next.length > 0 ? next[next.length - 1] : 'chat')
        }
        return next
      })
    },
    [activeView, setActiveView]
  )
  return { openPages, openPage, closePage }
}
