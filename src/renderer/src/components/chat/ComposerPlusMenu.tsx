import React from 'react'
import {
  AtSign,
  Brain,
  ChevronDown,
  ChevronRight,
  Compass,
  History,
  Plug,
  Presentation,
  Upload
} from 'lucide-react'
import clsx from 'clsx'
import type { McpConnectorInfo, RecentFileEntry, TaskSummary } from '@shared/ipc'
import type { AgentAttachment, ConversationRef } from '@shared/protocol'
import { McpConnectorTogglePanel } from '../McpConnectorMenu'

interface ComposerPlusMenuProps {
  setPlusMenuOpen: React.Dispatch<React.SetStateAction<boolean>>
  plusSubmenu: 'none' | 'recent' | 'conv' | 'mcp'
  setPlusSubmenu: React.Dispatch<React.SetStateAction<'none' | 'recent' | 'conv' | 'mcp'>>
  handlePickFiles: (role?: 'project_material' | 'ppt_template') => Promise<void>
  recentFiles: RecentFileEntry[]
  appendAttachedFiles: (items: AgentAttachment[]) => void
  refableTasks: TaskSummary[]
  attachConversationRef: (ref: ConversationRef) => void
  enabledConnectors: McpConnectorInfo[]
  mcpConnectors: McpConnectorInfo[]
  toggleMcpConnector: (name: string, enabled: boolean) => Promise<void>
  refreshMcpConnectors: (force?: boolean) => Promise<void>
  thinkingEnabled: boolean
  setThinkingEnabled: (on: boolean) => void
  aiSchemeMode: boolean
  setAiSchemeMode: (on: boolean) => void
}

export function ComposerPlusMenu({
  setPlusMenuOpen,
  plusSubmenu,
  setPlusSubmenu,
  handlePickFiles,
  recentFiles,
  appendAttachedFiles,
  refableTasks,
  attachConversationRef,
  enabledConnectors,
  mcpConnectors,
  toggleMcpConnector,
  refreshMcpConnectors,
  thinkingEnabled,
  setThinkingEnabled,
  aiSchemeMode,
  setAiSchemeMode
}: ComposerPlusMenuProps): React.JSX.Element {
  return (
                    <>
                      <div
                        className="fixed inset-0 z-30"
                        onClick={() => {
                          setPlusMenuOpen(false)
                          setPlusSubmenu('none')
                        }}
                      />
                      <div className="absolute left-0 bottom-10 z-40 w-64 rounded-2xl border border-line bg-surface shadow-xl p-1.5 space-y-0.5 text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            setPlusMenuOpen(false)
                            void handlePickFiles('project_material')
                          }}
                          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-secondary-ink hover:bg-surface-hover cursor-pointer"
                        >
                          <Upload className="w-3.5 h-3.5 text-subtle-ink" />
                          <span>上传文件 / 图纸 / 图片</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPlusMenuOpen(false)
                            void handlePickFiles('ppt_template')
                          }}
                          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-secondary-ink hover:bg-surface-hover cursor-pointer"
                        >
                          <Presentation className="w-3.5 h-3.5 text-orange-500" />
                          <span>上传 PPT 版式模板</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setPlusSubmenu((s) => (s === 'recent' ? 'none' : 'recent'))
                          }
                          className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-secondary-ink hover:bg-surface-hover cursor-pointer"
                        >
                          <span className="flex items-center gap-2.5">
                            <History className="w-3.5 h-3.5 text-subtle-ink" />
                            <span>最近使用的文件</span>
                          </span>
                          <ChevronDown
                            className={clsx(
                              'w-3.5 h-3.5 text-subtle-ink transition-transform',
                              plusSubmenu === 'recent' && 'rotate-180'
                            )}
                          />
                        </button>
                        {plusSubmenu === 'recent' && (
                          <div className="mx-1.5 my-1 p-1 rounded-xl bg-surface-muted border border-line max-h-36 overflow-y-auto space-y-0.5">
                            {recentFiles.length === 0 ? (
                              <div className="px-2 py-1.5 text-xs text-subtle-ink">
                                暂无近期文件记录
                              </div>
                            ) : (
                              recentFiles.slice(0, 8).map((rf) => (
                                <button
                                  key={rf.path}
                                  type="button"
                                  onClick={() => {
                                    appendAttachedFiles([
                                      {
                                        path: rf.path,
                                        name: rf.name,
                                        kind: rf.kind,
                                        size: rf.size
                                      }
                                    ])
                                    setPlusMenuOpen(false)
                                  }}
                                  title={rf.path}
                                  className="w-full px-2 py-1 rounded-lg text-left text-xs text-secondary-ink hover:bg-line/60 truncate cursor-pointer"
                                >
                                  📎 {rf.name}
                                </button>
                              ))
                            )}
                          </div>
                        )}

                        <button
                          type="button"
                          onClick={() =>
                            setPlusSubmenu((s) => (s === 'conv' ? 'none' : 'conv'))
                          }
                          className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-secondary-ink hover:bg-surface-hover cursor-pointer"
                        >
                          <span className="flex items-center gap-2.5">
                            <AtSign className="w-3.5 h-3.5 text-subtle-ink" />
                            <span>引用历史对话</span>
                          </span>
                          <ChevronDown
                            className={clsx(
                              'w-3.5 h-3.5 text-subtle-ink transition-transform',
                              plusSubmenu === 'conv' && 'rotate-180'
                            )}
                          />
                        </button>
                        {plusSubmenu === 'conv' && (
                          <div className="mx-1.5 my-1 p-1 rounded-xl bg-surface-muted border border-line max-h-36 overflow-y-auto space-y-0.5">
                            {refableTasks.length === 0 ? (
                              <div className="px-2 py-1.5 text-xs text-subtle-ink">
                                暂无其他历史对话
                              </div>
                            ) : (
                              refableTasks.map((t) => (
                                <button
                                  key={t.id}
                                  type="button"
                                  onClick={() => {
                                    if (t.transcriptPath) {
                                      attachConversationRef({
                                        title: t.title,
                                        path: t.transcriptPath
                                      })
                                    }
                                    setPlusMenuOpen(false)
                                  }}
                                  className="w-full px-2 py-1 rounded-lg text-left text-xs text-secondary-ink hover:bg-line/60 truncate cursor-pointer"
                                >
                                  💬 {t.title}
                                </button>
                              ))
                            )}
                          </div>
                        )}

                        <div
                          className="relative"
                          onMouseEnter={() => setPlusSubmenu('mcp')}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setPlusSubmenu((s) => (s === 'mcp' ? 'none' : 'mcp'))
                            }
                            className={clsx(
                              'w-full flex items-center justify-between px-3 py-2 rounded-xl text-secondary-ink hover:bg-surface-hover cursor-pointer transition-colors',
                              plusSubmenu === 'mcp' && 'bg-surface-hover text-ink'
                            )}
                          >
                            <span className="flex items-center gap-2.5">
                              <Plug className="w-3.5 h-3.5 text-brand" />
                              <span>
                                连接器{enabledConnectors.length > 0 ? ` (${enabledConnectors.length})` : ''}
                              </span>
                            </span>
                            <ChevronRight className="w-3.5 h-3.5 text-subtle-ink" />
                          </button>
                          {plusSubmenu === 'mcp' && (
                            <div className="absolute left-full bottom-[-44px] pl-2 z-50">
                              <McpConnectorTogglePanel
                                connectors={mcpConnectors}
                                onToggle={(name, en) => toggleMcpConnector(name, en)}
                                onRefresh={refreshMcpConnectors}
                              />
                            </div>
                          )}
                        </div>

                        <div className="my-1 border-t border-line" />
                        <button
                          type="button"
                          onClick={() => setThinkingEnabled(!thinkingEnabled)}
                          className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-secondary-ink hover:bg-surface-hover cursor-pointer"
                        >
                          <span className="flex items-center gap-2.5">
                            <Brain className="w-3.5 h-3.5 text-purple-600" />
                            <span>深度思考</span>
                          </span>
                          <span
                            className={clsx(
                              'text-xs font-medium',
                              thinkingEnabled ? 'text-purple-600' : 'text-subtle-ink'
                            )}
                          >
                            {thinkingEnabled ? '开' : '关'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setAiSchemeMode(!aiSchemeMode)}
                          className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-ink hover:bg-surface-hover cursor-pointer"
                        >
                          <span className="flex items-center gap-2.5">
                            <Compass className="w-3.5 h-3.5 text-brand" />
                            <span>AI 方案策略</span>
                          </span>
                          <span
                            className={clsx(
                              'text-xs font-medium',
                              aiSchemeMode ? 'text-brand' : 'text-muted-ink'
                            )}
                          >
                            {aiSchemeMode ? '开' : '关'}
                          </span>
                        </button>
                      </div>
                    </>
  )
}
