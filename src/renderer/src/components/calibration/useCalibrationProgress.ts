import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'

/**
 * 校准长任务的进度文案与已运行时长：
 * - 主进程广播分步进度（提取第几层 / 合并 / 体检 / 导出），只在有任务运行时替换提示文案；
 * - 本地每秒计时，让「最长 300s 只转圈」变成可见的已运行时长。
 */
export function useCalibrationProgress(): {
  buildRequest: { current: string | undefined }
  busyText: string | null
  setBusyText: Dispatch<SetStateAction<string | null>>
  /** 带上已运行时长的展示文案（busyText 为空时为 null） */
  busyWithElapsed: string | null
} {
  const [busyText, setBusyText] = useState<string | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const buildRequest = useRef<string | undefined>(undefined)
  const sinceRef = useRef<number | null>(null)

  useEffect(() => {
    const off = window.designAgent.calibration.onProgress((ev) => {
      if (ev.requestId !== buildRequest.current || (ev.action === 'build' && !ev.requestId)) return
      setBusyText((cur) => (cur ? ev.label : cur))
    })
    return off
  }, [])

  useEffect(() => {
    if (!busyText) {
      sinceRef.current = null
      setElapsed(0)
      return
    }
    if (sinceRef.current === null) sinceRef.current = Date.now()
    const timer = window.setInterval(() => {
      const since = sinceRef.current
      if (since !== null) setElapsed(Math.floor((Date.now() - since) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [busyText])

  return {
    buildRequest,
    busyText,
    setBusyText,
    busyWithElapsed: busyText
      ? `${busyText}${elapsed >= 5 ? `（已运行 ${elapsed}s）` : ''}`
      : null
  }
}
