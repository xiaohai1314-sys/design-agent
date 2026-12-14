import React, { useEffect, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  BookCheck,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Quote,
  ExternalLink,
  GitFork,
  FileSpreadsheet,
  FileText,
  Globe,
  Image as ImageIcon,
  Layers,
  LoaderCircle,
  MessageSquareMore,
  Presentation,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  SplitSquareHorizontal,
  Stethoscope,
  ThumbsDown,
  ThumbsUp,
  Video,
  Wrench,
  X,
  XCircle
} from 'lucide-react'
import clsx from 'clsx'
import type { PersistedTurnItem, ToolCallRecord } from '@shared/ipc'
import type {
  EstimateDepthToolData,
  GenerateMeshDraftToolData,
  ImageCompareToolData,
  ModelingGateToolData,
  PerspectiveCalibrationToolData,
  DimensionCorrectionToolData
} from '@shared/modelingTypes'
import type {
  AskImageEditToolData,
  AskUserToolData,
  AsyncSubagentToolData,
  Deliverable,
  GenerateImageToolData,
  InspirationToolData,
  PptWorkbenchToolData,
  RegulationChunk,
  RegulationToolData,
  WebSearchToolData
} from '@shared/protocol'
import type { GenerateVideoToolData } from '@shared/videoTypes'
import type { ImageReviewToolData } from '@shared/imageReviewTypes'
import { ReviewFeedback } from './ReviewFeedback'
import { previewUrlFor } from '@shared/previewOrigin'
import { useWorkspaceStore } from '../store/useWorkspaceStore'
import { InspirationThumb } from './InspirationGallery'
import { MarkdownRenderer } from './MarkdownRenderer'
import { RegulationReaderModal } from './RegulationReaderModal'
import {
  RegulationEvidenceDrawer,
  collectRegulationTurnData
} from './RegulationEvidenceDrawer'
import { RegulationBookView } from './RegulationBookView'
import { useWindowPresence } from '../hooks/useWindowPresence'

function formatSize(size?: number): string {
  if (!size || size < 0) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
  return `${(size / (1024 * 1024)).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)}MB`
}

function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return ''
  const totalSec = Math.max(1, Math.floor(ms / 1000))
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  if (m <= 0) return `${s}s`
  return `${m}m ${s}s`
}

function splitFileName(name: string): { base: string; ext: string } {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return { base: name, ext: '' }
  return { base: name.slice(0, dot), ext: name.slice(dot) }
}

function extBadge(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name.trim())
  return m ? m[1].toUpperCase() : 'FILE'
}

const DeliverableIcon: React.FC<{ kind: Deliverable['kind'] }> = ({ kind }) => {
  switch (kind) {
    case 'slides':
      return <Presentation className="w-5 h-5 text-orange-500" />
    case 'spreadsheet':
      return <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
    case 'image':
      return <ImageIcon className="w-5 h-5 text-subtle-ink" />
    case 'video':
      return <Video className="w-5 h-5 text-indigo-500" />
    case 'pdf':
      return <FileText className="w-5 h-5 text-rose-500" />
    default:
      return <FileText className="w-5 h-5 text-brand" />
  }
}

const ImageThumbPreview: React.FC<{ path: string; title: string }> = ({ path, title }) => {
  const [thumbSrc, setThumbSrc] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    window.designAgent.files
      .readPreview(path)
      .then((res) => {
        if (!cancelled && res.kind === 'image' && res.content) {
          setThumbSrc(res.content)
        }
      })
      .catch(() => {
        /* ignore thumbnail read failure; fallback icon renders */
      })
    return () => {
      cancelled = true
    }
  }, [path])

  if (!thumbSrc) {
    return (
      <div className="w-10 h-10 rounded-lg bg-line/70 flex items-center justify-center shrink-0">
        <ImageIcon className="w-4 h-4 text-subtle-ink" />
      </div>
    )
  }

  return (
    <img
      src={thumbSrc}
      alt={title}
      className="w-10 h-10 rounded-lg object-cover shrink-0 bg-line"
    />
  )
}

type PreviewDeliverableFn = (
  path: string,
  title: string,
  options?: { compareBeforePath?: string; compareMode?: boolean }
) => void

const ToolCallItem: React.FC<{
  tc: ToolCallRecord
  onPreviewDeliverable?: PreviewDeliverableFn
  /** 当前回合是否仍在运行：历史/崩溃轮次不再显示可点的「取消」 */
  turnStreaming?: boolean
}> = ({ tc, onPreviewDeliverable, turnStreaming = false }) => {
  const [expanded, setExpanded] = useState(false)
  const [readerChunk, setReaderChunk] = useState<RegulationChunk | null>(null)
  const activeTaskId = useWorkspaceStore((s) => s.activeTaskId)
  const [cancellingAsync, setCancellingAsync] = useState(false)

  const asyncJob =
    tc.name === 'start_async_task' &&
    tc.toolData &&
    typeof tc.toolData === 'object' &&
    (tc.toolData as { kind?: string }).kind === 'async_subagent'
      ? (tc.toolData as AsyncSubagentToolData)
      : null
  const asyncStatus: AsyncSubagentToolData['status'] | null = (() => {
    if (!asyncJob) return null
    const events = tc.subagentEvents ?? []
    let latest: AsyncSubagentToolData['status'] = asyncJob.status
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (e.type === 'status' && e.status) {
        latest = e.status
        break
      }
    }
    // 启动瞬间就会有一条 status=running；回合已结束仍停在 running，说明任务未正常收尾
    // （崩溃/强制关闭），按已取消处理，避免历史卡片同时挂绿勾和「运行中」
    return latest === 'running' && !turnStreaming ? 'cancelled' : latest
  })()
  const asyncStatusLabel =
    asyncStatus === 'running'
      ? '运行中'
      : asyncStatus === 'completed'
        ? '已完成'
        : asyncStatus === 'failed'
          ? '失败'
          : asyncStatus === 'cancelled'
            ? '已取消'
            : ''
  const asyncError = (() => {
    if (!asyncJob) return undefined
    const events = tc.subagentEvents ?? []
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (e.type === 'status') return e.error
    }
    return undefined
  })()
  const asyncActive = Boolean(asyncJob) && asyncStatus === 'running' && turnStreaming

  const cancelAsync = async (): Promise<void> => {
    if (!asyncJob || !activeTaskId || cancellingAsync) return
    setCancellingAsync(true)
    try {
      await window.designAgent.agent.cancelAsyncTask({
        threadId: activeTaskId,
        taskId: asyncJob.taskId
      })
    } finally {
      setCancellingAsync(false)
    }
  }

  const askData =
    tc.toolData &&
    typeof tc.toolData === 'object' &&
    (tc.toolData as { kind?: string }).kind === 'ask_user'
      ? (tc.toolData as AskUserToolData)
      : null

  if (askData) {
    return (
      <div className="my-1 rounded-xl border border-line/80 bg-surface-muted/70 px-3 py-2 text-xs">
        <div className="flex items-center gap-1.5 font-medium text-secondary-ink mb-1">
          <MessageSquareMore className="w-3.5 h-3.5 text-subtle-ink" />
          <span>需求已澄清</span>
        </div>
        <div className="space-y-1 text-muted-ink">
          {askData.questions.map((q, idx) => {
            const ans = askData.answers[idx]
            const val =
              ans?.text?.trim() ||
              (ans?.selected && ans.selected.length > 0 ? ans.selected.join('、') : '已跳过')
            return (
              <div key={idx} className="flex flex-wrap gap-1">
                <span className="text-subtle-ink">{q.question}：</span>
                <span className="font-medium text-ink">{val}</span>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  const regData =
    tc.toolData &&
    typeof tc.toolData === 'object' &&
    (tc.toolData as { kind?: string }).kind === 'regulation_chunks'
      ? (tc.toolData as RegulationToolData)
      : null

  const imgEditData =
    tc.toolData &&
    typeof tc.toolData === 'object' &&
    (tc.toolData as { kind?: string }).kind === 'ask_image_edit'
      ? (tc.toolData as AskImageEditToolData)
      : null

  const webSearchData =
    tc.toolData &&
    typeof tc.toolData === 'object' &&
    (tc.toolData as { kind?: string }).kind === 'web_search'
      ? (tc.toolData as WebSearchToolData)
      : null

  const reviewData =
    tc.toolData &&
    typeof tc.toolData === 'object' &&
    (tc.toolData as { kind?: string }).kind === 'image_review'
      ? (tc.toolData as ImageReviewToolData)
      : null

  const inspData =
    tc.toolData &&
    typeof tc.toolData === 'object' &&
    (tc.toolData as { kind?: string }).kind === 'search_inspiration'
      ? (tc.toolData as InspirationToolData)
      : null

  const videoData =
    tc.toolData &&
    typeof tc.toolData === 'object' &&
    (tc.toolData as { kind?: string }).kind === 'generate_video'
      ? (tc.toolData as GenerateVideoToolData)
      : null
  // 一次续查可能恢复多个视频：videos 有值时逐条渲染，否则回退单条 videoPath
  const videoList: Array<{ videoPath: string; channelName?: string; model?: string }> = videoData
    ? videoData.videos?.length
      ? videoData.videos
      : [{ videoPath: videoData.videoPath, channelName: videoData.channelName, model: videoData.model }]
    : []

  const pptWbData =
    tc.toolData &&
    typeof tc.toolData === 'object' &&
    (tc.toolData as { kind?: string }).kind === 'ppt_workbench'
      ? (tc.toolData as PptWorkbenchToolData)
      : null

  const genImageData =
    tc.toolData &&
    typeof tc.toolData === 'object' &&
    (tc.toolData as { kind?: string }).kind === 'generate_image'
      ? (tc.toolData as GenerateImageToolData)
      : null

  const modelingData = (() => {
    if (!tc.toolData || typeof tc.toolData !== 'object') return null
    const kind = (tc.toolData as { kind?: string }).kind
    if (kind === 'image_compare') return tc.toolData as ImageCompareToolData
    if (kind === 'estimate_depth') return tc.toolData as EstimateDepthToolData
    if (kind === 'generate_mesh_draft') return tc.toolData as GenerateMeshDraftToolData
    if (kind === 'modeling_gate') return tc.toolData as ModelingGateToolData
    if (kind === 'perspective_calibration') return tc.toolData as PerspectiveCalibrationToolData
    if (kind === 'dimension_correction') return tc.toolData as DimensionCorrectionToolData
    return null
  })()

  return (
    <div className="rounded-lg border border-line/70 bg-surface-muted/60 overflow-hidden">
      {/* 用 div 而非 button：折叠态头部要放「取消」按钮，嵌套 button 是非法 HTML */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded(!expanded)}
        onKeyDown={(e) => {
          // 只处理头部自身获得焦点时的键盘；内部「取消」按钮的按键冒泡上来时不能再切换展开态
          if (e.target !== e.currentTarget) return
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setExpanded(!expanded)
          }
        }}
        className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-surface-hover/70 transition-colors cursor-pointer"
      >
        {asyncJob && asyncStatus === 'running' && turnStreaming ? (
          <LoaderCircle className="w-3.5 h-3.5 text-indigo-500 animate-spin shrink-0" />
        ) : asyncJob && asyncStatus === 'failed' ? (
          <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
        ) : asyncJob && asyncStatus === 'cancelled' ? (
          <XCircle className="w-3.5 h-3.5 text-subtle-ink shrink-0" />
        ) : tc.status === 'running' ? (
          <LoaderCircle className="w-3.5 h-3.5 text-subtle-ink animate-spin shrink-0" />
        ) : tc.status === 'error' ? (
          <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
        ) : (
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        )}

        {tc.name === 'task' ? (
          <Layers className="w-3.5 h-3.5 text-subtle-ink shrink-0" />
        ) : regData ? (
          <BookCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        ) : webSearchData ? (
          <Globe className="w-3.5 h-3.5 text-sky-600 shrink-0" />
        ) : reviewData ? (
          <ShieldCheck
            className={clsx(
              'w-3.5 h-3.5 shrink-0',
              reviewData.reviewed
                ? reviewData.pass
                  ? 'text-emerald-600'
                  : 'text-rose-500'
                : 'text-subtle-ink'
            )}
          />
        ) : inspData ? (
          <Sparkles className="w-3.5 h-3.5 text-violet-600 shrink-0" />
        ) : pptWbData ? (
          <Presentation className="w-3.5 h-3.5 text-orange-600 shrink-0" />
        ) : modelingData?.kind === 'modeling_gate' ? (
          <ShieldCheck
            className={clsx(
              'w-3.5 h-3.5 shrink-0',
              modelingData.readyToDeliver ? 'text-emerald-600' : 'text-amber-600'
            )}
          />
        ) : modelingData ? (
          <Wrench className="w-3 h-3 text-subtle-ink shrink-0" />
        ) : (
          <Wrench className="w-3 h-3 text-subtle-ink shrink-0" />
        )}

        <span className="font-medium text-secondary-ink shrink-0">{tc.message}</span>
        {regData ? (
          <span className="text-subtle-ink truncate flex-1">
            命中 {regData.total} 条规范条文
          </span>
        ) : webSearchData ? (
          <span className="text-subtle-ink truncate flex-1">
            检索「{webSearchData.query}」· {webSearchData.results.length} 条结果
            {webSearchData.provider ? ` · ${webSearchData.provider}` : ''}
          </span>
        ) : reviewData ? (
          <span
            className={clsx(
              'truncate flex-1',
              reviewData.reviewed
                ? reviewData.pass
                  ? 'text-emerald-700'
                  : 'text-rose-600'
                : 'text-subtle-ink'
            )}
          >
            {reviewData.reviewed
              ? `审图${reviewData.pass ? '通过' : '未通过'}${
                  typeof reviewData.score === 'number' ? ` · ${reviewData.score} 分` : ''
                }${reviewData.issues.length > 0 ? ` · ${reviewData.issues.length} 项问题` : ''}`
              : '未能自动审查'}
          </span>
        ) : inspData ? (
          <span className="text-subtle-ink truncate flex-1">
            检索「{inspData.query}」· 本地命中 {inspData.total} 条
            {inspData.webFallbackUsed ? ' · 已联网补充' : ''}
          </span>
        ) : pptWbData ? (
          <span className="text-subtle-ink truncate flex-1">
            {pptWbData.summary || `${pptWbData.action} (${pptWbData.slideCount ?? 0} 页)`}
          </span>
        ) : modelingData?.kind === 'modeling_gate' ? (
          <span
            className={clsx(
              'truncate flex-1',
              modelingData.readyToDeliver ? 'text-emerald-700' : 'text-amber-700'
            )}
          >
            {modelingData.readyToDeliver
              ? '建模闸门通过 · 可交付'
              : `建模闸门未通过 · ${modelingData.blockers.length} 项阻断`}
          </span>
        ) : modelingData ? (
          <span className="text-subtle-ink truncate flex-1">
            {modelingData.kind === 'image_compare'
              ? `比对图 · ${modelingData.mode}`
              : modelingData.kind === 'estimate_depth'
                ? `深度图 · ${modelingData.channelName || '未知渠道'}`
                : modelingData.kind === 'perspective_calibration'
                  ? `透视定标 · ${modelingData.mode || '一点透视'}`
                  : modelingData.kind === 'dimension_correction'
                    ? `尺寸修正 · ${modelingData.correctionCount} 项`
                    : '网格毛坯 · 参考层不可交付'}
          </span>
        ) : videoData ? (
          <span className="text-subtle-ink truncate flex-1">
            视频已生成 · {videoData.model || videoData.channelName || '视频渠道'}
          </span>
        ) : imgEditData ? (
          <span className="text-subtle-ink truncate flex-1">
            {imgEditData.result === 'confirmed' ? '已完成局部圈选标注' : '已取消标注'}
          </span>
        ) : tc.status === 'running' && tc.progress?.kind === 'video' ? (
          <span className="text-sky-600 truncate flex-1">
            {tc.progress.phase === 'submitted'
              ? '已提交远端，等待生成…'
              : `生成中 · 已查询 ${tc.progress.pollCount} 次${tc.progress.status ? `（${tc.progress.status}）` : ''}`}
          </span>
        ) : tc.delta ? (
          <span className="text-subtle-ink font-mono truncate flex-1">{tc.delta}</span>
        ) : (
          <span className="flex-1" />
        )}
        {genImageData?.referenceImagePath && onPreviewDeliverable && (
          <span
            role="button"
            tabIndex={0}
            onClick={(e) => {
              e.stopPropagation()
              const title = genImageData.imagePath.split(/[\\/]/).pop() || '局部重绘对比.png'
              onPreviewDeliverable(genImageData.imagePath, title, {
                compareBeforePath: genImageData.referenceImagePath,
                compareMode: true
              })
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                e.stopPropagation()
                const title = genImageData.imagePath.split(/[\\/]/).pop() || '局部重绘对比.png'
                onPreviewDeliverable(genImageData.imagePath, title, {
                  compareBeforePath: genImageData.referenceImagePath,
                  compareMode: true
                })
              }
            }}
            title="在工作台打开 Before / After 滑块对比"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-brand-soft border border-brand-border text-brand hover:bg-brand-soft-hover text-xs font-medium shrink-0"
          >
            <SplitSquareHorizontal className="w-3 h-3" />
            <span>滑块对比</span>
          </span>
        )}
        {asyncJob && (
          <span
            className={clsx(
              'text-xs shrink-0',
              asyncStatus === 'failed'
                ? 'text-rose-600'
                : asyncStatus === 'completed'
                  ? 'text-emerald-600'
                  : asyncStatus === 'cancelled'
                    ? 'text-subtle-ink'
                    : 'text-indigo-600'
            )}
          >
            {asyncStatusLabel}
          </span>
        )}
        {asyncActive && activeTaskId && (
          <button
            type="button"
            disabled={cancellingAsync}
            onClick={(e) => {
              e.stopPropagation()
              void cancelAsync()
            }}
            className="shrink-0 text-xs px-2 py-0.5 rounded-md border border-line bg-surface text-secondary-ink hover:text-rose-600 hover:border-rose-200 disabled:opacity-50 cursor-pointer"
          >
            {cancellingAsync ? '取消中…' : '取消'}
          </button>
        )}
        <ChevronRight
          className={clsx(
            'w-3.5 h-3.5 text-subtle-ink transition-transform shrink-0',
            expanded && 'rotate-90'
          )}
        />
      </div>

      {expanded && (
        <div className="px-3 py-2 border-t border-line/60 bg-surface text-xs space-y-2">
          {reviewData && (
            <div className="space-y-1.5">
              <div
                className={clsx(
                  'font-medium',
                  reviewData.reviewed
                    ? reviewData.pass
                      ? 'text-emerald-700'
                      : 'text-rose-700'
                    : 'text-muted-ink'
                )}
              >
                {reviewData.reviewed
                  ? `自动审图：${reviewData.pass ? '通过' : '未通过'}${
                      typeof reviewData.score === 'number' ? ` · ${reviewData.score} 分` : ''
                    }`
                  : '自动审图：未能完成'}
              </div>
              {reviewData.reason && (
                <div className="text-muted-ink whitespace-pre-wrap">{reviewData.reason}</div>
              )}
              {reviewData.issues.length > 0 && (
                <ul className="list-disc pl-5 text-secondary-ink space-y-0.5">
                  {reviewData.issues.map((issue, i) => (
                    <li key={i}>{issue}</li>
                  ))}
                </ul>
              )}
              {reviewData.promptFix && (
                <div className="text-amber-800 bg-amber-50/90 border border-amber-200/80 rounded px-2 py-1 whitespace-pre-wrap">
                  改图建议：{reviewData.promptFix}
                </div>
              )}
              {reviewData.reviewed && !reviewData.pass && (
                <ReviewFeedback
                  imagePath={reviewData.imagePath}
                  issues={reviewData.issues}
                  taskId={activeTaskId ?? undefined}
                  callId={tc.id}
                />
              )}
            </div>
          )}
          {regData && regData.retrievedChunks.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-emerald-700 font-medium">检索命中的规范依据：</div>
              {regData.retrievedChunks.map((ch, idx) => (
                <div key={idx} className="p-2 rounded bg-emerald-50/50 border border-emerald-100 space-y-1">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="font-semibold text-ink">
                      {ch.standardNo}《{ch.standardName}》
                      {ch.clauseId ? ` 第 ${ch.clauseId} 条` : ''}
                    </div>
                    <div className="flex items-center gap-1 shrink-0 text-xs">
                      {typeof ch.pageNo === 'number' && ch.pageNo > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-surface border border-line text-muted-ink font-mono">
                          P.{ch.pageNo}
                        </span>
                      )}
                      <span
                        className={clsx(
                          'px-1.5 py-0.5 rounded font-medium',
                          ch.validityStatus.includes('废止')
                            ? 'bg-rose-100 text-rose-700'
                            : ch.validityStatus.includes('替代')
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-emerald-100 text-emerald-800'
                        )}
                      >
                        {ch.validityStatus}
                      </span>
                    </div>
                  </div>
                  {(ch.supersededBy || ch.warningText) && (
                    <div className="text-xs text-amber-800 bg-amber-50/90 border border-amber-200/80 rounded px-1.5 py-0.5">
                      {ch.warningText || `部分强条已由 ${ch.supersededBy} 替代`}
                    </div>
                  )}
                  <div className="text-muted-ink line-clamp-3">{ch.text}</div>
                  <button
                    type="button"
                    onClick={() => setReaderChunk(ch)}
                    className="inline-flex items-center gap-1 text-xs text-emerald-700 hover:text-emerald-900 hover:underline cursor-pointer"
                  >
                    <BookOpen className="w-3 h-3" />
                    <span>查看原文</span>
                  </button>
                </div>
              ))}
            </div>
          )}

          {webSearchData && webSearchData.results.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-sky-700 font-medium">
                联网检索参考来源{webSearchData.provider ? `（${webSearchData.provider}）` : ''}：
              </div>
              {webSearchData.results.map((r, idx) => (
                <div key={idx} className="p-2 rounded bg-sky-50/50 border border-sky-100 space-y-0.5">
                  <div className="font-semibold text-ink truncate">{r.title}</div>
                  {/^https?:\/\//i.test(r.url) ? (
                    <a
                      href={r.url}
                      target="_blank"
                      rel="noreferrer"
                      title={r.url}
                      className="inline-flex items-center gap-1 max-w-full text-xs text-sky-700 font-mono hover:underline"
                    >
                      <ExternalLink className="w-3 h-3 shrink-0" />
                      <span className="truncate">{r.url}</span>
                    </a>
                  ) : (
                    <div className="text-xs text-sky-700 font-mono truncate">{r.url}</div>
                  )}
                  {r.snippet && <div className="text-muted-ink line-clamp-2">{r.snippet}</div>}
                </div>
              ))}
            </div>
          )}

          {inspData && inspData.localHits.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-violet-700 font-medium">
                本地灵感 / 素材命中{inspData.vectorUsed ? '（CLIP 语义）' : ''}：
              </div>
              {inspData.localHits.map((h) => {
                const isImg = Boolean(h.filePath && /\.(png|jpe?g|webp|gif|bmp)$/i.test(h.filePath))
                return (
                  <div
                    key={h.id}
                    className="p-2 rounded bg-violet-50/50 border border-violet-100 flex items-start gap-2.5"
                  >
                    {isImg && h.filePath && (
                      <InspirationThumb
                        path={h.filePath}
                        title={h.title}
                        className="w-16 h-16 shrink-0"
                        onClick={() => onPreviewDeliverable?.(h.filePath!, h.title)}
                      />
                    )}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="font-semibold text-ink truncate">
                        {h.kind === 'recipe' ? '参考图' : '素材'} · {h.title}
                      </div>
                      {(h.style || h.buildingType) && (
                        <div className="text-xs text-violet-700">
                          {[h.style, h.buildingType].filter(Boolean).join(' / ')}
                        </div>
                      )}
                      {h.filePath && (
                        <div className="text-xs text-subtle-ink font-mono truncate">{h.filePath}</div>
                      )}
                      {!h.filePath && h.sourceUrl && (
                        <div className="text-xs text-violet-700 font-mono truncate">{h.sourceUrl}</div>
                      )}
                      <div className="flex items-center gap-2 flex-wrap pt-0.5 text-xs">
                        <span className="text-subtle-ink">来源：{h.source}</span>
                        {h.filePath && onPreviewDeliverable && (
                          <button
                            type="button"
                            onClick={() => onPreviewDeliverable(h.filePath!, h.title)}
                            className="text-brand hover:underline cursor-pointer"
                          >
                            预览
                          </button>
                        )}
                        {isImg && h.filePath && (
                          <button
                            type="button"
                            onClick={() => {
                              const st = useWorkspaceStore.getState()
                              st.setPendingCanvasAsset({ path: h.filePath!, name: h.title, kind: 'image' })
                              st.setActiveView('canvas')
                            }}
                            className="text-brand hover:underline cursor-pointer"
                          >
                            发到画布
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          {inspData && inspData.webResults && inspData.webResults.length > 0 && (
            <div className="space-y-1">
              <div className="text-sky-700 font-medium">
                联网补充灵感{inspData.webProvider ? `（${inspData.webProvider}）` : ''}：
              </div>
              {inspData.webResults.map((w, idx) => (
                <div key={idx} className="p-2 rounded bg-sky-50/50 border border-sky-100 space-y-0.5">
                  <div className="font-semibold text-ink truncate">{w.title}</div>
                  {/^https?:\/\//i.test(w.url) && (
                    <a
                      href={w.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-sky-700 font-mono hover:underline max-w-full"
                    >
                      <ExternalLink className="w-3 h-3 shrink-0" />
                      <span className="truncate">{w.url}</span>
                    </a>
                  )}
                </div>
              ))}
            </div>
          )}

          {videoList.length > 0 && (
            <div className="space-y-1.5">
              <div className="font-medium text-brand">
                {videoList.length > 1 ? `生成的视频（${videoList.length} 个）：` : '生成的视频：'}
              </div>
              {videoList.map((v) => (
                <div key={v.videoPath} className="space-y-1">
                  <video
                    controls
                    src={previewUrlFor(v.videoPath)}
                    className="w-full max-h-[360px] rounded-lg bg-black"
                  />
                  <div className="text-xs text-subtle-ink font-mono truncate">{v.videoPath}</div>
                </div>
              ))}
            </div>
          )}

          {modelingData && (
            <div className="space-y-1.5">
              <div className="font-medium text-brand">建模产物 / 闸门：</div>
              {modelingData.kind === 'image_compare' && onPreviewDeliverable && (
                <button
                  type="button"
                  onClick={() =>
                    onPreviewDeliverable(
                      modelingData.outPath,
                      modelingData.outPath.split(/[\\/]/).pop() || '比对图.png'
                    )
                  }
                  className="inline-flex items-center gap-1 text-xs text-brand hover:underline cursor-pointer"
                >
                  <ImageIcon className="w-3 h-3" />
                  查看比对图
                </button>
              )}
              {modelingData.kind === 'estimate_depth' && onPreviewDeliverable && (
                <button
                  type="button"
                  onClick={() =>
                    onPreviewDeliverable(
                      modelingData.depthPath,
                      modelingData.depthPath.split(/[\\/]/).pop() || '深度图.png'
                    )
                  }
                  className="inline-flex items-center gap-1 text-xs text-brand hover:underline cursor-pointer"
                >
                  <ImageIcon className="w-3 h-3" />
                  查看深度图
                </button>
              )}
              {modelingData.kind === 'generate_mesh_draft' && (
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-amber-700">
                    参考资产：已锁定为不可交付层，请照毛坯重建干净模型。
                  </div>
                  {onPreviewDeliverable && modelingData.meshPath && (
                    <button
                      type="button"
                      onClick={() =>
                        onPreviewDeliverable(
                          modelingData.meshPath,
                          modelingData.meshPath.split(/[\\/]/).pop() || '毛坯.glb'
                        )
                      }
                      className="inline-flex items-center gap-1 text-xs text-brand hover:underline cursor-pointer shrink-0"
                    >
                      3D 预览毛坯
                    </button>
                  )}
                </div>
              )}
              {modelingData.kind === 'modeling_gate' && (
                <div className={clsx('space-y-1', modelingData.readyToDeliver ? 'text-emerald-700' : 'text-amber-700')}>
                  <div>{modelingData.readyToDeliver ? '闸门通过，可交付' : '闸门未通过，禁止宣称完成'}</div>
                  {modelingData.blockers.map((b, idx) => (
                    <div key={idx}>- {b}</div>
                  ))}
                  {modelingData.warnings.map((w, idx) => (
                    <div key={`w-${idx}`}>- 提醒：{w}</div>
                  ))}
                </div>
              )}
              {modelingData.kind === 'image_compare' && (modelingData.edgeIoU !== undefined || modelingData.meanEdgeDistancePx !== undefined) && (
                <div className="text-xs text-subtle-ink">
                  结构贴合：IoU {modelingData.edgeIoU?.toFixed(3) ?? '—'} · 平均边缘偏差 {modelingData.meanEdgeDistancePx?.toFixed(1) ?? '—'}px
                </div>
              )}
              {modelingData.kind === 'perspective_calibration' && (
                <div className="text-xs text-subtle-ink">
                  {modelingData.mode
                    ? `焦距 ${modelingData.f35Mm?.toFixed(1) ?? '—'}mm · 比例 ${modelingData.scaleMmPerPx?.toFixed(3) ?? '—'} mm/px`
                    : `正面比例 ${modelingData.scaleFrontMmPerPx?.toFixed(4) ?? '—'} mm/px · 估算高 ${modelingData.estHeightMm ?? '—'}mm · 估算进深 ${modelingData.estDepthMm ?? '—'}mm`}
                  {' · '}{modelingData.evidencePath}
                </div>
              )}
              {modelingData.kind === 'dimension_correction' && (
                <div className="text-xs text-subtle-ink">
                  修正 {modelingData.correctionCount} 项 · 不可自动修正 {modelingData.uncorrectableCount} 项 · 下一步 {modelingData.nextStep} · {modelingData.reason}
                </div>
              )}
              <div className="font-mono text-[11px] text-subtle-ink break-all">
                {modelingData.kind === 'image_compare'
                  ? modelingData.outPath
                  : modelingData.kind === 'estimate_depth'
                    ? modelingData.depthPath
                    : modelingData.kind === 'generate_mesh_draft'
                      ? modelingData.meshPath
                      : ''}
              </div>
            </div>
          )}

          {tc.args && Object.keys(tc.args).length > 0 && (
            <div>
              <div className="text-subtle-ink mb-1">
                {tc.name === 'execute' ? '执行脚本 / 命令：' : '调用参数：'}
              </div>
              {tc.name === 'execute' && typeof tc.args.command === 'string' ? (
                <div className="rounded-lg border border-line bg-surface-muted p-2.5 text-xs text-secondary-ink space-y-1.5">
                  {typeof tc.args.description === 'string' && tc.args.description.trim() && (
                    <div className="text-muted-ink font-medium">{tc.args.description}</div>
                  )}
                  <pre className="font-mono text-secondary-ink whitespace-pre-wrap break-all max-h-40 overflow-y-auto leading-relaxed">
                    {tc.args.command}
                  </pre>
                </div>
              ) : (
                <pre className="p-2.5 rounded-lg border border-line bg-surface-muted text-secondary-ink whitespace-pre-wrap break-all max-h-40 overflow-y-auto leading-relaxed">
                  {JSON.stringify(tc.args, null, 2)}
                </pre>
              )}
            </div>
          )}

          {tc.subagentEvents && tc.subagentEvents.length > 0 && (
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <div className="text-indigo-600 font-medium">
                  子任务执行过程{asyncJob ? `：${asyncJob.description}` : ''}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {asyncStatusLabel && (
                    <span
                      className={clsx(
                        'text-xs px-1.5 py-0.5 rounded-full border',
                        asyncStatus === 'running'
                          ? 'text-indigo-700 bg-indigo-50 border-indigo-200'
                          : asyncStatus === 'completed'
                            ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                            : asyncStatus === 'failed'
                              ? 'text-rose-700 bg-rose-50 border-rose-200'
                              : 'text-muted-ink bg-surface-hover border-line'
                      )}
                    >
                      {asyncStatusLabel}
                    </span>
                  )}
                  {asyncActive && activeTaskId && (
                    <button
                      type="button"
                      disabled={cancellingAsync}
                      onClick={() => void cancelAsync()}
                      className="text-xs px-2 py-0.5 rounded-md border border-line bg-surface text-secondary-ink hover:text-rose-600 hover:border-rose-200 disabled:opacity-50 cursor-pointer"
                    >
                      {cancellingAsync ? '取消中…' : '取消'}
                    </button>
                  )}
                </div>
              </div>
              <div className="p-2 rounded bg-indigo-50/50 border border-indigo-100 space-y-1 max-h-44 overflow-y-auto">
                {tc.subagentEvents
                  .filter((e) => e.type === 'tool')
                  .map((e, idx) => (
                    <div key={idx} className="text-secondary-ink font-mono">
                      • {e.message || e.name}
                    </div>
                  ))}
                <div className="text-muted-ink whitespace-pre-wrap">
                  {tc.subagentEvents
                    .filter((e) => e.type === 'token')
                    .map((e) => e.delta)
                    .join('')}
                </div>
                {asyncJob && asyncStatus === 'failed' && asyncError && (
                  <div className="text-rose-600 whitespace-pre-wrap">失败原因：{asyncError}</div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
      {readerChunk && (
        <RegulationReaderModal
          cite={readerChunk.cite}
          fallback={readerChunk}
          onClose={() => setReaderChunk(null)}
          {...(onPreviewDeliverable
            ? {
                onOpenPdf: (path: string, page: number): void => {
                  const title = path.split(/[\\/]/).pop() ?? 'PDF'
                  onPreviewDeliverable(path, title)
                  window.dispatchEvent(
                    new CustomEvent('design-agent:pdf-goto-page', { detail: { path, page } })
                  )
                  setReaderChunk(null)
                }
              }
            : {})}
        />
      )}
    </div>
  )
}

interface DeliverableCardProps {
  item: Deliverable
  onPreview: (path: string, title: string) => void
  /** 这张图的出图元数据（提示词 + 画幅/种子/负向词/强度 + 渠道） */
  genMeta?: ReuseImageMeta
  /** 「再来一张」：带上出图参数回填输入区 */
  onReuseImage?: (meta: ReuseImageMeta) => void
  /** 兜底：只回填提示词文本 */
  onReusePrompt?: (text: string) => void
}

const DeliverableCard: React.FC<DeliverableCardProps> = ({
  item,
  onPreview,
  genMeta,
  onReuseImage,
  onReusePrompt
}) => {
  const imagePrompt = genMeta?.prompt
  const [menuOpen, setMenuOpen] = useState(false)
  const [promptOpen, setPromptOpen] = useState(false)
  const [copiedImg, setCopiedImg] = useState(false)
  const { base, ext } = splitFileName(item.title)
  const metaText = [extBadge(item.title), formatSize(item.size)].filter(Boolean).join(' · ')

  const sendToCanvas = (): void => {
    const store = useWorkspaceStore.getState()
    store.setPendingCanvasAsset({ path: item.path, name: item.title, kind: 'image' })
    store.setActiveView('canvas')
  }

  return (
    <div className="min-w-0">
      <div
        onClick={() => onPreview(item.path, item.title)}
        className="relative group flex items-center gap-2.5 rounded-xl bg-surface-muted hover:bg-surface-hover p-3 transition-colors cursor-pointer min-w-0"
      >
      {item.kind === 'image' ? (
        <ImageThumbPreview path={item.path} title={item.title} />
      ) : (
        <div className="w-10 h-10 rounded-lg bg-surface/80 flex items-center justify-center shrink-0">
          <DeliverableIcon kind={item.kind} />
        </div>
      )}

      <div className="min-w-0 flex-1">
        <div
          className="flex items-baseline text-[13px] font-medium text-ink leading-5"
          title={item.title}
        >
          <span className="truncate">{base}</span>
          {ext && <span className="shrink-0 font-semibold">{ext}</span>}
        </div>
        {metaText && (
          <div className="text-xs text-subtle-ink mt-0.5 tabular-nums">{metaText}</div>
        )}
      </div>

      <div className="relative shrink-0" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={() => setMenuOpen(!menuOpen)}
          className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-4 py-1.5 text-xs text-secondary-ink hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
        >
          <span>打开</span>
          <ChevronDown className="w-3.5 h-3.5 text-subtle-ink" />
        </button>

        {menuOpen && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
            <div className="absolute right-0 bottom-10 z-40 w-40 rounded-xl border border-line bg-surface shadow-lg p-1 text-xs space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  onPreview(item.path, item.title)
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
              >
                预览
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  void window.designAgent.shell.openPath(item.path)
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
              >
                默认应用打开
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  void window.designAgent.shell.showItemInFolder(item.path)
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
              >
                打开所在文件夹
              </button>
              {item.kind === 'image' && (
                <button
                  type="button"
                  onClick={async () => {
                    const r = await window.designAgent.clipboard.writeImage(item.path)
                    if (r.ok) {
                      setCopiedImg(true)
                      setTimeout(() => setCopiedImg(false), 1500)
                    }
                    setMenuOpen(false)
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
                >
                  {copiedImg ? '已复制图片' : '复制图片'}
                </button>
              )}
              {item.kind === 'image' && (
                <>
                  {imagePrompt && (onReuseImage || onReusePrompt) && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false)
                        if (onReuseImage && genMeta) onReuseImage(genMeta)
                        else onReusePrompt?.(imagePrompt)
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
                    >
                      再来一张
                    </button>
                  )}
                  {imagePrompt && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false)
                        setPromptOpen((v) => !v)
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
                    >
                      {promptOpen ? '收起提示词' : '查看提示词'}
                    </button>
                  )}
                  {onReusePrompt && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false)
                        // 直接打开局部标注弹窗，不再经模型转一道
                        window.dispatchEvent(
                          new CustomEvent('design-agent:open-image-edit', { detail: { imagePath: item.path } })
                        )
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
                    >
                      局部修改
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false)
                      sendToCanvas()
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
                  >
                    发送到画布
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false)
                      // 直达全景：先让右侧面板显示该图（非全景时错误提示有处可显示），
                      // 再请工作台按 2:1 校验后打开全景，避免普通图片被硬撑成球面
                      onPreview?.(item.path, item.title)
                      window.dispatchEvent(
                        new CustomEvent('design-agent:open-panorama', { detail: { path: item.path } })
                      )
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
                  >
                    全景查看
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  void window.designAgent.files.saveAs(item.path)
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg text-secondary-ink hover:bg-surface-hover cursor-pointer"
              >
                另存为
              </button>
            </div>
          </>
        )}
      </div>
      </div>
      {promptOpen && imagePrompt && (
        <div className="mt-1.5 rounded-lg border border-line bg-surface p-2 text-xs text-muted-ink whitespace-pre-wrap">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="font-medium text-secondary-ink">当时的生图提示词</span>
            <button
              type="button"
              onClick={() => setPromptOpen(false)}
              title="关闭提示词"
              aria-label="关闭提示词"
              className="-mr-0.5 -mt-0.5 p-0.5 rounded text-subtle-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {imagePrompt}
        </div>
      )}
    </div>
  )
}

const FEEDBACK_STORAGE_KEY = 'design-agent:turn-feedback'

/** 点赞/点踩记录在本地（按轮次 id），重渲染、切换会话后仍保留 */
function readTurnFeedback(turnId: string): 'up' | 'down' | null {
  try {
    const raw = localStorage.getItem(FEEDBACK_STORAGE_KEY)
    if (!raw) return null
    const map = JSON.parse(raw) as Record<string, 'up' | 'down'>
    return map[turnId] ?? null
  } catch {
    return null
  }
}

function writeTurnFeedback(turnId: string, value: 'up' | 'down' | null): void {
  try {
    const raw = localStorage.getItem(FEEDBACK_STORAGE_KEY)
    const map = raw ? (JSON.parse(raw) as Record<string, 'up' | 'down'>) : {}
    if (value) map[turnId] = value
    else delete map[turnId]
    localStorage.setItem(FEEDBACK_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // 本地存储不可用时忽略
  }
}

/** 「再来一张」恢复用的出图元数据（来自该图的 generate_image 工具数据） */
export interface ReuseImageMeta {
  prompt: string
  size?: string
  seed?: number
  negative?: string
  strength?: number
  channelId?: string
}

interface AssistantTurnViewProps {
  turn: Extract<PersistedTurnItem, { role: 'assistant' }>
  /** 这是第几轮助手回复（从 1 开始），用于轮次标识与引用 */
  turnNumber?: number
  isLastTurn: boolean
  onPreviewDeliverable: PreviewDeliverableFn
  onPickSuggestion: (text: string) => void
  /** 「再来一张」：带上出图参数回填输入区（size/seed/负向词/强度 + 单次渠道） */
  onReuseImage?: (meta: ReuseImageMeta) => void
  onContinueInterrupted?: () => void
  onRetry?: () => void
  /** 追问分支：从当前回答分叉出一个继承上下文的新任务继续问 */
  onBranch?: () => void
  /** 打开错误诊断面板（读取工作区里落盘的结构化诊断） */
  onShowDiagnostics?: () => void
}

export const AssistantTurnView: React.FC<AssistantTurnViewProps> = ({
  turn,
  turnNumber,
  isLastTurn,
  onPreviewDeliverable,
  onPickSuggestion,
  onReuseImage,
  onContinueInterrupted,
  onRetry,
  onBranch,
  onShowDiagnostics
}) => {
  const [traceOpen, setTraceOpen] = useState(false)
  const [reasoningOpen, setReasoningOpen] = useState(false)
  const [copiedAnswer, setCopiedAnswer] = useState(false)
  const [feedback, setFeedback] = useState<'up' | 'down' | null>(() => readTurnFeedback(turn.id))
  const [copiedRef, setCopiedRef] = useState(false)
  const [nowTs, setNowTs] = useState(() => Date.now())
  // 正文 <source>cite</source> 引用芯片点开的规范原文阅读器
  const [bodyCite, setBodyCite] = useState<string | null>(null)
  // 规范引用抽屉与整本定位
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [bookTarget, setBookTarget] = useState<{ standardNo: string; clauseId: string } | null>(null)
  const regTurn = React.useMemo(() => collectRegulationTurnData(turn.toolCalls), [turn.toolCalls])
  /**
   * 后置门禁：本轮真正检索到过的条号。正文里 <source> 引了集合外的条号时，
   * 芯片会标成「未核实」——模型凭记忆补条号是规范问答最危险的幻觉。
   */
  const openPdfAtPage = React.useCallback(
    (path: string, page: number): void => {
      const title = path.split(/[\\/]/).pop() ?? 'PDF'
      onPreviewDeliverable(path, title)
      // 预览面板打开后按 path 匹配跳页，避免把别的文件的页码套上去
      window.dispatchEvent(new CustomEvent('design-agent:pdf-goto-page', { detail: { path, page } }))
      setBodyCite(null)
    },
    [onPreviewDeliverable]
  )

  const verifiedCites = React.useMemo(() => {
    const set = new Set<string>()
    for (const tc of turn.toolCalls) {
      const data = tc.toolData as
        | { kind?: string; retrievedChunks?: Array<{ cite?: string }> }
        | undefined
      if (data?.kind !== 'regulation_chunks' || !Array.isArray(data.retrievedChunks)) continue
      for (const chunk of data.retrievedChunks) {
        if (chunk?.cite) set.add(chunk.cite)
      }
    }
    return set
  }, [turn.toolCalls])

  const toggleFeedback = (next: 'up' | 'down'): void => {
    const value = feedback === next ? null : next
    setFeedback(value)
    writeTurnFeedback(turn.id, value)
  }

  const isStreaming = turn.status === 'streaming'
  const hasReasoning = turn.reasoning.trim().length > 0
  const hasProcess = turn.toolCalls.length > 0 || hasReasoning
  const processOpen = isStreaming || traceOpen

  // 流式秒表：窗口隐藏/失焦时暂停跳动（presence），回到前台立即恢复；耗时按 createdAt 计算，不受暂停影响
  const presence = useWindowPresence()
  useEffect(() => {
    if (!isStreaming || presence !== 'active') return
    setNowTs(Date.now())
    const timer = setInterval(() => setNowTs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [isStreaming, presence])

  useEffect(() => {
    if (isStreaming) setTraceOpen(false)
  }, [isStreaming])

  const elapsedMs = isStreaming
    ? Math.max(0, nowTs - turn.createdAt)
    : turn.finishedAt && turn.finishedAt >= turn.createdAt
      ? turn.finishedAt - turn.createdAt
      : undefined
  const elapsedLabel = formatDuration(elapsedMs)

  const statusLabel = isStreaming
    ? '处理中'
    : turn.status === 'error'
      ? '失败'
      : turn.status === 'aborted'
        ? '已停止'
        : '已处理'
  const statusMeta =
    turn.status === 'error' ? '· 已中断' : elapsedLabel

  const imageDeliverables = (turn.deliverables ?? []).filter((d) => d.kind === 'image')
  const docDeliverables = (turn.deliverables ?? []).filter((d) => d.kind !== 'image')
  // 交付图卡快捷操作：按路径找回当时的生图提示词
  const genByPath = new Map<string, ReuseImageMeta>()
  for (const tc of turn.toolCalls ?? []) {
    const td = tc.toolData as
      | {
          kind?: string
          imagePath?: string
          imagePaths?: string[]
          prompt?: string
          size?: string
          seed?: number
          negativePrompt?: string
          strength?: number
          channelId?: string
        }
      | undefined
    if (td?.kind === 'generate_image' && td.prompt) {
      const meta: ReuseImageMeta = {
        prompt: td.prompt,
        ...(td.size ? { size: td.size } : {}),
        ...(td.seed !== undefined ? { seed: td.seed } : {}),
        ...(td.negativePrompt ? { negative: td.negativePrompt } : {}),
        ...(td.strength !== undefined ? { strength: td.strength } : {}),
        ...(td.channelId ? { channelId: td.channelId } : {})
      }
      // 批量出图时 imagePaths 含全部成图，逐张登记，让每张交付卡都能「再来一张 / 查看提示词」
      const paths = td.imagePaths?.length ? td.imagePaths : td.imagePath ? [td.imagePath] : []
      for (const p of paths) genByPath.set(p.replace(/\\/g, '/'), meta)
    }
  }

  const copyTurnRef = async (): Promise<void> => {
    const firstLine = turn.content.trim().split(/\r?\n/)[0] ?? ''
    const ref = `第 ${turnNumber ?? '?'} 轮${firstLine ? `：${firstLine.slice(0, 40)}` : ''}`
    try {
      await navigator.clipboard.writeText(ref)
      setCopiedRef(true)
      setTimeout(() => setCopiedRef(false), 1500)
    } catch {
      // ignore clipboard errors
    }
  }

  const copyAnswer = async (): Promise<void> => {
    const text = turn.content.trim()
    if (!text) return
    await navigator.clipboard.writeText(text)
    setCopiedAnswer(true)
    setTimeout(() => setCopiedAnswer(false), 1500)
  }

  return (
    <div className="space-y-3 text-[15px] text-ink">
      {/* 折叠式单行执行态摘要（TaskStatusRow：默认折叠为「已处理 5m 48s >」 / 「失败 · 已中断 >」） */}
      {hasProcess && (
        <div className="space-y-2.5">
          <button
            type="button"
            onClick={() => !isStreaming && setTraceOpen((v) => !v)}
            aria-expanded={processOpen}
            title={processOpen ? '收起处理过程' : '展开处理过程'}
            className={clsx(
              'inline-flex items-center gap-1.5 text-[13px] select-none transition-colors',
              !isStreaming && 'cursor-pointer hover:opacity-80'
            )}
          >
            {turnNumber ? (
              <span className="text-[11px] font-medium text-subtle-ink tabular-nums">#{turnNumber}</span>
            ) : null}
            <span className="font-semibold text-ink">{statusLabel}</span>
            {statusMeta && <span className="text-subtle-ink tabular-nums">{statusMeta}</span>}
            {!isStreaming && (
              <ChevronRight
                className={clsx(
                  'w-3.5 h-3.5 text-subtle-ink transition-transform',
                  processOpen && 'rotate-90'
                )}
              />
            )}
          </button>

          {processOpen && (
            <div className="ml-1.5 pl-4 border-l border-dashed border-line space-y-2">
              {hasReasoning && (
                <div className="space-y-1">
                  <button
                    type="button"
                    onClick={() => setReasoningOpen((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-xs text-subtle-ink hover:text-secondary-ink cursor-pointer"
                  >
                    <span className="font-medium text-secondary-ink">
                      {isStreaming && !turn.content ? '深度思考中…' : '已深度思考'}
                    </span>
                    <ChevronRight
                      className={clsx(
                        'w-3.5 h-3.5 text-subtle-ink transition-transform',
                        reasoningOpen && 'rotate-90'
                      )}
                    />
                  </button>
                  {reasoningOpen && (
                    <div className="rounded-xl border border-line/70 bg-surface-muted/70 px-3 py-2 text-xs text-muted-ink whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                      {turn.reasoning}
                    </div>
                  )}
                </div>
              )}

              {turn.toolCalls.length > 0 && (
                <div className="space-y-1.5">
                  {turn.toolCalls.map((tc) => (
                    <ToolCallItem
                      key={tc.id}
                      tc={tc}
                      onPreviewDeliverable={onPreviewDeliverable}
                      turnStreaming={turn.status === 'streaming'}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 主回答内容（直接铺在白底，无边框/黑色头像框） */}
      {turn.content ? (
        <div className="design-agent-markdown text-[15px] leading-[1.7] text-ink">
          <MarkdownRenderer
            content={turn.content}
            onOpenCitation={setBodyCite}
            {...(verifiedCites.size > 0 ? { verifiedCites } : {})}
          />
        </div>
      ) : isStreaming && !hasProcess ? (
        <div className="inline-flex items-center gap-2 text-[13px] text-subtle-ink">
          <LoaderCircle className="w-3.5 h-3.5 animate-spin text-subtle-ink" />
          <span>思考中…</span>
        </div>
      ) : null}

      {/* 规范依据入口：打开引用抽屉看命中条文与证据登记状态 */}
      {(regTurn.chunks.length > 0 || regTurn.evidence) && (
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-emerald-800 hover:bg-emerald-100 cursor-pointer"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>
              规范依据 · 命中 {regTurn.chunks.length} 条
              {regTurn.verifiedCites.size > 0 ? ` · 已核验 ${regTurn.verifiedCites.size} 条` : ''}
              {regTurn.evidence
                ? regTurn.evidence.status === 'accepted'
                  ? ' · 证据已登记'
                  : ' · 证据待补证'
                : ''}
            </span>
          </button>
        </div>
      )}

      {/* 交付到成果区 · N 个文件 */}
      {turn.deliverables && turn.deliverables.length > 0 && (
        <div className="pt-1 space-y-2.5">
          <div className="text-xs font-medium text-subtle-ink">
            交付到成果区 · {turn.deliverables.length} 个文件
          </div>
          {docDeliverables.length > 0 && (
            <div className="space-y-2.5">
              {docDeliverables.map((item, idx) => (
                <DeliverableCard key={`doc-${idx}`} item={item} onPreview={onPreviewDeliverable} />
              ))}
            </div>
          )}
          {imageDeliverables.length > 0 && (
            <div
              className={clsx(
                'grid gap-2.5',
                imageDeliverables.length >= 3
                  ? 'grid-cols-1 sm:grid-cols-3'
                  : imageDeliverables.length === 2
                    ? 'grid-cols-1 sm:grid-cols-2'
                    : 'grid-cols-1'
              )}
            >
              {imageDeliverables.map((item, idx) => (
                <DeliverableCard
                  key={`img-${idx}`}
                  item={item}
                  onPreview={onPreviewDeliverable}
                  genMeta={genByPath.get(item.path.replace(/\\/g, '/'))}
                  onReuseImage={onReuseImage}
                  onReusePrompt={onPickSuggestion}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* 错误横幅（红底/红字告警条 + 重试） */}
      {turn.status === 'error' && (
        <div className="space-y-2">
          <div className="flex items-start gap-2 rounded-xl border border-rose-200/80 bg-rose-50/70 px-3.5 py-2.5 text-[13px] text-rose-600">
            <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
            <span className="whitespace-pre-wrap leading-relaxed">
              {turn.errorMessage || '任务执行意外中断，请重试。'}
            </span>
          </div>
          {((isLastTurn && onRetry) || onShowDiagnostics) && (
            <div className="flex items-center gap-2.5">
              {isLastTurn && onRetry && (
                <>
                  <button
                    type="button"
                    onClick={onRetry}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1 text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-subtle-ink" />
                    <span>重试</span>
                  </button>
                  <span className="text-xs text-subtle-ink">将沿用本轮输入重新发送一条消息</span>
                </>
              )}
              {onShowDiagnostics && (
                <button
                  type="button"
                  onClick={onShowDiagnostics}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1 text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer transition-colors"
                >
                  <Stethoscope className="w-3.5 h-3.5 text-rose-500" />
                  <span>查看诊断</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* 中断态 */}
      {turn.status === 'aborted' && (
        <div className="inline-flex items-center gap-2 text-xs text-subtle-ink">
          <span>已停止</span>
          {isLastTurn && onContinueInterrupted && (
            <button
              type="button"
              onClick={onContinueInterrupted}
              className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
            >
              继续生成
            </button>
          )}
        </div>
      )}

      {/* 底部操作图标栏（复制 / 点赞 / 点踩） */}
      {turn.status === 'completed' && (turn.content.trim() || (turn.deliverables?.length ?? 0) > 0) && (
        <div className="flex items-center gap-1 pt-0.5 text-subtle-ink">
          <button
            type="button"
            onClick={() => void copyAnswer()}
            title="复制"
            aria-label="复制"
            className="p-1.5 rounded-lg hover:bg-surface-hover hover:text-secondary-ink cursor-pointer transition-colors"
          >
            {copiedAnswer ? (
              <Check className="w-4 h-4 text-emerald-600" />
            ) : (
              <Copy className="w-4 h-4" />
            )}
          </button>
          {turnNumber ? (
            <button
              type="button"
              onClick={() => void copyTurnRef()}
              title={`复制第 ${turnNumber} 轮的引用`}
              aria-label="复制轮次引用"
              className="p-1.5 rounded-lg hover:bg-surface-hover hover:text-secondary-ink cursor-pointer transition-colors"
            >
              {copiedRef ? <Check className="w-4 h-4 text-emerald-600" /> : <Quote className="w-4 h-4" />}
            </button>
          ) : null}
          {onBranch && (
            <button
              type="button"
              onClick={onBranch}
              title="从这条回答分叉出新任务继续追问（继承此前的对话上下文）"
              aria-label="追问分支"
              className="p-1.5 rounded-lg hover:bg-surface-hover hover:text-secondary-ink cursor-pointer transition-colors"
            >
              <GitFork className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => toggleFeedback('up')}
            title="有帮助"
            aria-label="点赞"
            className={clsx(
              'p-1.5 rounded-lg hover:bg-surface-hover cursor-pointer transition-colors',
              feedback === 'up' ? 'text-ink' : 'hover:text-secondary-ink'
            )}
          >
            <ThumbsUp className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => toggleFeedback('down')}
            title="需改进"
            aria-label="点踩"
            className={clsx(
              'p-1.5 rounded-lg hover:bg-surface-hover cursor-pointer transition-colors',
              feedback === 'down' ? 'text-ink' : 'hover:text-secondary-ink'
            )}
          >
            <ThumbsDown className="w-4 h-4" />
          </button>
          {turn.usage && turn.usage.totalTokens > 0 && (() => {
            const netTokens = Math.max(0, turn.usage.totalTokens - turn.usage.cacheReadTokens)
            const fmtTok = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
            const cachePct =
              turn.usage.inputTokens > 0
                ? Math.min(100, Math.round((turn.usage.cacheReadTokens / turn.usage.inputTokens) * 100))
                : 0
            return (
              <span
                className="ml-2 text-xs text-subtle-ink hover:text-muted-ink transition-colors"
                title={`本轮 ${turn.usage.modelCalls} 次模型调用 · 总输入 ${turn.usage.inputTokens.toLocaleString()}（缓存命中 ${turn.usage.cacheReadTokens.toLocaleString()}，省 ${cachePct}%）· 输出 ${turn.usage.outputTokens.toLocaleString()}`}
              >
                实耗 {fmtTok(netTokens)} tok{cachePct > 0 ? ` · 缓存 ${cachePct}%` : ''}
              </span>
            )
          })()}
        </div>
      )}

      {/* 下一步建议胶囊 */}
      {isLastTurn && turn.status === 'completed' && turn.suggestions && turn.suggestions.length > 0 && (
        <ul className="pt-1 flex flex-col items-start gap-1.5" aria-label="下一步建议">
          {turn.suggestions.map((item) => (
            <li key={item}>
              <button
                type="button"
                onClick={() => onPickSuggestion(item)}
                title="填入输入框"
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-line bg-surface hover:border-line-strong hover:bg-surface-hover text-xs text-secondary-ink transition-all cursor-pointer"
              >
                <span>{item}</span>
                <ArrowRight className="w-3.5 h-3.5 text-subtle-ink" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* 正文引用芯片点开的规范原文：优先用本轮工具结果里同 cite 的条文兜底，
          本地语料没有条文级结构时（fallback 为 null）阅读器仍会按 cite 现查 */}
      {bodyCite && (
        <RegulationReaderModal
          cite={bodyCite}
          fallback={findRegulationChunk(turn.toolCalls, bodyCite)}
          onClose={() => setBodyCite(null)}
          onOpenPdf={openPdfAtPage}
        />
      )}

      {/* 规范引用抽屉：命中条文 + 证据登记状态 */}
      {drawerOpen && (
        <RegulationEvidenceDrawer
          data={regTurn}
          onClose={() => setDrawerOpen(false)}
          onOpenClause={(chunk) => setBodyCite(chunk.cite)}
          onOpenBook={(standardNo, clauseId) => setBookTarget({ standardNo, clauseId })}
        />
      )}
      {bookTarget && (
        <RegulationBookView
          standardNo={bookTarget.standardNo}
          initialClauseId={bookTarget.clauseId}
          onClose={() => setBookTarget(null)}
          onOpenPdf={openPdfAtPage}
        />
      )}
    </div>
  )
}

/** 在本轮工具结果（regulation_chunks）里按 cite 找条文，供正文引用阅读器兜底 */
function findRegulationChunk(
  toolCalls: ToolCallRecord[],
  cite: string
): RegulationChunk | null {
  for (const tc of toolCalls) {
    const data = tc.toolData as RegulationToolData | undefined
    if (data && typeof data === 'object' && (data as { kind?: string }).kind === 'regulation_chunks') {
      const hit = data.retrievedChunks?.find((chunk) => chunk.cite === cite)
      if (hit) return hit
    }
  }
  return null
}
