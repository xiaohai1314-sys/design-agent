import { useCallback, type Dispatch, type DragEvent, type SetStateAction } from 'react'
import type { CalibrationInspectResult } from '@shared/ipc'
import type { FrameSelectionItem } from './calibrationShared'

/**
 * 第 1 步：导入图纸、体检分幅、拖拽与图幅选择。
 * 从 CalibrationWorkbench.tsx 抽出，控制其 750 行冻结线（ADR #13）。
 */
export function useCalibrationInspect(params: {
  rootDir?: string
  setError: (v: string | null) => void
  setBusyText: (v: string | null) => void
  setInspectedFiles: Dispatch<SetStateAction<CalibrationInspectResult[]>>
  setFrames: Dispatch<SetStateAction<FrameSelectionItem[]>>
  setDragOver: (v: boolean) => void
  flashToast: (msg: string) => void
}) {
  const {
    rootDir,
    setError,
    setBusyText,
    setInspectedFiles,
    setFrames,
    setDragOver,
    flashToast
  } = params

  const inspectPaths = useCallback(
    async (filePaths: string[]) => {
      const cadPaths = filePaths.filter((p) => /\.(dwg|dxf)$/i.test(p))
      if (cadPaths.length === 0) {
        setError('请选择或拖入 .dwg / .dxf 格式的 CAD 图纸')
        return
      }
      setError(null)
      setBusyText(`正在体检与分幅解析 ${cadPaths.length} 份图纸…`)
      try {
        const nextInspected: CalibrationInspectResult[] = []
        for (const fp of cadPaths) {
          const res = await window.designAgent.calibration.inspect({ filePath: fp, rootDir })
          nextInspected.push(res)
        }
        setInspectedFiles((prev) => {
          const byFile = new Map(prev.map((x) => [x.file, x]))
          for (const item of nextInspected) byFile.set(item.file, item)
          return [...byFile.values()]
        })
        setFrames((prev) => {
          const existing = new Map(prev.map((x) => [x.key, x]))
          let nextAutoLv = 1
          for (const res of nextInspected) {
            for (const f of res.frames) {
              const key = `${res.file}::${f.frame}`
              const lv: number | 'roof' =
                f.level === 'roof'
                  ? 'roof'
                  : typeof f.level === 'number'
                    ? f.level
                    : f.kind === 'plan'
                      ? nextAutoLv++
                      : 1
              existing.set(key, {
                key,
                file: res.file,
                fileName: res.name,
                info: f,
                selected: f.kind !== 'ignore',
                kind: f.kind,
                level: lv
              })
            }
          }
          return [...existing.values()]
        })
        flashToast(`已完成 ${nextInspected.length} 份图纸体检与分幅`)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusyText(null)
      }
    },
    [rootDir, flashToast]
  )

  const handlePickFiles = async (): Promise<void> => {
    const picked = await window.designAgent.calibration.pickFiles()
    if (picked.length > 0) {
      await inspectPaths(picked.map((p) => p.path))
    }
  }

  const handleDrop = async (e: DragEvent<HTMLDivElement>): Promise<void> => {
    e.preventDefault()
    setDragOver(false)
    const dropped = Array.from(e.dataTransfer.files)
    const paths: string[] = []
    for (const file of dropped) {
      try {
        const p = await window.designAgent.app?.getPathForFile(file)
        if (p) paths.push(p)
      } catch {
        // ignore
      }
    }
    if (paths.length > 0) await inspectPaths(paths)
  }

  const removeFile = (filePath: string): void => {
    setInspectedFiles((prev) => prev.filter((x) => x.file !== filePath))
    setFrames((prev) => prev.filter((x) => x.file !== filePath))
  }

  const updateFrame = (key: string, patch: Partial<FrameSelectionItem>): void => {
    setFrames((prev) => prev.map((x) => (x.key === key ? { ...x, ...patch } : x)))
  }

  return { inspectPaths, handlePickFiles, handleDrop, removeFile, updateFrame }
}
