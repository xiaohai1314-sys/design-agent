import React, { useEffect, useState } from 'react'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'
import { ReferenceImageCalibrator } from './ReferenceImageCalibrator'

/**
 * 智能体发起的透视标定中断宿主（ask_perspective_calibration）。
 *
 * 自包含：自己从 store 读挂起态、自己加载底图、自己回传答案，
 * 这样 App.tsx 只需挂一行（该文件已有 900 行冻结线）。
 *
 * 与用户主动从右侧预览栏发起的标定互不影响：那条路径是「把结果拼成提示词发进对话」，
 * 这里是把结构化的线与已知长度直接交回运行时。
 */
export const PerspectiveCalibrationHost: React.FC = () => {
  const activeTaskId = useWorkspaceStore((s) => s.activeTaskId)
  const pending = useWorkspaceStore((s) =>
    s.activeTaskId ? (s.slices[s.activeTaskId]?.pendingPerspectiveCalibration ?? null) : null
  )
  const submit = useWorkspaceStore((s) => s.submitPerspectiveCalibrationAnswer)
  const [dataUrl, setDataUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const imagePath = pending?.imagePath
  const requestId = pending?.id

  useEffect(() => {
    let cancelled = false
    setDataUrl(null)
    setError(null)
    if (!imagePath) return
    void window.designAgent.files
      .readPreview(imagePath)
      .then((res) => {
        if (cancelled) return
        if (res.kind !== 'image' || !res.content) {
          setError('参考图不是可预览的图片，无法标定')
          return
        }
        setDataUrl(res.content)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [imagePath])

  if (!pending || !activeTaskId || !requestId) return null

  if (error) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80">
        <div className="rounded-xl bg-surface p-5 max-w-md space-y-3">
          <div className="text-sm text-ink">无法打开参考图</div>
          <div className="text-xs text-subtle-ink break-all">{error}</div>
          <button
            type="button"
            onClick={() => void submit(activeTaskId, requestId, { action: 'cancel' })}
            className="px-3 py-1.5 rounded-lg border border-line text-xs text-secondary-ink hover:bg-canvas"
          >
            取消标定
          </button>
        </div>
      </div>
    )
  }

  if (!dataUrl) return null

  return (
    <ReferenceImageCalibrator
      key={imagePath}
      imageUrl={dataUrl}
      onCancel={() => void submit(activeTaskId, requestId, { action: 'cancel' })}
      onConfirm={(lines, knownMm, imageSize) =>
        void submit(activeTaskId, requestId, {
          action: 'confirm',
          // 渲染层的 CalibLines 与协议里的结构化线同构，仅字段来源不同
          lines: lines as never,
          knownMm,
          imageWidth: imageSize.w,
          imageHeight: imageSize.h
        })
      }
    />
  )
}
