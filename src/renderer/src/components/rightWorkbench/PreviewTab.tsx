import React from 'react'
import {
  BookOpen,
  BrainCircuit,
  Check,
  ExternalLink,
  Eye,
  FolderOpen,
  History,
  MessageSquarePlus,
  Pencil,
  RefreshCw,
  Save
} from 'lucide-react'
import clsx from 'clsx'
import type { FileSnapshotEntry } from '@shared/ipc'
import type {
  AgentAttachment,
  ModelAnnotationRef,
  PptProposal,
  PptWorkbenchSelection
} from '@shared/protocol'
import { previewUrlFor } from '@shared/previewOrigin'
import { BeforeAfterDiffView } from '../BeforeAfterDiffView'
import { ErrorBoundary } from '../ErrorBoundary'
import { MarkdownRenderer } from '../MarkdownRenderer'
import { EmptyState, SkeletonLines } from '../ui/EmptyState'
import type { WorkbenchPreviewState, WorkbenchPreviewTarget } from './types'

// 重型预览器按需加载：只有真正打开对应文件时才拉取 three/pdfjs/office 等 chunk
const CadViewerPanel = React.lazy(() => import('../CadViewerPanel').then((m) => ({ default: m.CadViewerPanel })))
const ModelViewerPanel = React.lazy(() => import('../ModelViewerPanel').then((m) => ({ default: m.ModelViewerPanel })))
const PptWorkbenchPanel = React.lazy(() => import('../PptWorkbenchPanel').then((m) => ({ default: m.PptWorkbenchPanel })))
const PlanCheckPanel = React.lazy(() => import('../PlanCheckPanel').then((m) => ({ default: m.PlanCheckPanel })))
const ClashCheckPanel = React.lazy(() => import('../ClashCheckPanel').then((m) => ({ default: m.ClashCheckPanel })))
const PdfPreviewPanel = React.lazy(() => import('../OfficePreviewPanels').then((m) => ({ default: m.PdfPreviewPanel })))
const SheetPreviewPanel = React.lazy(() => import('../OfficePreviewPanels').then((m) => ({ default: m.SheetPreviewPanel })))
const DocxPreviewPanel = React.lazy(() => import('../OfficePreviewPanels').then((m) => ({ default: m.DocxPreviewPanel })))

/** 本地文件 → agent-preview:// URL（主进程协议流式读盘，大 HTML 不经 IPC 整读内存） */
function previewFileUrl(p: string, root?: string): string {
  return previewUrlFor(p, root)
}

function parseCsvRows(text: string, sep: string): string[][] {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .slice(0, 200)
    .map((line) => line.split(sep).map((cell) => cell.replace(/^"|"$/g, '').trim()))
}

interface PreviewTabProps {
  previewTarget: WorkbenchPreviewTarget | null
  previewState: WorkbenchPreviewState
  setPreviewState: React.Dispatch<React.SetStateAction<WorkbenchPreviewState>>
  rootDir?: string
  currentDir: string
  refreshFiles: (dir: string) => Promise<void>
  snapshots: FileSnapshotEntry[]
  diffMode: boolean
  setDiffMode: React.Dispatch<React.SetStateAction<boolean>>
  reloadTextTick: number
  setReloadTextTick: React.Dispatch<React.SetStateAction<number>>
  onAttachAnnotations: (ref: ModelAnnotationRef) => void
  onAttachFileToChat?: (att: AgentAttachment) => void
  onSendTextToChat?: (text: string) => void
  isReadOnlySkillFile: boolean
  isCadTarget: boolean
  isModelTarget: boolean
  isPdfTarget: boolean
  isSheetTarget: boolean
  isDocxTarget: boolean
  isPptxTarget: boolean
  isCodecheckTarget: boolean
  isClashCheckTarget: boolean
  onSelectPreview: (path: string, title: string) => void
  isHtmlTarget: boolean
  isVideoTarget: boolean
  isUnplayableVideoTarget: boolean
  isPanoramaTarget: boolean
  panoramaError: string | null
  openPanorama: (explicitPath?: string) => Promise<void>
  targetExt: string
  pdfJump: { path: string; page: number } | null
  pptSelection: PptWorkbenchSelection | null
  pendingPptProposals: Record<string, PptProposal>
  onChangePptSelection: (sel: PptWorkbenchSelection | null) => void
  onResolvePptProposal: (
    pptPath: string,
    accept: boolean
  ) => Promise<{ ok?: boolean; canUndo?: boolean; revision?: number; error?: string } | void>
  editingTextMode: boolean
  setEditingTextMode: React.Dispatch<React.SetStateAction<boolean>>
  editedTextDraft: string
  setEditedTextDraft: React.Dispatch<React.SetStateAction<string>>
  textSavedFlag: boolean
  setTextSavedFlag: React.Dispatch<React.SetStateAction<boolean>>
  textSaveError: string | null
  setTextSaveError: React.Dispatch<React.SetStateAction<string | null>>
  setCalibratorOpen: React.Dispatch<React.SetStateAction<boolean>>
}

export const PreviewTab: React.FC<PreviewTabProps> = ({
  previewTarget,
  previewState,
  setPreviewState,
  rootDir,
  currentDir,
  refreshFiles,
  snapshots,
  diffMode,
  setDiffMode,
  reloadTextTick,
  setReloadTextTick,
  onAttachAnnotations,
  onAttachFileToChat,
  onSendTextToChat,
  isReadOnlySkillFile,
  isCadTarget,
  isModelTarget,
  isPdfTarget,
  isSheetTarget,
  isDocxTarget,
  isPptxTarget,
  isCodecheckTarget,
  isClashCheckTarget,
  onSelectPreview,
  isHtmlTarget,
  isVideoTarget,
  isUnplayableVideoTarget,
  isPanoramaTarget,
  panoramaError,
  openPanorama,
  targetExt,
  pdfJump,
  pptSelection,
  pendingPptProposals,
  onChangePptSelection,
  onResolvePptProposal,
  editingTextMode,
  setEditingTextMode,
  editedTextDraft,
  setEditedTextDraft,
  textSavedFlag,
  setTextSavedFlag,
  textSaveError,
  setTextSaveError,
  setCalibratorOpen
}) => (
          <div className="p-3 flex-1 min-h-0 flex flex-col">
            {!previewTarget ? (
              <EmptyState
                icon={<Eye className="w-5 h-5" />}
                title="专业交付件预览视口"
                description="支持直接预览 CAD(.dwg/.dxf)、3D(.skp/.3dm/.obj/.fbx/.glb)、PDF、Excel、Word、PPTX、HTML 与图片；在 CAD 与 3D 视口内可圈选或打点批注。"
              />
            ) : (
              <div className="flex-1 min-h-0 flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-surface-muted border border-line shrink-0">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-ink truncate">
                      {previewTarget.title}
                    </div>
                    <div className="text-xs text-muted-ink font-mono truncate">
                      {previewTarget.path}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {(snapshots.length > 0 || Boolean(previewTarget.compareBeforePath)) && (
                      <button
                        type="button"
                        onClick={() => setDiffMode((v) => !v)}
                        title="查看 Before / After 对比与一键回滚"
                        className={clsx(
                          'inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium cursor-pointer transition-colors',
                          diffMode
                            ? 'bg-brand text-white'
                            : 'bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100'
                        )}
                      >
                        <History className="w-3.5 h-3.5" />
                        <span>
                          {diffMode
                            ? '退出对比'
                            : snapshots.length > 0
                              ? `对比/回滚 (${snapshots.length})`
                              : 'Before/After'}
                        </span>
                      </button>
                    )}
                    {onAttachFileToChat && (
                      <button
                        type="button"
                        onClick={() => {
                          const isImg = /\.(png|jpg|jpeg|webp|gif|bmp|svg)$/i.test(previewTarget.title)
                          onAttachFileToChat({
                            path: previewTarget.path,
                            name: previewTarget.title,
                            kind: isImg ? 'image' : 'file',
                            size: previewState.size
                          })
                        }}
                        title="将此文件加入左侧对话附件"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-brand-soft text-brand hover:bg-brand-soft-hover text-xs font-medium cursor-pointer transition-colors"
                      >
                        <MessageSquarePlus className="w-3.5 h-3.5" />
                        <span>加入对话</span>
                      </button>
                    )}
                    {previewState.kind === 'image' && previewState.content && isPanoramaTarget && (
                      <button
                        type="button"
                        onClick={() => void openPanorama()}
                        title="把 2:1 等距圆柱投影图放进可环视的全景查看器"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer transition-colors"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>全景预览</span>
                      </button>
                    )}
                    {previewState.kind === 'image' && previewState.content && onSendTextToChat && (
                      <button
                        type="button"
                        onClick={() => setCalibratorOpen(true)}
                        title="在参考图上拖 4 条结构线做透视定标，结果自动送进对话让 AI 调 calibrate_perspective"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer transition-colors"
                      >
                        <BrainCircuit className="w-3.5 h-3.5" />
                        <span>透视定标</span>
                      </button>
                    )}
                    {previewState.kind === 'text' && !isReadOnlySkillFile && (
                      <button
                        type="button"
                        onClick={() => setEditingTextMode(!editingTextMode)}
                        title={editingTextMode ? '切换只读预览' : '在线编辑文本/代码'}
                        className={clsx(
                          'inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs cursor-pointer',
                          editingTextMode
                            ? 'bg-shade-strong text-white'
                            : 'text-muted-ink hover:bg-line/70'
                        )}
                      >
                        {editingTextMode ? <Eye className="w-3.5 h-3.5" /> : <Pencil className="w-3.5 h-3.5" />}
                        <span>{editingTextMode ? '预览' : '编辑'}</span>
                      </button>
                    )}
                    {previewState.kind === 'text' && isReadOnlySkillFile && (
                      <span
                        title="技能目录为只读；如需修改，请复制到工作区或用户技能叠加层"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-line bg-surface-muted text-xs text-subtle-ink"
                      >
                        <BookOpen className="w-3.5 h-3.5" />
                        <span>只读技能</span>
                      </span>
                    )}
                    {(previewState.kind === 'text' || previewState.kind === 'html') && (
                      <button
                        type="button"
                        onClick={() => setReloadTextTick((t) => t + 1)}
                        title="重新读取此文件"
                        className="p-1.5 rounded-lg text-muted-ink hover:bg-line/70 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void window.designAgent.shell.openPath(previewTarget.path)}
                      title="使用系统默认软件打开"
                      className="p-1.5 rounded-lg text-muted-ink hover:bg-line/70 cursor-pointer"
                    >
                      <ExternalLink className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void window.designAgent.shell.showItemInFolder(previewTarget.path)}
                      title="在文件夹中定位"
                      className="p-1.5 rounded-lg text-muted-ink hover:bg-line/70 cursor-pointer"
                    >
                      <FolderOpen className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {diffMode ? (
                  <BeforeAfterDiffView
                    filePath={previewTarget.path}
                    rootDir={rootDir}
                    currentKind={previewState.kind === 'html' ? 'binary' : (previewState.kind ?? 'binary')}
                    currentContent={previewState.content}
                    currentSize={previewState.size}
                    snapshots={snapshots}
                    explicitBeforePath={previewTarget.compareBeforePath}
                    onRestored={() => {
                      setReloadTextTick((t) => t + 1)
                      if (currentDir) void refreshFiles(currentDir)
                    }}
                    onClose={() => setDiffMode(false)}
                  />
                ) : isCadTarget ? (
                  <ErrorBoundary name="CAD 预览" key={previewTarget.path}>
                    <React.Suspense fallback={<SkeletonLines rows={5} />}><CadViewerPanel
                      filePath={previewTarget.path}
                      title={previewTarget.title}
                      onAttachAnnotations={onAttachAnnotations}
                    /></React.Suspense>
                  </ErrorBoundary>
                ) : isModelTarget ? (
                  <ErrorBoundary name="3D 预览" key={previewTarget.path}>
                    <React.Suspense fallback={<SkeletonLines rows={5} />}><ModelViewerPanel
                      filePath={previewTarget.path}
                      title={previewTarget.title}
                      rootDir={rootDir}
                      onAttachAnnotations={onAttachAnnotations}
                      onAttachScreenshot={onAttachFileToChat}
                    /></React.Suspense>
                  </ErrorBoundary>
                ) : isPdfTarget ? (
                  <ErrorBoundary name="PDF 预览" key={previewTarget.path}>
                    <React.Suspense fallback={<SkeletonLines rows={5} />}><PdfPreviewPanel
                      filePath={previewTarget.path}
                      {...(pdfJump?.path === previewTarget.path ? { initialPage: pdfJump.page } : {})}
                    /></React.Suspense>
                  </ErrorBoundary>
                ) : isSheetTarget ? (
                  <ErrorBoundary name="表格预览" key={previewTarget.path}>
                    <React.Suspense fallback={<SkeletonLines rows={5} />}><SheetPreviewPanel filePath={previewTarget.path} /></React.Suspense>
                  </ErrorBoundary>
                ) : isDocxTarget ? (
                  <ErrorBoundary name="文档预览" key={previewTarget.path}>
                    <React.Suspense fallback={<SkeletonLines rows={5} />}><DocxPreviewPanel filePath={previewTarget.path} /></React.Suspense>
                  </ErrorBoundary>
                ) : isPptxTarget ? (
                  <ErrorBoundary name="PPT 工作台" key={previewTarget.path}>
                    <React.Suspense fallback={<SkeletonLines rows={5} />}><PptWorkbenchPanel
                      filePath={previewTarget.path}
                      isTemplate={targetExt === 'potx'}
                      selection={pptSelection}
                      pendingProposal={
                        pendingPptProposals[previewTarget.path.replace(/\\/g, '/').toLowerCase()] ?? null
                      }
                      onChangeSelection={onChangePptSelection}
                      onResolveProposal={onResolvePptProposal}
                    /></React.Suspense>
                  </ErrorBoundary>
                ) : isCodecheckTarget ? (
                  <ErrorBoundary name="规范初查" key={previewTarget.path}>
                    <React.Suspense fallback={<SkeletonLines rows={5} />}><PlanCheckPanel filePath={previewTarget.path} title={previewTarget.title} /></React.Suspense>
                  </ErrorBoundary>
                ) : isClashCheckTarget ? (
                  <ErrorBoundary name="碰撞检查" key={previewTarget.path}>
                    <React.Suspense fallback={<SkeletonLines rows={5} />}><ClashCheckPanel
                      filePath={previewTarget.path}
                      title={previewTarget.title}
                      onSelectPreview={onSelectPreview}
                    /></React.Suspense>
                  </ErrorBoundary>
                ) : (
                  <div className="flex-1 min-h-0 rounded-xl border border-line bg-surface-muted/50 overflow-auto p-3">
                    {previewState.loading ? (
                      <div className="py-6 px-2">
                        <SkeletonLines rows={5} />
                      </div>
                    ) : previewState.error ? (
                      <div className="text-xs text-rose-600 py-8 text-center">
                        {previewState.error}
                      </div>
                    ) : previewState.kind === 'html' ? (
                      <iframe
                        key={`${previewTarget.path}:${reloadTextTick}`}
                        title={previewTarget.title}
                        sandbox="allow-scripts"
                        src={previewFileUrl(previewTarget.path, currentDir || rootDir)}
                        className="w-full h-full min-h-[380px] rounded-lg border border-line bg-surface"
                      />
                    ) : previewState.kind === 'image' && previewState.content ? (
                      <>
                        {panoramaError && (
                          <div className="text-xs text-rose-600 py-2 text-center">{panoramaError}</div>
                        )}
                        <img
                          src={previewState.content}
                          alt={previewTarget.title}
                          onLoad={(e) => {
                            const img = e.currentTarget
                            if (!img.naturalWidth || !img.naturalHeight) return
                            setPreviewState((s) => ({
                              ...s,
                              naturalWidth: img.naturalWidth,
                              naturalHeight: img.naturalHeight
                            }))
                          }}
                          className="max-w-full h-auto rounded-lg mx-auto shadow-xs"
                        />
                      </>
                    ) : isUnplayableVideoTarget ? (
                      <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
                        <p className="text-sm text-ink">
                          浏览器内核不支持 {targetExt.toUpperCase()} 内联播放
                        </p>
                        <p className="text-xs text-subtle-ink max-w-sm leading-relaxed">
                          该容器格式（mkv / avi）无法在应用内解码。请用系统播放器打开原文件，
                          或先用 ffmpeg 转成 MP4 后再预览。
                        </p>
                      </div>
                    ) : isVideoTarget ? (
                      // .mp4/.webm 等：agent-preview:// 支持 Range/206 流式，可拖进度
                      <video
                        key={previewTarget.path}
                        controls
                        src={previewUrlFor(previewTarget.path)}
                        className="w-full max-h-[70vh] rounded-lg bg-black"
                      />
                    ) : previewState.kind === 'text' && previewState.content !== undefined ? (
                      editingTextMode ? (
                        <div className="h-full flex flex-col gap-2">
                          <div className="flex items-center justify-between text-xs text-subtle-ink">
                            <span>文件编辑器（直接保存回工作区磁盘）</span>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const res = await window.designAgent.files.saveText(
                                    previewTarget.path,
                                    editedTextDraft,
                                    rootDir
                                  )
                                  if (res.ok) {
                                    setTextSaveError(null)
                                    setTextSavedFlag(true)
                                    setPreviewState((s) => ({ ...s, content: editedTextDraft }))
                                    setReloadTextTick((t) => t + 1)
                                    setTimeout(() => setTextSavedFlag(false), 1500)
                                  } else {
                                    setTextSaveError(res.error ?? '保存失败')
                                  }
                                } catch (err) {
                                  setTextSaveError(err instanceof Error ? err.message : String(err))
                                }
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-medium hover:bg-emerald-700 cursor-pointer"
                            >
                              {textSavedFlag ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
                              <span>{textSavedFlag ? '已保存' : '保存'}</span>
                            </button>
                          </div>
                          {textSaveError && (
                            <div className="text-xs text-rose-600">保存失败：{textSaveError}</div>
                          )}
                          <textarea
                            value={editedTextDraft}
                            onChange={(e) => setEditedTextDraft(e.target.value)}
                            className="flex-1 min-h-[340px] w-full p-3 rounded-lg border border-line bg-surface text-xs font-mono text-ink outline-none focus:border-brand resize-none"
                          />
                        </div>
                      ) : targetExt === 'md' || targetExt === 'markdown' ? (
                        <div className="bg-surface rounded-lg p-4 border border-line/70 design-agent-markdown">
                          <MarkdownRenderer content={previewState.content} />
                        </div>
                      ) : targetExt === 'csv' || targetExt === 'tsv' ? (
                        <div className="overflow-auto bg-surface rounded-lg border border-line">
                          <table className="w-full border-collapse text-xs">
                            <tbody>
                              {parseCsvRows(
                                previewState.content,
                                targetExt === 'tsv' ? '\t' : ','
                              ).map((row, rIdx) => (
                                <tr
                                  key={rIdx}
                                  className={rIdx === 0 ? 'bg-surface-hover font-semibold' : 'border-t border-line'}
                                >
                                  {row.map((cell, cIdx) => (
                                    <td key={cIdx} className="px-2.5 py-1.5 border-r border-line">
                                      {cell}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <pre className="text-xs font-mono text-secondary-ink whitespace-pre-wrap break-words leading-relaxed">
                          {previewState.content}
                        </pre>
                      )
                    ) : (
                      <div className="py-12 text-center space-y-3">
                        <p className="text-xs text-subtle-ink">
                          此文件为专业二进制格式（
                          {(previewState.size ?? 0) > 0
                            ? `${Math.round((previewState.size ?? 0) / 1024)} KB`
                            : ''}
                          ）
                        </p>
                        <button
                          type="button"
                          onClick={() => void window.designAgent.shell.openPath(previewTarget.path)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-shade-strong text-white text-xs font-medium hover:opacity-85 cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>用本机软件打开</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
)
