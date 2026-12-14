import React from 'react'
import { File, FolderOpen } from 'lucide-react'
import type { Deliverable } from '@shared/protocol'
import { EmptyState } from '../ui/EmptyState'

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

interface DeliverablesTabProps {
  deliverables: Array<Deliverable & { turnNumber?: number }>
  onSelectPreview: (path: string, title: string) => void
}

export const DeliverablesTab: React.FC<DeliverablesTabProps> = ({
  deliverables,
  onSelectPreview
}) => (
          <div className="p-3 space-y-3">
            <div className="da-card-surface rounded-card px-3 py-2.5 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-ink">本任务交付物</div>
                <div className="text-[11px] text-muted-ink mt-0.5">
                  {deliverables.length} 个文件
                  {deliverables.some((d) => d.size) ? ` · 共 ${formatBytes(deliverables.reduce((sum, d) => sum + (d.size ?? 0), 0))}` : ''}
                </div>
              </div>
              <span className="text-[11px] text-subtle-ink shrink-0">按轮次倒序</span>
            </div>
            {deliverables.length === 0 ? (
              <EmptyState
                compact
                icon={<File className="w-4 h-4" />}
                title="还没有交付物"
                description="智能体调用 deliver 交付成品后，会在这里按轮次汇总。"
              />
            ) : (
              <div className="space-y-1">
                {deliverables.map((d) => (
                  <div
                    key={`${d.turnNumber ?? 0}:${d.path}`}
                    className="group flex items-center gap-2 rounded-control border border-line bg-surface-muted/60 px-2.5 py-2"
                  >
                    <span className="w-7 h-7 rounded-control bg-surface border border-line flex items-center justify-center text-muted-ink shrink-0">
                      <File className="w-3.5 h-3.5" />
                    </span>
                    <button
                      type="button"
                      onClick={() => onSelectPreview(d.path, d.title)}
                      className="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div className="text-[13px] text-ink truncate">{d.title}</div>
                      <div className="text-[11px] text-subtle-ink truncate">
                        {d.turnNumber ? `第 ${d.turnNumber} 轮 · ` : ''}
                        {d.path}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => void window.designAgent.shell.showItemInFolder(d.path)}
                      title="在文件夹中显示"
                      className="p-1.5 rounded-control text-subtle-ink hover:text-ink hover:bg-surface cursor-pointer opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
)
