import React, { useState } from 'react'
import { Camera } from 'lucide-react'
import {
  VIEWPORT_CAPTURE_HOSTS,
  type ViewportCaptureHostId
} from '../../viewportCapture'

/**
 * 工具栏「视口截取」下拉（第 6 项）：选宿主 → 经画布 AI 任务通道取图落板。
 * 每项都写明前置条件（宿主程序打开 + 对应连接器启用），不满足时任务会
 * 如实失败并转便签说明，不用桌面截图冒充。
 */
export const CanvasCaptureButton: React.FC<{
  onCapture: (hostId: ViewportCaptureHostId) => void
  /** 在底部工具坞中使用时菜单向上展开（默认向下） */
  dropUp?: boolean
}> = ({ onCapture, dropUp = false }) => {
  const [open, setOpen] = useState(false)
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="把建模宿主当前视口截取为图片落到画布"
        className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-secondary-ink transition-colors hover:bg-surface-hover hover:text-ink cursor-pointer"
      >
        <Camera className="w-3.5 h-3.5" />
        视口截取
      </button>
      {open ? (
        <>
          <button
            type="button"
            aria-label="关闭视口截取菜单"
            className="fixed inset-0 z-30 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div
            className={
              dropUp
                ? 'absolute left-0 bottom-full z-40 mb-1 w-64 rounded-lg border border-line bg-elevated py-1 shadow-xl'
                : 'absolute left-0 top-full z-40 mt-1 w-64 rounded-lg border border-line bg-elevated py-1 shadow-xl'
            }
          >
            {VIEWPORT_CAPTURE_HOSTS.map((host) => (
              <button
                key={host.id}
                type="button"
                onClick={() => {
                  setOpen(false)
                  onCapture(host.id)
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-surface-hover cursor-pointer"
              >
                <span className="block text-[12px] text-ink">截取 {host.label} 视口</span>
                <span className="block text-[11px] leading-snug text-tertiary-ink">
                  {host.requirement}
                </span>
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  )
}
