import { useEffect, useState } from 'react'

export type WindowPresence = 'active' | 'hidden' | 'blurred'

/**
 * 窗口 presence：窗口被隐藏/最小化（hidden）或失焦（blurred）时返回非 active。
 * 对齐知末 window:get-presence 的用法——轮询、秒表、动画在非 active 时暂停，
 * 回到前台立即恢复。Electron 渲染进程里 visibilitychange 与 focus/blur 都正常触发。
 */
export function useWindowPresence(): WindowPresence {
  const [presence, setPresence] = useState<WindowPresence>(() =>
    typeof document !== 'undefined' && document.hidden ? 'hidden' : 'active'
  )

  useEffect(() => {
    const update = () => {
      if (document.hidden) {
        setPresence('hidden')
        return
      }
      setPresence(document.hasFocus() ? 'active' : 'blurred')
    }
    const onVisibility = () => update()
    const onFocus = () => setPresence('active')
    const onBlur = () => {
      if (!document.hidden) setPresence('blurred')
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    update()
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  return presence
}
