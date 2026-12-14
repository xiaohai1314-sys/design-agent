import {
  ArrowUp,
  AtSign,
  Brain,
  ChevronDown,
  ChevronRight,
  Compass,
  Eye,
  History,
  MapPin,
  MessageSquare,
  Plug,
  Plus,
  Presentation,
  ShieldCheck,
  Square,
  Upload,
  X
} from 'lucide-react'
import clsx from 'clsx'
import type {
  CcSwitchCandidate,
  McpConnectorInfo,
  ProjectSummary,
  TaskSummary
} from '@shared/ipc'
import type { AgentAttachment, ModelProviderProfile } from '@shared/protocol'
import { FunctionToolChips, type SceneToolboxPreset } from '../SceneToolboxBar'
import { QuickChipsRow } from './QuickChipsRow'
import { useSlashMenuController } from './SlashMenu'
import {
  MODE_PLACEHOLDER,
  ModelingMcpStrip,
  RegulationScopeStrip,
  ReportTemplateSlot
} from '../WorkspaceModeHome'
import { McpConnectorTogglePanel } from '../McpConnectorMenu'
import { ComposerPromptTools } from '../ComposerPromptTools'
import { MODE_CONFIG, type ModeConfigEntry } from '../../modeConfig'
import { imageChannelsOf } from '@shared/imageChannels'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'
import { useShallow } from 'zustand/react/shallow'

export type RegulationScope = 'comprehensive' | 'retrieve' | 'qa'

export interface ComposerCardProps {
  /** 输入框 ref：编辑已发送提问后由 App 聚焦并定位到文末 */
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>
  isHomeEmpty: boolean
  showTodoBar: boolean
  headline: { title: string; subtitle: string }
  activeProj: ProjectSummary | undefined
  templateAttachment: AgentAttachment | undefined
  activeProfile: ModelProviderProfile | undefined
  configuredProfiles: ModelProviderProfile[]
  recognizedCandidates: CcSwitchCandidate[]
  enabledConnectors: McpConnectorInfo[]
  refableTasks: TaskSummary[]
  attachments: AgentAttachment[]
  dragOver: boolean
  running: boolean
  queuedCount: number
  /** 清空当前任务的排队消息（任务被中止、或不想再发时） */
  onClearQueued: () => void
  hasApiKey: boolean
  pendingInterrupt: unknown
  activeScenePreset: SceneToolboxPreset | null
  sceneParamValues: Record<string, string>
  regScope: RegulationScope
  plusMenuOpen: boolean
  plusSubmenu: 'none' | 'recent' | 'conv' | 'mcp'
  permMenuOpen: boolean
  modelMenuOpen: boolean
  setAttachments: React.Dispatch<React.SetStateAction<AgentAttachment[]>>
  setDragOver: React.Dispatch<React.SetStateAction<boolean>>
  setActiveScenePreset: React.Dispatch<React.SetStateAction<SceneToolboxPreset | null>>
  setSceneParamValues: React.Dispatch<React.SetStateAction<Record<string, string>>>
  setRegScope: React.Dispatch<React.SetStateAction<RegulationScope>>
  setPlusMenuOpen: React.Dispatch<React.SetStateAction<boolean>>
  setPlusSubmenu: React.Dispatch<React.SetStateAction<'none' | 'recent' | 'conv' | 'mcp'>>
  setPermMenuOpen: React.Dispatch<React.SetStateAction<boolean>>
  setModelMenuOpen: React.Dispatch<React.SetStateAction<boolean>>
  appendAttachedFiles: (items: AgentAttachment[]) => void
  handleDropFiles: (e: React.DragEvent) => Promise<void>
  handlePaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void
  handlePickFiles: (role?: 'project_material' | 'ppt_template') => Promise<void>
  handleSend: () => void | Promise<void>
  appendSideRequest: (text: string) => Promise<string>
  /** 快速工具芯片被点击：激活对应场景预设（参数在 FunctionToolChips 里就地下拉） */
  onQuickChip: (chipId: string) => void
  /** 打开设置弹窗（固定落在模型渠道页签） */
  onOpenSettings: () => void
}

/** 对话输入卡：附件 chips、模式菜单、权限/模型菜单、发送按钮 */
export function ComposerCard(props: ComposerCardProps): React.JSX.Element {
  // 这些状态由 store 直接提供，避免在 App 里层层透传
  const {
    activeTaskId,
    aiSchemeMode,
    attachConversationRef,
    ccSwitchLoading,
    composerMode,
    composerText,
    draftAnnotations,
    draftConversationRefs,
    importAndActivateCandidate,
    mcpConnectors,
    modelSettings,
    pendingImageChannelId,
    openFilePreview,
    permissionMode,
    pptSelection,
    recentFiles,
    refreshCcSwitchCandidates,
    refreshMcpConnectors,
    refreshRecentFiles,
    removeAnnotationRef,
    removeConversationRef,
    setActiveProfileId,
    setAiSchemeMode,
    setComposerMode,
    setComposerText,
    setPendingImageChannelId,
    setPermissionMode,
    setPptSelection,
    setThinkingEnabled,
    stopTask,
    thinkingEnabled,
    toggleMcpConnector
  } = useWorkspaceStore(
    useShallow((s) => ({
      activeTaskId: s.activeTaskId,
      aiSchemeMode: s.aiSchemeMode,
      attachConversationRef: s.attachConversationRef,
      ccSwitchLoading: s.ccSwitchLoading,
      composerMode: s.composerMode,
      composerText: s.composerText,
      draftAnnotations: s.draftAnnotations,
      draftConversationRefs: s.draftConversationRefs,
      importAndActivateCandidate: s.importAndActivateCandidate,
      mcpConnectors: s.mcpConnectors,
      modelSettings: s.modelSettings,
      pendingImageChannelId: s.pendingImageChannelId,
      openFilePreview: s.openFilePreview,
      permissionMode: s.permissionMode,
      pptSelection: s.pptSelection,
      recentFiles: s.recentFiles,
      refreshCcSwitchCandidates: s.refreshCcSwitchCandidates,
      refreshMcpConnectors: s.refreshMcpConnectors,
      refreshRecentFiles: s.refreshRecentFiles,
      removeAnnotationRef: s.removeAnnotationRef,
      removeConversationRef: s.removeConversationRef,
      setActiveProfileId: s.setActiveProfileId,
      setAiSchemeMode: s.setAiSchemeMode,
      setComposerMode: s.setComposerMode,
      setComposerText: s.setComposerText,
      setPendingImageChannelId: s.setPendingImageChannelId,
      setPermissionMode: s.setPermissionMode,
      setPptSelection: s.setPptSelection,
      setThinkingEnabled: s.setThinkingEnabled,
      stopTask: s.stopTask,
      thinkingEnabled: s.thinkingEnabled,
      toggleMcpConnector: s.toggleMcpConnector
    }))
  )

  // 输入框草稿由 store 驱动：按键只重渲染本组件，不再牵动 App 与整段聊天记录
  const inputText = composerText
  const setInputText = setComposerText

  const pendingChannel =
    pendingImageChannelId && modelSettings?.imageGen?.enabled
      ? imageChannelsOf(modelSettings.imageGen).find(
          (c) => c.enabled && c.id === pendingImageChannelId
        )
      : undefined

  const {
    isHomeEmpty,
    showTodoBar,
    headline,
    activeProj,
    templateAttachment,
    activeProfile,
    configuredProfiles,
    recognizedCandidates,
    enabledConnectors,
    refableTasks,
    attachments,
    dragOver,
    running,
    queuedCount,
    onClearQueued,
    hasApiKey,
    pendingInterrupt,
    activeScenePreset,
    sceneParamValues,
    regScope,
    plusMenuOpen,
    plusSubmenu,
    permMenuOpen,
    modelMenuOpen,
    setAttachments,
    setDragOver,
    setActiveScenePreset,
    setSceneParamValues,
    setRegScope,
    setPlusMenuOpen,
    setPlusSubmenu,
    setPermMenuOpen,
    setModelMenuOpen,
    appendAttachedFiles,
    handleDropFiles,
    handlePaste,
    handlePickFiles,
    handleSend,
    appendSideRequest,
    onQuickChip,
    onOpenSettings
  } = props

  // 斜杠菜单：输入以「/」开头时激活（逻辑与面板都在 SlashMenu，这里只接线）
  const slash = useSlashMenuController({
    inputText,
    setInputText,
    hasApiKey,
    activeProfile,
    configuredProfiles,
    appendSideRequest
  })

  return (
    <div
      className={clsx(isHomeEmpty ? '' : 'px-4 pb-4')}
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDropFiles}
    >
      <div
        className={clsx(
          'relative border bg-surface transition-all px-4 pt-3.5 pb-2.5',
          showTodoBar
            ? 'rounded-t-none rounded-b-[16px] shadow-[0_2px_10px_rgba(24,24,27,0.04)]'
            : 'rounded-modal shadow-[0_2px_16px_rgba(24,24,27,0.05)]',
          dragOver
            ? 'border-brand ring-2 ring-brand-border bg-brand-soft/40'
            : 'border-line focus-within:border-brand/55 focus-within:shadow-[0_4px_18px_rgba(31,78,95,0.08)]'
        )}
      >
        {slash.ui}
        {composerMode === 'report' && isHomeEmpty && (
          <ReportTemplateSlot
            templateAtt={templateAttachment}
            onPickTemplate={() => void handlePickFiles('ppt_template')}
            onClearTemplate={() =>
              setAttachments((prev) => prev.filter((a) => a.role !== 'ppt_template'))
            }
            onHelperPrompt={() =>
              setInputText(
                '请结合附件资料为我策划并制作一套 12-16 页（16:9）可编辑设计汇报 PPT：包含项目定位、场地/现状分析、平面功能分区、核心空间效果图及关键做法对比。'
              )
            }
          />
        )}
        {(attachments.length > 0 ||
              draftAnnotations.length > 0 ||
              draftConversationRefs.length > 0 ||
              pptSelection ||
              enabledConnectors.length > 0 ||
              thinkingEnabled) && (
              <div className="flex flex-wrap gap-1.5 mb-2 pb-2 border-b border-line">
                {thinkingEnabled && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-purple-50 border border-purple-200 text-xs text-purple-800 font-medium">
                    <Brain className="w-3 h-3" />
                    <span>深度思考</span>
                    <button
                      type="button"
                      onClick={() => setThinkingEnabled(false)}
                      className="text-purple-400 hover:text-purple-800 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                )}
                {enabledConnectors.map((conn) => (
                  <span
                    key={conn.name}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-medium"
                  >
                    <span className="inline-flex items-center gap-1">
                      <Plug className="w-3 h-3 text-emerald-600" />
                      <span>{conn.label}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void toggleMcpConnector(conn.name, false)}
                      title={`断开 ${conn.label}`}
                      className="text-emerald-500 hover:text-emerald-900 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
                {pptSelection && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-orange-50 border border-orange-200 text-xs text-orange-900 font-medium">
                    <Presentation className="w-3 h-3 text-orange-600" />
                    <span className="truncate max-w-52">
                      PPT 选区：{pptSelection.referenceLabels?.join('、') || pptSelection.currentSlideId}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPptSelection(null)}
                      className="text-orange-400 hover:text-orange-800 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                )}
                {draftConversationRefs.map((ref) => (
                  <span
                    key={ref.path}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-50 border border-indigo-200 text-xs text-indigo-900 font-medium"
                  >
                    <MessageSquare className="w-3 h-3 text-indigo-600" />
                    <span className="truncate max-w-48">引用：{ref.title}</span>
                    <button
                      type="button"
                      onClick={() => removeConversationRef(ref.path)}
                      className="text-indigo-400 hover:text-indigo-800 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
                {draftAnnotations.map((ann) => (
                  <span
                    key={ann.path}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-brand-soft border border-brand-border text-xs text-brand-deep font-medium"
                  >
                    <MapPin className="w-3 h-3 text-brand" />
                    <span className="truncate max-w-52">
                      {ann.title} · {ann.count} 条批注
                    </span>
                    <button
                      type="button"
                      onClick={() => removeAnnotationRef(ann.path)}
                      className="text-brand/70 hover:text-brand-deep cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
                {attachments.map((att, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface-muted border border-line/70 text-xs text-ink"
                  >
                    <span className="truncate max-w-44">{att.name}</span>
                    <button
                      type="button"
                      onClick={() => openFilePreview(att.path, att.name)}
                      title="在右侧工作台预览"
                      className="text-muted-ink hover:text-brand cursor-pointer"
                    >
                      <Eye className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setAttachments((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="text-muted-ink hover:text-ink cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {queuedCount > 0 && (
              <div className="mb-1 flex items-center gap-2 text-[12px] text-amber-600">
                <span>已排队 {queuedCount} 条消息，本轮结束后自动发送</span>
                <button
                  type="button"
                  onClick={onClearQueued}
                  className="underline underline-offset-2 hover:text-amber-700"
                >
                  清空
                </button>
              </div>
            )}
            {/* 单次生图渠道覆盖（模板/一键同款选中）：只影响下一条消息 */}
            {pendingChannel && (
              <div className="mb-1.5 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-brand-soft border border-brand-border text-[11px] text-brand-deep">
                <span>本轮生图渠道：{pendingChannel.name}</span>
                <button
                  type="button"
                  onClick={() => setPendingImageChannelId(null)}
                  title="取消单次渠道覆盖"
                  className="text-brand/70 hover:text-brand-deep cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}
            {/* 对话内模式切换：首页之外也能看到并切换输入模式，避免被上一轮模式锁死 */}
            {!isHomeEmpty && (
              <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-subtle-ink">模式</span>
                {(Object.values(MODE_CONFIG) as ModeConfigEntry[]).map((m) => {
                  const Icon = m.icon
                  const active = composerMode === m.id
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setComposerMode(m.id)}
                      title={`切换输入模式：${m.label}`}
                      className={clsx(
                        'inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] cursor-pointer transition-colors',
                        active
                          ? 'bg-brand text-white border-brand'
                          : 'bg-surface text-secondary-ink border-line hover:border-brand hover:text-brand'
                      )}
                    >
                      <Icon className="w-3 h-3" />
                      <span>{m.label}</span>
                    </button>
                  )
                })}
              </div>
            )}
            <QuickChipsRow
              composerMode={composerMode}
              hasActivePreset={Boolean(activeScenePreset)}
              disabled={Boolean(pendingInterrupt) || running}
              onPick={onQuickChip}
            />
            <textarea
              ref={props.textareaRef}
              rows={isHomeEmpty ? 3 : 2}
              value={inputText}
              disabled={Boolean(pendingInterrupt)}
              onChange={(e) => setInputText(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (slash.handleKeyDown(e)) return
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void handleSend()
                }
              }}
              placeholder={
                pendingInterrupt
                  ? '请先在上方卡片完成操作授权…'
                  : running
                    ? '当前有任务进行中…（回车排队，本轮结束后自动发送）'
                    : MODE_PLACEHOLDER[composerMode]
              }
              className="w-full resize-none bg-transparent text-[14px] text-ink placeholder:text-subtle-ink outline-none max-h-40 leading-relaxed"
            />

            {composerMode === 'image' && (
              <ComposerPromptTools
                inputText={inputText}
                setInputText={setInputText}
                attachments={attachments}
                onAttachFiles={appendAttachedFiles}
              />
            )}

            {activeScenePreset && (
              <FunctionToolChips
                preset={activeScenePreset}
                paramValues={sceneParamValues}
                onChangeParam={(name, val) =>
                  setSceneParamValues((prev) => ({ ...prev, [name]: val }))
                }
                onClear={() => {
                  setActiveScenePreset(null)
                  setSceneParamValues({})
                }}
              />
            )}

            <div className="flex items-center justify-between gap-2 pt-2 mt-1">
              {/* 左侧：+ 菜单与权限档位（完全访问 / 默认权限） */}
              <div className="flex items-center gap-1">
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      void refreshRecentFiles()
                      void refreshMcpConnectors(true)
                      setPlusSubmenu('none')
                      setPlusMenuOpen((v) => !v)
                    }}
                    title="上传文件、引用对话、软件连接器或高级模式"
                    aria-label="添加附件或工具"
                    className="w-8 h-8 rounded-full flex items-center justify-center text-muted-ink hover:bg-surface-hover cursor-pointer transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                  </button>

                  {plusMenuOpen && (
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
                  )}
                </div>

                {isHomeEmpty && composerMode === 'modeling' ? (
                  <ModelingMcpStrip
                    connectors={mcpConnectors}
                    onToggle={(name, en) => void toggleMcpConnector(name, en)}
                    onRefresh={refreshMcpConnectors}
                  />
                ) : isHomeEmpty && composerMode === 'regulation' ? (
                  <RegulationScopeStrip scope={regScope} onChange={setRegScope} />
                ) : (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setPermMenuOpen((v) => !v)}
                    className={clsx(
                      'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[13px] font-medium cursor-pointer transition-colors',
                      permissionMode === 'auto'
                        ? 'text-amber-600 hover:bg-amber-50/70'
                        : 'text-muted-ink hover:bg-surface-hover'
                    )}
                  >
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>{permissionMode === 'auto' ? '完全访问' : '默认权限'}</span>
                    <ChevronDown className="w-3.5 h-3.5 opacity-70" />
                  </button>

                  {permMenuOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-30"
                        onClick={() => setPermMenuOpen(false)}
                      />
                      <div className="absolute left-0 bottom-10 z-40 w-64 rounded-2xl border border-line bg-surface shadow-xl p-1.5 space-y-1 text-xs">
                        <div className="px-2.5 py-1.5 text-xs font-medium text-subtle-ink">
                          应如何批准智能体操作？
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            void setPermissionMode('default')
                            setPermMenuOpen(false)
                          }}
                          className={clsx(
                            'w-full text-left px-2.5 py-2 rounded-xl transition-colors cursor-pointer',
                            permissionMode === 'default' ? 'bg-surface-hover' : 'hover:bg-surface-hover'
                          )}
                        >
                          <div className="font-medium text-ink">默认权限</div>
                          <div className="text-xs text-subtle-ink mt-0.5">
                            编辑外部文件或执行系统命令时询问确认
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void setPermissionMode('auto')
                            setPermMenuOpen(false)
                          }}
                          className={clsx(
                            'w-full text-left px-2.5 py-2 rounded-xl transition-colors cursor-pointer',
                            permissionMode === 'auto' ? 'bg-amber-50' : 'hover:bg-surface-hover'
                          )}
                        >
                          <div className="font-medium text-amber-700">完全访问</div>
                          <div className="text-xs text-subtle-ink mt-0.5">
                            可不受限制地读写工作区文件与执行命令
                          </div>
                        </button>
                      </div>
                    </>
                  )}
                </div>
                )}
              </div>

              {/* 右侧：模型选择菜单 + 圆形发送/停止钮 */}
              <div className="flex items-center gap-2">
                {modelSettings && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        const nextOpen = !modelMenuOpen
                        setModelMenuOpen(nextOpen)
                        if (nextOpen) void refreshCcSwitchCandidates()
                      }}
                      className={clsx(
                        'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[13px] font-medium cursor-pointer transition-colors max-w-48',
                        hasApiKey
                          ? 'text-secondary-ink hover:bg-surface-hover'
                          : 'text-amber-700 bg-amber-50 hover:bg-amber-100'
                      )}
                    >
                      <span className="truncate">
                        {activeProfile?.model || activeProfile?.label || '请配置模型'}
                      </span>
                      <ChevronDown className="w-3.5 h-3.5 text-subtle-ink shrink-0" />
                    </button>

                    {modelMenuOpen && (
                      <>
                        <div
                          className="fixed inset-0 z-30"
                          onClick={() => setModelMenuOpen(false)}
                        />
                        <div className="absolute right-0 bottom-10 z-40 w-72 rounded-2xl border border-line bg-surface shadow-xl p-1.5 space-y-0.5 text-xs">
                          <div className="max-h-64 overflow-y-auto space-y-0.5">
                            {configuredProfiles.length > 0 && (
                              <>
                                <div className="px-2.5 py-1 text-xs font-medium text-subtle-ink">
                                  已配置模型渠道
                                </div>
                                {configuredProfiles.map((p) => {
                                  const active = p.id === activeProfile?.id
                                  return (
                                    <button
                                      key={p.id}
                                      type="button"
                                      onClick={() => {
                                        void setActiveProfileId(p.id)
                                        setModelMenuOpen(false)
                                      }}
                                      className={clsx(
                                        'w-full text-left px-2.5 py-2 rounded-xl flex flex-col cursor-pointer transition-colors',
                                        active
                                          ? 'bg-surface-hover text-ink font-medium'
                                          : 'text-secondary-ink hover:bg-surface-hover'
                                      )}
                                    >
                                      <span className="truncate">{p.model}</span>
                                      <span className="text-xs text-subtle-ink truncate">
                                        {p.label}
                                      </span>
                                    </button>
                                  )
                                })}
                              </>
                            )}

                            {(recognizedCandidates.length > 0 || ccSwitchLoading) && (
                              <div
                                className={clsx(
                                  configuredProfiles.length > 0 &&
                                    'border-t border-line pt-1 mt-1'
                                )}
                              >
                                <div className="px-2.5 py-1 text-xs font-medium text-muted-ink flex items-center justify-between">
                                  <span>当前激活的本机模型</span>
                                  {ccSwitchLoading && (
                                    <span className="text-xs text-brand">扫描中…</span>
                                  )}
                                </div>
                                {recognizedCandidates.map((c) => (
                                  <button
                                    key={c.uid}
                                    type="button"
                                    onClick={() => {
                                      void importAndActivateCandidate(c)
                                      setModelMenuOpen(false)
                                    }}
                                    className="w-full text-left px-2.5 py-2 rounded-xl flex flex-col cursor-pointer transition-colors text-secondary-ink hover:bg-brand-soft"
                                  >
                                    <div className="flex items-center justify-between gap-1.5">
                                      <span className="truncate font-medium text-ink">{c.model}</span>
                                      {c.isCurrent && (
                                        <span className="text-xs px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 shrink-0">
                                          当前激活
                                        </span>
                                      )}
                                    </div>
                                    <span className="text-xs text-muted-ink truncate">
                                      {c.name} · {c.appType}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}

                            {configuredProfiles.length === 0 &&
                              recognizedCandidates.length === 0 &&
                              !ccSwitchLoading && (
                                <div className="px-2.5 py-2.5 text-xs text-muted-ink">
                                  暂无可用模型，请点击下方手动配置或从 CC Switch 导入。
                                </div>
                              )}
                          </div>

                          <div className="border-t border-line pt-1">
                            <button
                              type="button"
                              onClick={() => {
                                setModelMenuOpen(false)
                                onOpenSettings()
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-xl text-brand font-medium hover:bg-brand-soft cursor-pointer"
                            >
                              配置 API 渠道 / 管理模型…
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                )}

                {running && activeTaskId ? (
                  <button
                    type="button"
                    onClick={() => void stopTask(activeTaskId)}
                    aria-label="停止生成"
                    title="停止生成"
                    className="w-8 h-8 rounded-full bg-ink text-white hover:bg-shade-raised flex items-center justify-center cursor-pointer transition-colors shrink-0"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={
                      !inputText.trim() &&
                      attachments.length === 0 &&
                      draftAnnotations.length === 0 &&
                      draftConversationRefs.length === 0 &&
                      !pptSelection
                    }
                    onClick={() => void handleSend()}
                    aria-label="发送"
                    title="发送"
                    className="w-8 h-8 rounded-full bg-brand text-white hover:bg-brand-hover disabled:bg-line disabled:text-white flex items-center justify-center cursor-pointer disabled:cursor-not-allowed transition-colors shrink-0 shadow-2xs"
                  >
                    <ArrowUp className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
  )
}
