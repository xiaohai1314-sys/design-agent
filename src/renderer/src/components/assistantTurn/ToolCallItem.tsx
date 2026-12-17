import React, { useState } from 'react'
import {
  BookCheck,
  CheckCircle2,
  ChevronRight,
  Globe,
  Layers,
  LoaderCircle,
  MessageSquareMore,
  Presentation,
  ShieldCheck,
  Sparkles,
  SplitSquareHorizontal,
  Wrench,
  XCircle
} from 'lucide-react'
import clsx from 'clsx'
import type { ToolCallRecord } from '@shared/ipc'
import type {
  AskImageEditToolData,
  AskUserToolData,
  AsyncSubagentToolData,
  GenerateImageToolData,
  InspirationToolData,
  PptWorkbenchToolData,
  RegulationChunk,
  RegulationToolData,
  WebSearchToolData
} from '@shared/protocol'
import type { GenerateVideoToolData } from '@shared/videoTypes'
import type { ImageReviewToolData } from '@shared/imageReviewTypes'
import type {
  EstimateDepthToolData,
  GenerateMeshDraftToolData,
  ImageCompareToolData,
  ModelingGateToolData,
  PerspectiveCalibrationToolData,
  DimensionCorrectionToolData
} from '@shared/modelingTypes'
import { RegulationReaderModal } from '../RegulationReaderModal'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'
import type { PreviewDeliverableFn } from './types'
import { ToolCallDetails } from './ToolCallDetails'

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
        <ToolCallDetails
          tc={tc}
          reviewData={reviewData}
          regData={regData}
          webSearchData={webSearchData}
          inspData={inspData}
          videoList={videoList}
          modelingData={modelingData}
          asyncJob={asyncJob}
          asyncStatus={asyncStatus}
          asyncStatusLabel={asyncStatusLabel}
          asyncError={asyncError}
          asyncActive={asyncActive}
          activeTaskId={activeTaskId}
          cancellingAsync={cancellingAsync}
          onCancelAsync={cancelAsync}
          onPreviewDeliverable={onPreviewDeliverable}
          onOpenRegulation={setReaderChunk}
        />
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

export { ToolCallItem }
