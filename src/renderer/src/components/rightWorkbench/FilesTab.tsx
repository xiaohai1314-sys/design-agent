import React from 'react'
import { ArrowUp, File, Folder, FolderOpen, RefreshCw } from 'lucide-react'
import type { WorkspaceEntry } from '@shared/ipc'
import { EmptyState } from '../ui/EmptyState'

interface FilesTabProps {
  currentDir: string
  setCurrentDir: React.Dispatch<React.SetStateAction<string>>
  entries: WorkspaceEntry[]
  goParentDir: () => void
  refreshFiles: (dir: string) => Promise<void>
  onSelectPreview: (path: string, title: string) => void
}

export const FilesTab: React.FC<FilesTabProps> = ({
  currentDir,
  setCurrentDir,
  entries,
  goParentDir,
  refreshFiles,
  onSelectPreview
}) => (
          <div className="p-3 space-y-2">
            {currentDir ? (
              <>
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-surface-muted border border-line text-xs text-secondary-ink">
                  <button
                    type="button"
                    onClick={goParentDir}
                    title="返回上级目录"
                    className="p-1 rounded hover:bg-surface-hover cursor-pointer"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <span className="truncate flex-1 font-mono" title={currentDir}>
                    {currentDir}
                  </span>
                  <button
                    type="button"
                    onClick={() => void refreshFiles(currentDir)}
                    title="刷新"
                    className="p-1 rounded hover:bg-surface-hover cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void window.designAgent.shell.openPath(currentDir)}
                    title="在资源管理器中打开"
                    className="p-1 rounded hover:bg-surface-hover cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                  </button>
                </div>

                {entries.length === 0 ? (
                  <EmptyState
                    compact
                    icon={<FolderOpen className="w-4 h-4" />}
                    title="当前工作区暂无文件"
                    description="发送消息或上传图纸/模型后，工作区文件将显示在这里。"
                  />
                ) : (
                  <div className="divide-y divide-line/60 border border-line rounded-xl overflow-hidden bg-surface">
                    {entries.map((item) => (
                      <button
                        key={item.path}
                        type="button"
                        onClick={() => {
                          if (item.isDirectory) {
                            setCurrentDir(item.path)
                          } else {
                            onSelectPreview(item.path, item.name)
                          }
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-left text-xs hover:bg-surface-muted transition-colors cursor-pointer"
                      >
                        {item.isDirectory ? (
                          <Folder className="w-4 h-4 text-amber-500 shrink-0" />
                        ) : (
                          <File className="w-4 h-4 text-muted-ink shrink-0" />
                        )}
                        <span className="truncate flex-1 text-ink">{item.name}</span>
                        {!item.isDirectory && (
                          <span className="text-xs text-muted-ink tabular-nums shrink-0">
                            {item.size < 1024
                              ? `${item.size} B`
                              : `${Math.round(item.size / 1024)} KB`}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <EmptyState
                compact
                icon={<Folder className="w-4 h-4" />}
                title="暂无活动工作区"
                description="新建或选择一个对话后，这里将展示对应的工作区目录。"
              />
            )}
          </div>
)
