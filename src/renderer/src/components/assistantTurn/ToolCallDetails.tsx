import React from 'react'
import clsx from 'clsx'
import { BookOpen, ExternalLink, ImageIcon } from 'lucide-react'
import type { ToolCallRecord } from '@shared/ipc'
import type {
  AsyncSubagentToolData,
  InspirationToolData,
  RegulationChunk,
  RegulationToolData,
  WebSearchToolData
} from '@shared/protocol'
import type { ImageReviewToolData } from '@shared/imageReviewTypes'
import { previewUrlFor } from '@shared/previewOrigin'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'
import { InspirationThumb } from '../InspirationGallery'
import { ReviewFeedback } from '../ReviewFeedback'
import type { ModelingToolData, PreviewDeliverableFn } from './types'

interface ToolCallDetailsProps {
  tc: ToolCallRecord
  reviewData: ImageReviewToolData | null
  regData: RegulationToolData | null
  webSearchData: WebSearchToolData | null
  inspData: InspirationToolData | null
  videoList: Array<{ videoPath: string; channelName?: string; model?: string }>
  modelingData: ModelingToolData | null
  asyncJob: AsyncSubagentToolData | null
  asyncStatus: AsyncSubagentToolData['status'] | null
  asyncStatusLabel: string
  asyncError: string | undefined
  asyncActive: boolean
  activeTaskId: string | null
  cancellingAsync: boolean
  onCancelAsync: () => Promise<void>
  onPreviewDeliverable?: PreviewDeliverableFn
  onOpenRegulation: (chunk: RegulationChunk) => void
}

export const ToolCallDetails: React.FC<ToolCallDetailsProps> = ({
  tc,
  reviewData,
  regData,
  webSearchData,
  inspData,
  videoList,
  modelingData,
  asyncJob,
  asyncStatus,
  asyncStatusLabel,
  asyncError,
  asyncActive,
  activeTaskId,
  cancellingAsync,
  onCancelAsync,
  onPreviewDeliverable,
  onOpenRegulation
}) => (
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
                    onClick={() => onOpenRegulation(ch)}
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
                      onClick={() => void onCancelAsync()}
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
)
