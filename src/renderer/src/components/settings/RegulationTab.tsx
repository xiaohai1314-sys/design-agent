import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Download, FolderOpen, Import, LoaderCircle, RefreshCw, Search } from 'lucide-react'
import clsx from 'clsx'
import type { ClipModelStatus, InspirationRebuildResult } from '@shared/protocol'
import type {
  ModelSettingsState,
  RegulationCorpusCheckResult,
  RegulationCorpusStatus,
  RegulationCorpusUpdateResult
} from '@shared/ipc'
import { DocumentIndexCard, RegulationInventoryCard } from './KnowledgeInventoryCards'
import { SemanticIndexCard } from './SemanticIndexCard'
import { formatCorpusDate } from './corpusFormat'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'

export interface RegulationTabProps {
  draft: ModelSettingsState
  setDraft: (draft: ModelSettingsState) => void
  clipStatus: ClipModelStatus | null
  clipDownloading: boolean
  clipDownloadPct: number
  clipError: string | null
  rebuilding: boolean
  rebuildProgress: string
  rebuildResult: InspirationRebuildResult | null
  onPickRegulationFolder: () => void
  onPickDocumentsFolder: () => void
  onPickInspirationFolder: () => void
  onPickClipModelDir: () => void
  onDownloadClipModel: () => void
  onCancelClipModelDownload?: () => void
  onRebuildIndex: () => void
}

const CORPUS_SOURCE_LABEL: Record<RegulationCorpusStatus['source'], string> = {
  managed: '在线语料',
  bundled: '内置语料',
  custom: '自定义目录'
}

/** 规范库语料版本与在线更新（只做手动检查，不自动下载） */
function RegulationCorpusCard({
  draft,
  setDraft
}: {
  draft: ModelSettingsState
  setDraft: (draft: ModelSettingsState) => void
}): React.JSX.Element {
  const [status, setStatus] = useState<RegulationCorpusStatus | null>(null)
  const [checking, setChecking] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [checkResult, setCheckResult] = useState<RegulationCorpusCheckResult | null>(null)
  const [updateResult, setUpdateResult] = useState<RegulationCorpusUpdateResult | null>(null)

  const manifestUrl = draft.regulation?.corpusManifestUrl ?? ''
  const busy = checking || updating
  const isCustom = status?.source === 'custom'

  useEffect(() => {
    let alive = true
    void window.designAgent.regulations
      .corpusStatus()
      .then((s) => {
        if (alive && s) setStatus(s)
      })
      .catch(() => {
        // 读取失败时保持空状态
      })
    return () => {
      alive = false
    }
  }, [])

  const refreshStatus = async (): Promise<void> => {
    try {
      const s = await window.designAgent.regulations.corpusStatus()
      if (s) setStatus(s)
    } catch {
      // 保留上次状态
    }
  }

  const handleCheck = async (): Promise<void> => {
    setChecking(true)
    setCheckResult(null)
    setUpdateResult(null)
    try {
      const r = await window.designAgent.regulations.corpusCheck(manifestUrl.trim() || undefined)
      setCheckResult(r)
      await refreshStatus()
    } catch (err) {
      setCheckResult({
        ok: false,
        manifestUrl: '',
        hasUpdate: false,
        error: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setChecking(false)
    }
  }

  const handleUpdate = async (): Promise<void> => {
    setUpdating(true)
    setUpdateResult(null)
    try {
      const r = await window.designAgent.regulations.corpusUpdate(manifestUrl.trim() || undefined)
      setUpdateResult(r)
      if (r.ok) {
        setCheckResult(null)
        await refreshStatus()
        await useWorkspaceStore.getState().refreshRegulationStats().catch(() => {})
      }
    } catch (err) {
      setUpdateResult({
        ok: false,
        updatedFiles: 0,
        removedFiles: 0,
        error: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setUpdating(false)
    }
  }

  return (
    <div className="p-3.5 rounded-xl border border-line space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-ink">规范库语料版本</span>
        <span className="text-subtle-ink">
          {status
            ? `${CORPUS_SOURCE_LABEL[status.source]} · ${status.corpusVersion ? `v${status.corpusVersion}` : '未托管'}`
            : '读取中…'}
        </span>
      </div>
      {status && (
        <div className="text-subtle-ink leading-relaxed">
          {status.chunkCount.toLocaleString('zh-CN')} 条条文 / {status.fileCount} 份文件
          {status.region?.province ? ` · ${status.region.province}` : ''}
          {status.region?.scope?.length ? ` · ${status.region.scope.join(' / ')}` : ''}
          {status.updatedAt ? ` · 文件更新于 ${formatCorpusDate(status.updatedAt)}` : ''}
        </div>
      )}
      {isCustom && (
        <div className="flex items-start gap-1.5 rounded-lg px-2.5 py-2 border border-amber-200 bg-amber-50 text-amber-800 leading-relaxed">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>当前使用自定义目录，语料更新不会覆盖它；清空上面的目录并保存后，才会使用在线语料。</span>
        </div>
      )}
      <div>
        <label className="block font-medium text-secondary-ink mb-1.5">
          语料更新地址（manifest.json，留空则不启用）
        </label>
        <input
          type="text"
          value={manifestUrl}
          onChange={(e) =>
            setDraft({
              ...draft,
              regulation: {
                ...(draft.regulation ?? { folderPath: '' }),
                corpusManifestUrl: e.target.value
              }
            })
          }
          placeholder="https://…/manifest.json"
          className="w-full px-3 py-2 rounded-lg border border-line font-mono focus:border-brand outline-none"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || isCustom || !manifestUrl.trim()}
          onClick={() => void handleCheck()}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-surface hover:bg-surface-hover text-secondary-ink disabled:opacity-50 cursor-pointer"
        >
          {checking ? (
            <LoaderCircle className="w-3.5 h-3.5 animate-spin text-emerald-600" />
          ) : (
            <RefreshCw className="w-3.5 h-3.5 text-emerald-600" />
          )}
          <span>{checking ? '检查中…' : '检查更新'}</span>
        </button>
        {checkResult?.ok && checkResult.hasUpdate && (
          <button
            type="button"
            disabled={busy || isCustom}
            onClick={() => void handleUpdate()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 disabled:opacity-50 cursor-pointer"
          >
            {updating ? (
              <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>{updating ? '更新中…' : '下载并更新'}</span>
          </button>
        )}
        {status?.lastCheckedAt && (
          <span className="text-subtle-ink">上次检查 {formatCorpusDate(status.lastCheckedAt)}</span>
        )}
      </div>
      {checkResult && !checkResult.ok && (
        <div className="rounded-lg px-3 py-2 border bg-rose-50 border-rose-200 text-rose-800">
          检查失败：{checkResult.error ?? '未知错误'}
        </div>
      )}
      {checkResult?.ok && !checkResult.hasUpdate && (
        <div className="flex items-center gap-1.5 rounded-lg px-3 py-2 border bg-emerald-50 border-emerald-200 text-emerald-800">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>已是最新版本{checkResult.remoteVersion ? ` v${checkResult.remoteVersion}` : ''}</span>
        </div>
      )}
      {checkResult?.ok && checkResult.hasUpdate && (
        <div className="rounded-lg px-3 py-2 border bg-amber-50 border-amber-200 text-amber-800 leading-relaxed">
          发现新版本{checkResult.remoteVersion ? ` v${checkResult.remoteVersion}` : ''}
          {checkResult.localVersion ? `（当前 v${checkResult.localVersion}）` : '（尚未安装在线语料）'}
          {checkResult.notes ? `：${checkResult.notes}` : ''}
        </div>
      )}
      {updateResult?.ok && (
        <div className="flex items-center gap-1.5 rounded-lg px-3 py-2 border bg-emerald-50 border-emerald-200 text-emerald-800">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>
            已更新到{updateResult.version ? ` v${updateResult.version}` : '新版本'}，写入 {updateResult.updatedFiles} 个文件
            {updateResult.removedFiles > 0 ? `，清理 ${updateResult.removedFiles} 个旧文件` : ''}
          </span>
        </div>
      )}
      {updateResult && !updateResult.ok && (
        <div className="rounded-lg px-3 py-2 border bg-rose-50 border-rose-200 text-rose-800">
          更新失败：{updateResult.error ?? '未知错误'}
        </div>
      )}
    </div>
  )
}

/** 设置 → 本地规范知识库 / 灵感素材库 / 向量模型 */
export function RegulationTab({
  draft,
  setDraft,
  clipStatus,
  clipDownloading,
  clipDownloadPct,
  clipError,
  rebuilding,
  rebuildProgress,
  rebuildResult,
  onPickRegulationFolder,
  onPickDocumentsFolder,
  onPickInspirationFolder,
  onPickClipModelDir,
  onDownloadClipModel,
  onCancelClipModelDownload,
  onRebuildIndex
}: RegulationTabProps): React.JSX.Element {
  const [errorsExpanded, setErrorsExpanded] = useState(false)
  return (
    <div className="flex-1 p-6 space-y-4 overflow-y-auto text-[13px]">
      <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-100 text-emerald-900 leading-relaxed">
        内置 <code className="font-mono">retrieve_regulation_chunks</code> 工具会检索您本机目录中的规范文档（支持{' '}
        <code className="font-mono">.pdf</code>、<code className="font-mono">.docx</code>、
        <code className="font-mono">.html</code>、<code className="font-mono">.md</code>、
        <code className="font-mono">.txt</code> 及结构化 <code className="font-mono">.json</code>
        ），完全离线私有。已默认附带一份无障碍设计规范示例库。
      </div>

      <div>
        <label className="block font-medium text-secondary-ink mb-1.5">本地建筑规范库目录</label>
        <div className="flex items-center gap-2">
          <input
            type="text"
            readOnly
            value={draft.regulation?.folderPath ?? ''}
            onChange={(e) =>
              setDraft({
                ...draft,
                regulation: { ...(draft.regulation ?? { folderPath: '' }), folderPath: e.target.value }
              })
            }
            title="路径由「浏览文件夹」选择，手输路径不会被保存"
            className="flex-1 px-3 py-2 rounded-lg border border-line font-mono focus:border-brand outline-none"
          />
          <button
            type="button"
            onClick={onPickRegulationFolder}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-surface hover:bg-surface-hover text-secondary-ink cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>浏览文件夹</span>
          </button>
          <button
            type="button"
            disabled={!draft.regulation?.folderPath?.trim()}
            onClick={() =>
              setDraft({
                ...draft,
                regulation: { ...(draft.regulation ?? { folderPath: '' }), folderPath: '' }
              })
            }
            title="清空后保存，将改用内置 / 在线语料目录"
            className="px-3 py-2 rounded-lg border border-line-strong bg-surface hover:bg-surface-hover text-secondary-ink disabled:opacity-50 cursor-pointer"
          >
            <span>清空</span>
          </button>
        </div>
      </div>

      <RegulationInventoryCard folder={draft.regulation?.folderPath ?? ''} />

      <SemanticIndexCard />

      <RegulationCorpusCard draft={draft} setDraft={setDraft} />

      <label className="flex items-start gap-2 p-3 rounded-xl border border-line bg-surface text-secondary-ink cursor-pointer">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={draft.regulation?.strictEvidence === true}
          onChange={(e) =>
            setDraft({
              ...draft,
              regulation: {
                ...(draft.regulation ?? { folderPath: '' }),
                strictEvidence: e.target.checked
              }
            })
          }
        />
        <span className="leading-relaxed">
          严格证据模式（通用入口）：正文出现 <code className="font-mono">&lt;source&gt;</code> 引用但未调用{' '}
          <code className="font-mono">submit_regulation_evidence</code> 时，会强制补一轮核实（可能多一次模型调用）。
          「查规范 → 综合」始终启用本门槛，「AI规范问答」不启用。
        </span>
      </label>

      <div className="p-3.5 rounded-xl bg-sky-50/70 border border-sky-100 text-sky-900 leading-relaxed">
        内置 <code className="font-mono">search_documents</code> 工具会检索该目录中的{' '}
        <code className="font-mono">.pdf</code>、<code className="font-mono">.docx</code>、
        <code className="font-mono">.xlsx</code>、<code className="font-mono">.pptx</code>、
        <code className="font-mono">.xls</code>、<code className="font-mono">.md</code>、
        <code className="font-mono">.txt</code> 全文，用来回答「我之前那份资料里怎么写的」。旧版二进制{' '}
        <code className="font-mono">.doc</code> 无法离线解析，请先另存为{' '}
        <code className="font-mono">.docx</code>。首次检索会抽取全文并缓存索引
        （<code className="font-mono">.design-agent-doc-index.json</code>），之后只重抽改动过的文件。
      </div>

      <div>
        <label className="block font-medium text-secondary-ink mb-1.5">本地文档知识库目录</label>
        <div className="flex items-center gap-2">
          <input
            type="text"
            readOnly
            value={draft.documents?.folderPath ?? ''}
            onChange={(e) => setDraft({ ...draft, documents: { folderPath: e.target.value } })}
            title="路径由「浏览文件夹」选择，手输路径不会被保存"
            className="flex-1 px-3 py-2 rounded-lg border border-line font-mono focus:border-brand outline-none"
          />
          <button
            type="button"
            onClick={onPickDocumentsFolder}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-surface hover:bg-surface-hover text-secondary-ink cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>浏览文件夹</span>
          </button>
          <button
            type="button"
            disabled={!draft.documents?.folderPath?.trim()}
            onClick={() => setDraft({ ...draft, documents: { folderPath: '' } })}
            title="清空后保存，文档检索工具将不可用"
            className="px-3 py-2 rounded-lg border border-line-strong bg-surface hover:bg-surface-hover text-secondary-ink disabled:opacity-50 cursor-pointer"
          >
            <span>清空</span>
          </button>
        </div>
      </div>

      <DocumentIndexCard folder={draft.documents?.folderPath ?? ''} />

      <div className="p-3.5 rounded-xl bg-violet-50/70 border border-violet-100 text-violet-900 leading-relaxed">
        内置 <code className="font-mono">search_inspiration</code> 工具（任务「搜索」）会检索该目录中的{' '}
        <code className="font-mono">inspiration-index.json</code> 统一索引：建筑参考图与生图配方、3D
        模型/贴图/HDRI 素材。默认只查本地；本地没有结果时先询问是否联网检索，同意后才联网。索引只引用文件路径，素材本体不搬动。
      </div>

      <div>
        <label className="block font-medium text-secondary-ink mb-1.5">本地灵感 / 素材库目录</label>
        <div className="flex items-center gap-2">
          <input
            type="text"
            readOnly
            value={draft.inspiration?.folderPath ?? ''}
            onChange={(e) =>
              setDraft({
                ...draft,
                inspiration: { ...draft.inspiration, folderPath: e.target.value }
              })
            }
            title="路径由「浏览文件夹」选择，手输路径不会被保存"
            className="flex-1 px-3 py-2 rounded-lg border border-line font-mono focus:border-brand outline-none"
          />
          <button
            type="button"
            onClick={onPickInspirationFolder}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-surface hover:bg-surface-hover text-secondary-ink cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>浏览文件夹</span>
          </button>
          <button
            type="button"
            disabled={!draft.inspiration?.folderPath?.trim()}
            onClick={() =>
              setDraft({
                ...draft,
                inspiration: { ...(draft.inspiration ?? { folderPath: '' }), folderPath: '' }
              })
            }
            title="清空后保存，灵感检索将不可用"
            className="px-3 py-2 rounded-lg border border-line-strong bg-surface hover:bg-surface-hover text-secondary-ink disabled:opacity-50 cursor-pointer"
          >
            <span>清空</span>
          </button>
        </div>
      </div>

      <div className="p-3.5 rounded-xl border border-line space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-ink">本地向量模型（语义检索 / 以图搜图）</span>
          <span className="text-subtle-ink">
            {clipDownloading
              ? `下载中 ${clipDownloadPct}%`
              : clipStatus?.state === 'ready'
                ? `✅ 已就绪（${(clipStatus.sizeBytes / 1048576).toFixed(0)} MB）`
                : clipStatus?.state === 'downloading'
                  ? '下载中…'
                  : '未下载'}
          </span>
        </div>
        <p className="text-subtle-ink leading-relaxed">
          Chinese-CLIP ViT-B/16（约 377 MB，MIT 许可）不随安装包分发：首次使用时从 HuggingFace
          下载到下方目录，之后完全离线。模型就绪后「重建索引」会把图文向量写入索引，
          <code className="font-mono">search_inspiration</code>{' '}
          即可换说法语义召回、按参考图找相近图；未下载时检索自动退化为纯关键词，不影响使用。
        </p>
        <div>
          <label className="block font-medium text-secondary-ink mb-1.5">向量模型目录</label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={draft.inspiration?.clipModelDir ?? ''}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  inspiration: { ...draft.inspiration, clipModelDir: e.target.value }
                })
              }
              title="路径由「浏览文件夹」选择，手输路径不会被保存"
              className="flex-1 px-3 py-2 rounded-lg border border-line font-mono focus:border-brand outline-none"
            />
            <button
              type="button"
              onClick={onPickClipModelDir}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-surface hover:bg-surface-hover text-secondary-ink cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>浏览文件夹</span>
            </button>
            <button
              type="button"
              disabled={!draft.inspiration?.clipModelDir?.trim()}
              onClick={() =>
                setDraft({
                  ...draft,
                  inspiration: { ...(draft.inspiration ?? { folderPath: '' }), clipModelDir: '' }
                })
              }
              title="清空后保存，向量模型将回退到默认目录"
              className="px-3 py-2 rounded-lg border border-line-strong bg-surface hover:bg-surface-hover text-secondary-ink disabled:opacity-50 cursor-pointer"
            >
              <span>清空</span>
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
            <label className="block">
              <span className="block text-xs text-subtle-ink mb-1">下载源（国内推荐 hf-mirror 镜像）</span>
              <select
                value={draft.inspiration?.clipMirror ?? 'huggingface'}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    inspiration: {
                      ...(draft.inspiration ?? { folderPath: '' }),
                      clipMirror: e.target.value as 'huggingface' | 'hf-mirror' | 'custom'
                    }
                  })
                }
                className="w-full px-2.5 py-1.5 rounded-lg border border-line bg-surface outline-none focus:border-brand text-xs"
              >
                <option value="huggingface">HuggingFace 官方（huggingface.co）</option>
                <option value="hf-mirror">国内镜像（hf-mirror.com）</option>
                <option value="custom">自定义镜像地址</option>
              </select>
            </label>
            {draft.inspiration?.clipMirror === 'custom' && (
              <label className="block">
                <span className="block text-xs text-subtle-ink mb-1">自定义基础 URL</span>
                <input
                  type="text"
                  value={draft.inspiration?.clipMirrorUrl ?? ''}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      inspiration: {
                        ...(draft.inspiration ?? { folderPath: '' }),
                        clipMirrorUrl: e.target.value
                      }
                    })
                  }
                  placeholder="https://hf-mirror.com"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-line font-mono text-xs outline-none focus:border-brand"
                />
              </label>
            )}
          </div>
        </div>
        {clipDownloading && (
          <div className="h-1.5 rounded-full bg-surface-hover overflow-hidden">
            <div
              className="h-full bg-violet-500 transition-all"
              style={{ width: `${clipDownloadPct}%` }}
            />
          </div>
        )}
        {clipError && (
          <div className="rounded-lg px-3 py-2 border bg-rose-50 border-rose-200 text-rose-800">
            ❌ 模型下载失败：{clipError}
          </div>
        )}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            disabled={clipDownloading || clipStatus?.state === 'ready'}
            onClick={onDownloadClipModel}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-surface hover:bg-surface-hover text-secondary-ink disabled:opacity-50 cursor-pointer"
          >
            {clipDownloading ? (
              <LoaderCircle className="w-3.5 h-3.5 animate-spin text-violet-600" />
            ) : (
              <Import className="w-3.5 h-3.5 text-violet-600" />
            )}
            <span>{clipDownloading ? '下载中…' : '下载向量模型'}</span>
          </button>
          {clipDownloading && onCancelClipModelDownload && (
            <button
              type="button"
              onClick={onCancelClipModelDownload}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 cursor-pointer"
            >
              取消下载
            </button>
          )}
          <button
            type="button"
            disabled={rebuilding || !draft.inspiration?.folderPath?.trim()}
            onClick={onRebuildIndex}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-surface hover:bg-surface-hover text-secondary-ink disabled:opacity-50 cursor-pointer"
          >
            {rebuilding ? (
              <LoaderCircle className="w-3.5 h-3.5 animate-spin text-violet-600" />
            ) : (
              <Search className="w-3.5 h-3.5 text-violet-600" />
            )}
            <span>{rebuilding ? '重建中…' : '重建灵感库索引'}</span>
          </button>
          {rebuilding && rebuildProgress && (
            <span className="text-subtle-ink">{rebuildProgress}</span>
          )}
        </div>
        <div className="text-xs text-subtle-ink">
          此按钮只重建灵感/素材库索引；规范库与文档知识库的检索索引在首次检索时自动构建并增量更新，无需手动重建。
        </div>
        {rebuildResult && (
          <div
            className={clsx(
              'rounded-lg px-3 py-2 border space-y-1.5',
              rebuildResult.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            )}
          >
            <div>
              {rebuildResult.ok
                ? `✅ 索引已重建：共 ${rebuildResult.recordCount} 条（配方 ${rebuildResult.recipeCount} / 素材 ${rebuildResult.assetCount}），文本向量 ${rebuildResult.textVectorCount}、图像向量 ${rebuildResult.imageVectorCount}，耗时 ${(rebuildResult.elapsedMs / 1000).toFixed(1)}s${rebuildResult.vectorsComputed ? '' : `；未算向量：${rebuildResult.error ?? '模型未就绪'}`}${rebuildResult.errorCount > 0 ? `；另有 ${rebuildResult.errorCount} 条文件错误` : ''}`
                : `❌ 重建失败：${rebuildResult.error ?? '未知错误'}`}
            </div>
            {rebuildResult.errors.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setErrorsExpanded((v) => !v)}
                  className="text-xs underline cursor-pointer"
                >
                  {errorsExpanded
                    ? '收起错误详情'
                    : `展开前 ${Math.min(rebuildResult.errors.length, 20)} 条错误详情 / 共 ${rebuildResult.errorCount} 条`}
                </button>
                {errorsExpanded && (
                  <ul className="mt-1 space-y-0.5 text-xs font-mono max-h-36 overflow-y-auto">
                    {rebuildResult.errors.slice(0, 20).map((e, i) => (
                      <li key={i} className="truncate" title={`${e.path}: ${e.error}`}>
                        {e.path} — {e.error}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
