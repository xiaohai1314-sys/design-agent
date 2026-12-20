import React, { useEffect, useRef, useState } from 'react'
import { ClipboardCheck, X } from 'lucide-react'
import clsx from 'clsx'
import type {
  FileSnapshotEntry,
  SkillInfo,
  SkillSyncStateInfo,
  WorkspaceEntry
} from '@shared/ipc'
import type {
  AgentAttachment,
  Deliverable,
  ModelAnnotationRef,
  PptProposal,
  PptWorkbenchSelection
} from '@shared/protocol'
import { isReviewResultPath } from '@shared/reviewStatus'
import { isClashReportPath } from '@shared/clashReport'
import { looksLikePanorama } from '../panorama'
import { buildPerspectiveCalibrationPrompt } from './modeling/calibrationPrompt'
import { DeliverablesTab } from './rightWorkbench/DeliverablesTab'
import { ReviewTab } from './rightWorkbench/ReviewTab'
import { FilesTab } from './rightWorkbench/FilesTab'
import { PreviewTab } from './rightWorkbench/PreviewTab'
import { SkillsTab } from './rightWorkbench/SkillsTab'
import { MemoryTab } from './rightWorkbench/MemoryTab'
import type { WorkbenchPreviewState, WorkbenchPreviewTarget } from './rightWorkbench/types'

// 重型预览器按需加载：只有真正打开对应文件时才拉取 three/pdfjs/office 等 chunk
const PanoramaViewer = React.lazy(() => import('./PanoramaViewer').then((m) => ({ default: m.PanoramaViewer })))
const loadPanoramaDataUrl = (path: string): Promise<string> =>
  import('./PanoramaViewer').then((m) => m.loadPanoramaDataUrl(path))

/** 读 data URL 的像素尺寸（仅用于「是不是 2:1 全景」判定） */
const loadImageSize = (dataUrl: string): Promise<{ w: number; h: number }> =>
  new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight })
    img.onerror = () => reject(new Error('图片解码失败，无法判断是否为全景'))
    img.src = dataUrl
  })

// 参考图 4 线定标器：只在用户点「透视定标」时加载
const ReferenceImageCalibrator = React.lazy(() =>
  import('./modeling/ReferenceImageCalibrator').then((m) => ({ default: m.ReferenceImageCalibrator }))
)

const CAD_EXTS = new Set(['dwg', 'dxf'])
const MODEL_3D_EXTS = new Set([
  'skp',
  '3dm',
  'glb',
  'gltf',
  'fbx',
  'obj',
  'dae',
  '3ds',
  'stl',
  'ply',
  'blend',
  'max'
])

function extOf(p: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(p.trim())
  return m ? m[1].toLowerCase() : ''
}

/** 工作台宽度拖拽：存 localStorage；null 表示沿用各标签页的默认宽度 */
const WORKBENCH_WIDTH_KEY = 'design-agent:workbench-width'
const WORKBENCH_MIN_WIDTH = 320
/** 拖宽时给左侧聊天区留的保底宽度 */
const WORKBENCH_CHAT_MIN_WIDTH = 420

function readStoredWorkbenchWidth(): number | null {
  try {
    const raw = window.localStorage.getItem(WORKBENCH_WIDTH_KEY)
    if (!raw) return null
    const n = Number(raw)
    return Number.isFinite(n) && n >= WORKBENCH_MIN_WIDTH ? n : null
  } catch {
    return null
  }
}

interface RightWorkbenchProps {
  rootDir?: string
  projectId?: string | null
  /** 当前任务：审图工作台从任务对话里取 AI 效果图审查结果 */
  activeTaskId?: string | null
  skills: SkillInfo[]
  activeTab: 'files' | 'deliverables' | 'preview' | 'skills' | 'memory' | 'review'
  previewTarget: WorkbenchPreviewTarget | null
  pptSelection: PptWorkbenchSelection | null
  pendingPptProposals: Record<string, PptProposal>
  onTabChange: (tab: 'files' | 'deliverables' | 'preview' | 'skills' | 'memory' | 'review') => void
  /** 本任务已交付的成品（按轮次汇总） */
  deliverables: Array<Deliverable & { turnNumber?: number }>
  /** 重新扫描本地技能目录（模型自建 / 远端热更新后刷新列表） */
  onRefreshSkills: () => Promise<void>
  onSelectPreview: (path: string, title: string) => void
  onAttachAnnotations: (ref: ModelAnnotationRef) => void
  onAttachFileToChat?: (att: AgentAttachment) => void
  /** 把一段文本送进左侧对话输入框（透视定标等结构化交接用） */
  onSendTextToChat?: (text: string) => void
  onChangePptSelection: (sel: PptWorkbenchSelection | null) => void
  onResolvePptProposal: (
    pptPath: string,
    accept: boolean
  ) => Promise<{ ok?: boolean; canUndo?: boolean; revision?: number; error?: string } | void>
  onClose: () => void
}

export const RightWorkbench: React.FC<RightWorkbenchProps> = ({
  rootDir,
  projectId,
  activeTaskId,
  skills,
  activeTab,
  deliverables,
  previewTarget,
  pptSelection,
  pendingPptProposals,
  onTabChange,
  onRefreshSkills,
  onSelectPreview,
  onAttachAnnotations,
  onAttachFileToChat,
  onSendTextToChat,
  onChangePptSelection,
  onResolvePptProposal,
  onClose
}) => {
  const [currentDir, setCurrentDir] = useState<string>(rootDir ?? '')
  const [entries, setEntries] = useState<WorkspaceEntry[]>([])
  const [memoryState, setMemoryState] = useState<{ memory: string; decisions: string }>({
    memory: '',
    decisions: ''
  })
  const [editingTextMode, setEditingTextMode] = useState(false)
  const [editedTextDraft, setEditedTextDraft] = useState('')
  const [textSavedFlag, setTextSavedFlag] = useState(false)
  const [textSaveError, setTextSaveError] = useState<string | null>(null)
  const [reloadTextTick, setReloadTextTick] = useState(0)
  const [diffMode, setDiffMode] = useState(false)
  const [snapshots, setSnapshots] = useState<FileSnapshotEntry[]>([])
  const [previewState, setPreviewState] = useState<WorkbenchPreviewState>({ loading: false })
  const [skillSync, setSkillSync] = useState<SkillSyncStateInfo | null>(null)
  const [skillSyncing, setSkillSyncing] = useState(false)
  // 参考图 4 线透视定标（挂载点：图片预览栏）
  const [calibratorOpen, setCalibratorOpen] = useState(false)
  const [panoramaOpen, setPanoramaOpen] = useState(false)
  /** 规范引用跳页：{path,page} 与当前预览文件匹配时才传给 PDF 面板 */
  const [pdfJump, setPdfJump] = useState<{ path: string; page: number } | null>(null)
  const [panoramaDataUrl, setPanoramaDataUrl] = useState<string | null>(null)
  const [panoramaError, setPanoramaError] = useState<string | null>(null)

  // 工作台宽度：用户拖过分隔条后用固定像素宽度，否则沿用标签页默认宽度
  const asideRef = useRef<HTMLElement | null>(null)
  const [customWidth, setCustomWidth] = useState<number | null>(readStoredWorkbenchWidth)
  const [resizing, setResizing] = useState(false)
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null)
  /** 拖拽中最新算出的宽度：pointerup 时立即持久化，不等 React 提交后的 effect */
  const latestWidthRef = useRef<number | null>(customWidth)
  const widthRef = useRef<number | null>(customWidth)
  useEffect(() => {
    widthRef.current = customWidth
  }, [customWidth])

  const clampWorkbenchWidth = (w: number): number => {
    const max = Math.max(WORKBENCH_MIN_WIDTH, window.innerWidth - WORKBENCH_CHAT_MIN_WIDTH)
    return Math.round(Math.min(Math.max(w, WORKBENCH_MIN_WIDTH), max))
  }
  const persistWorkbenchWidth = (w: number | null): void => {
    try {
      if (w == null) window.localStorage.removeItem(WORKBENCH_WIDTH_KEY)
      else window.localStorage.setItem(WORKBENCH_WIDTH_KEY, String(w))
    } catch {
      // 本地存储不可用时只是不记忆宽度，不影响拖拽
    }
  }
  const beginWorkbenchResize = (e: React.PointerEvent<HTMLDivElement>): void => {
    const el = asideRef.current
    if (!el) return
    e.preventDefault()
    dragRef.current = { startX: e.clientX, startWidth: el.getBoundingClientRect().width }
    setResizing(true)
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const moveWorkbenchResize = (e: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag) return
    const next = clampWorkbenchWidth(drag.startWidth + (drag.startX - e.clientX))
    latestWidthRef.current = next
    setCustomWidth(next)
  }
  const endWorkbenchResize = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!dragRef.current) return
    dragRef.current = null
    setResizing(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    persistWorkbenchWidth(latestWidthRef.current)
  }
  const resetWorkbenchWidth = (): void => {
    latestWidthRef.current = null
    setCustomWidth(null)
    persistWorkbenchWidth(null)
  }
  const nudgeWorkbenchWidth = (delta: number): void => {
    const base =
      widthRef.current ?? asideRef.current?.getBoundingClientRect().width ?? WORKBENCH_MIN_WIDTH
    const next = clampWorkbenchWidth(base + delta)
    latestWidthRef.current = next
    setCustomWidth(next)
    persistWorkbenchWidth(next)
  }

  // 首次挂载时校正上次存下的宽度（窗口可能已经变小）
  useEffect(() => {
    const stored = widthRef.current
    if (stored == null) return
    const clamped = clampWorkbenchWidth(stored)
    if (clamped !== stored) {
      setCustomWidth(clamped)
      persistWorkbenchWidth(clamped)
    }
    // 只跑一次；clampWorkbenchWidth 依赖当前窗口尺寸
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 窗口缩放时把工作台宽度重新夹回可用范围，保证聊天区仍有保底宽度
  useEffect(() => {
    if (customWidth == null) return
    const onResize = (): void => {
      setCustomWidth((w) => (w == null ? w : clampWorkbenchWidth(w)))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [customWidth])

  // 拖拽期间锁住光标与文本选择，松开即恢复
  useEffect(() => {
    if (!resizing) return
    const prevCursor = document.body.style.cursor
    const prevUserSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    return () => {
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevUserSelect
    }
  }, [resizing])

  useEffect(() => {
    setCalibratorOpen(false)
    setPanoramaOpen(false)
    setPanoramaDataUrl(null)
    setPanoramaError(null)
    // 换文件时退出编辑态并清掉上一次的保存错误，避免把旧文件的错误提示带过来
    setEditingTextMode(false)
    setTextSaveError(null)
  }, [previewTarget?.path])

  useEffect(() => {
    if (activeTab !== 'skills') return
    // 每次切到技能页都重新扫描一次目录：模型用 save_skill 自建的技能无需重启即可出现
    void onRefreshSkills()
    let cancelled = false
    void window.designAgent.skills
      .syncState()
      .then((state) => {
        if (!cancelled) setSkillSync(state)
      })
      .catch(() => {
        // 状态读取失败不影响技能列表
      })
    return () => {
      cancelled = true
    }
  }, [activeTab, onRefreshSkills])

  const runSkillSync = async (): Promise<void> => {
    setSkillSyncing(true)
    try {
      setSkillSync(await window.designAgent.skills.syncNow())
      await onRefreshSkills()
    } finally {
      setSkillSyncing(false)
    }
  }

  useEffect(() => {
    if (rootDir) setCurrentDir(rootDir)
  }, [rootDir])

  const refreshFiles = async (dir: string): Promise<void> => {
    if (!dir || !rootDir) {
      setEntries([])
      return
    }
    const list = await window.designAgent.files.listWorkspace(dir, rootDir)
    setEntries(list)
  }

  useEffect(() => {
    if (activeTab === 'files' && currentDir) {
      void refreshFiles(currentDir)
    }
  }, [activeTab, currentDir, rootDir])

  useEffect(() => {
    if (activeTab === 'memory' && projectId) {
      void window.designAgent.projects.readMemory(projectId).then(setMemoryState)
    }
  }, [activeTab, projectId])

  const targetExt = previewTarget ? extOf(previewTarget.path) : ''
  const normalizedPreviewPath = previewTarget?.path.replace(/\\/g, '/') ?? ''
  // 技能目录（随包 resources/skills 与用户叠加层）是只读的：SKILL.md 只能查看，不能在线保存
  const isReadOnlySkillFile =
    Boolean(previewTarget) &&
    skills.some((s) => {
      const skillPath = s.path.replace(/\\/g, '/')
      const skillDir = skillPath.replace(/\/SKILL\.md$/i, '')
      return normalizedPreviewPath === skillPath || normalizedPreviewPath.startsWith(`${skillDir}/`)
    })
  const brokenSkillCount = skills.filter((s) => s.contractBroken).length
  const isCadTarget = CAD_EXTS.has(targetExt)
  const isModelTarget = MODEL_3D_EXTS.has(targetExt)
  const isPdfTarget = targetExt === 'pdf'
  const isSheetTarget = targetExt === 'xlsx' || targetExt === 'xls' || targetExt === 'xlsm'
  const isDocxTarget = targetExt === 'docx'
  const isPptxTarget = targetExt === 'pptx' || targetExt === 'potx'
  /** 规范初查 / 综合审查结果（*.codecheck.json / *.audit.json）用专门的审图面板打开 */
  const isCodecheckTarget = isReviewResultPath(normalizedPreviewPath)
  const isClashCheckTarget = isClashReportPath(normalizedPreviewPath)
  const isHtmlTarget = targetExt === 'html' || targetExt === 'htm'
  const isVideoTarget = ['mp4', 'webm', 'mov', 'm4v'].includes(targetExt)
  // 浏览器内核不支持容器格式：给明确说明，而不是退化成「专业二进制格式」占位
  const isUnplayableVideoTarget = ['mkv', 'avi'].includes(targetExt)
  const isPanoramaTarget = previewState.kind === 'image' && looksLikePanorama({
    naturalWidth: previewState.naturalWidth,
    naturalHeight: previewState.naturalHeight
  })
  /**
   * 打开全景。explicitPath 供对话流交付卡直达使用（此时右侧面板可能还没打开该图）；
   * 显式路径下先按比例校验，避免把普通图片当全景撑成球面。
   */
  const openPanorama = async (explicitPath?: string): Promise<void> => {
    const targetPath = explicitPath ?? previewTarget?.path
    if (!targetPath) return
    setPanoramaError(null)
    try {
      const dataUrl =
        !explicitPath && previewState.kind === 'image' && previewState.content
          ? previewState.content
          : await loadPanoramaDataUrl(targetPath)
      if (explicitPath) {
        const size = await loadImageSize(dataUrl)
        if (!looksLikePanorama({ naturalWidth: size.w, naturalHeight: size.h })) {
          setPanoramaError('该图不是 2:1 等距全景，未打开全景视图')
          return
        }
      }
      if (!explicitPath && (!previewTarget || previewTarget.path !== targetPath)) return
      setPanoramaDataUrl(dataUrl)
      setPanoramaOpen(true)
    } catch (err) {
      setPanoramaError(err instanceof Error ? err.message : String(err))
    }
  }

  useEffect(() => {
    const onGotoPdfPage = (event: Event): void => {
      const detail = (event as CustomEvent<{ path?: string; page?: number }>).detail
      if (!detail?.path || typeof detail.page !== 'number' || detail.page < 1) return
      setPdfJump({ path: detail.path, page: detail.page })
    }
    window.addEventListener('design-agent:pdf-goto-page', onGotoPdfPage)
    return () => window.removeEventListener('design-agent:pdf-goto-page', onGotoPdfPage)
  }, [])

  useEffect(() => {
    const onOpenPanorama = (event: Event): void => {
      const path = (event as CustomEvent<{ path?: string }>).detail?.path
      if (path) void openPanorama(path)
    }
    window.addEventListener('design-agent:open-panorama', onOpenPanorama)
    return () => window.removeEventListener('design-agent:open-panorama', onOpenPanorama)
    // openPanorama 依赖 previewTarget/previewState，事件回调里再取最新值即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewTarget?.path, previewState.kind, previewState.content])

  useEffect(() => {
    if (!previewTarget) {
      setSnapshots([])
      setDiffMode(false)
      return
    }
    setDiffMode(Boolean(previewTarget.compareMode))
    let cancelled = false
    window.designAgent.files
      .listSnapshots(previewTarget.path, rootDir)
      .then((list) => {
        if (!cancelled) setSnapshots(list)
      })
      .catch(() => {
        if (!cancelled) setSnapshots([])
      })
    return () => {
      cancelled = true
    }
  }, [previewTarget, rootDir, reloadTextTick])

  useEffect(() => {
    if (
      !previewTarget ||
      isCadTarget ||
      isModelTarget ||
      isPdfTarget ||
      isSheetTarget ||
      isDocxTarget ||
      isPptxTarget
    ) {
      // 这些预览走各自的面板，清空文本预览状态，避免沿用上一个文件的大小/类型
      setEditingTextMode(false)
      setPreviewState({ loading: false })
      return
    }
    if (isHtmlTarget) {
      // HTML 走 agent-preview:// URL 直载（previewProtocol），不整读内容、不做源码编辑
      setEditingTextMode(false)
      setPreviewState({ loading: false, kind: 'html' })
      return
    }
    if (isVideoTarget) {
      // 视频走 <video> + agent-preview:// Range 流式，不整读内容
      setEditingTextMode(false)
      setPreviewState({ loading: false })
      return
    }
    let cancelled = false
    setEditingTextMode(false)
    setPreviewState({ loading: true })
    window.designAgent.files
      .readPreview(previewTarget.path)
      .then((res) => {
        if (!cancelled) {
          setPreviewState({
            loading: false,
            kind: res.kind,
            content: res.content,
            size: res.size,
            naturalWidth: undefined,
            naturalHeight: undefined
          })
          if (res.kind === 'text' && res.content !== undefined) {
            setEditedTextDraft(res.content)
          }
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setPreviewState({
            loading: false,
            error: err instanceof Error ? err.message : String(err)
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    previewTarget,
    reloadTextTick,
    isCadTarget,
    isModelTarget,
    isPdfTarget,
    isSheetTarget,
    isDocxTarget,
    isPptxTarget,
    isHtmlTarget,
    isVideoTarget
  ])

  const goParentDir = (): void => {
    if (!currentDir || !rootDir) return
    const normCur = currentDir.replace(/[\\/]+$/, '')
    const normRoot = rootDir.replace(/[\\/]+$/, '')
    if (normCur.toLowerCase() === normRoot.toLowerCase()) return
    const lastSep = Math.max(normCur.lastIndexOf('/'), normCur.lastIndexOf('\\'))
    if (lastSep > 2) {
      setCurrentDir(normCur.slice(0, lastSep))
    }
  }

  return (
    <aside
      ref={asideRef}
      style={customWidth != null ? { width: customWidth } : undefined}
      className={clsx(
        'relative shrink-0 border-l border-line bg-surface flex flex-col h-full',
        customWidth == null &&
          (activeTab === 'review' ? 'w-[560px] xl:w-[720px]' : 'w-[420px] xl:w-[540px]')
      )}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整工作台宽度"
        aria-valuemin={WORKBENCH_MIN_WIDTH}
        aria-valuemax={Math.max(WORKBENCH_MIN_WIDTH, window.innerWidth - WORKBENCH_CHAT_MIN_WIDTH)}
        aria-valuenow={customWidth ?? undefined}
        tabIndex={0}
        title="拖动调整宽度，双击恢复默认"
        onPointerDown={beginWorkbenchResize}
        onPointerMove={moveWorkbenchResize}
        onPointerUp={endWorkbenchResize}
        onPointerCancel={endWorkbenchResize}
        onDoubleClick={resetWorkbenchWidth}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') {
            e.preventDefault()
            nudgeWorkbenchWidth(24)
          } else if (e.key === 'ArrowRight') {
            e.preventDefault()
            nudgeWorkbenchWidth(-24)
          } else if (e.key === 'Home') {
            e.preventDefault()
            resetWorkbenchWidth()
          }
        }}
        className="group absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize touch-none focus:outline-none"
      >
        <div
          className={clsx(
            'mx-auto h-full w-[2px] transition-colors',
            resizing ? 'bg-brand' : 'bg-transparent group-hover:bg-brand/60 group-focus-visible:bg-brand/60'
          )}
        />
      </div>
      <div className="h-12 px-3 border-b border-line flex items-center justify-between gap-2 shrink-0 bg-surface-muted/40">
        <div className="flex items-center gap-1 overflow-x-auto">
          <button
            type="button"
            onClick={() => onTabChange('files')}
            className={clsx(
              'px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
              activeTab === 'files'
                ? 'bg-brand text-white shadow-2xs'
                : 'text-secondary-ink hover:bg-surface-hover hover:text-ink'
            )}
          >
            工作区文件
          </button>
          <button
            type="button"
            onClick={() => onTabChange('deliverables')}
            className={clsx(
              'px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
              activeTab === 'deliverables'
                ? 'bg-brand text-white shadow-2xs'
                : 'text-secondary-ink hover:bg-surface-hover hover:text-ink'
            )}
          >
            交付物 ({deliverables.length})
          </button>
          <button
            type="button"
            onClick={() => onTabChange('preview')}
            className={clsx(
              'px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
              activeTab === 'preview'
                ? 'bg-brand text-white shadow-2xs'
                : 'text-secondary-ink hover:bg-surface-hover hover:text-ink'
            )}
          >
            专业预览
          </button>
          <button
            type="button"
            onClick={() => onTabChange('review')}
            className={clsx(
              'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
              activeTab === 'review'
                ? 'bg-brand text-white shadow-2xs'
                : 'text-secondary-ink hover:bg-surface-hover hover:text-ink'
            )}
          >
            <ClipboardCheck className="w-3.5 h-3.5" />
            审图工作台
          </button>
          <button
            type="button"
            onClick={() => onTabChange('skills')}
            className={clsx(
              'px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
              activeTab === 'skills'
                ? 'bg-brand text-white shadow-2xs'
                : 'text-secondary-ink hover:bg-surface-hover hover:text-ink'
            )}
          >
            本地技能 ({skills.length})
          </button>
          {projectId && (
            <button
              type="button"
              onClick={() => onTabChange('memory')}
              className={clsx(
                'px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
                activeTab === 'memory'
                  ? 'bg-brand text-white shadow-2xs'
                  : 'text-secondary-ink hover:bg-surface-hover hover:text-ink'
              )}
            >
              项目记忆
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          title="收起右侧工作台"
          className="p-1.5 rounded-lg text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer shrink-0 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
        {activeTab === 'deliverables' && (
          <DeliverablesTab deliverables={deliverables} onSelectPreview={onSelectPreview} />
        )}

        {activeTab === 'review' && (
          <ReviewTab
            rootDir={rootDir}
            activeTaskId={activeTaskId}
            onSelectPreview={onSelectPreview}
          />
        )}

        {activeTab === 'files' && (
          <FilesTab
            currentDir={currentDir}
            setCurrentDir={setCurrentDir}
            entries={entries}
            goParentDir={goParentDir}
            refreshFiles={refreshFiles}
            onSelectPreview={onSelectPreview}
          />
        )}

        {activeTab === 'preview' && (
          <PreviewTab
            previewTarget={previewTarget}
            previewState={previewState}
            setPreviewState={setPreviewState}
            rootDir={rootDir}
            currentDir={currentDir}
            refreshFiles={refreshFiles}
            snapshots={snapshots}
            diffMode={diffMode}
            setDiffMode={setDiffMode}
            reloadTextTick={reloadTextTick}
            setReloadTextTick={setReloadTextTick}
            onAttachAnnotations={onAttachAnnotations}
            onAttachFileToChat={onAttachFileToChat}
            onSendTextToChat={onSendTextToChat}
            isReadOnlySkillFile={isReadOnlySkillFile}
            isCadTarget={isCadTarget}
            isModelTarget={isModelTarget}
            isPdfTarget={isPdfTarget}
            isSheetTarget={isSheetTarget}
            isDocxTarget={isDocxTarget}
            isPptxTarget={isPptxTarget}
            isCodecheckTarget={isCodecheckTarget}
            isClashCheckTarget={isClashCheckTarget}
            onSelectPreview={onSelectPreview}
            isHtmlTarget={isHtmlTarget}
            isVideoTarget={isVideoTarget}
            isUnplayableVideoTarget={isUnplayableVideoTarget}
            isPanoramaTarget={isPanoramaTarget}
            panoramaError={panoramaError}
            openPanorama={openPanorama}
            targetExt={targetExt}
            pdfJump={pdfJump}
            pptSelection={pptSelection}
            pendingPptProposals={pendingPptProposals}
            onChangePptSelection={onChangePptSelection}
            onResolvePptProposal={onResolvePptProposal}
            editingTextMode={editingTextMode}
            setEditingTextMode={setEditingTextMode}
            editedTextDraft={editedTextDraft}
            setEditedTextDraft={setEditedTextDraft}
            textSavedFlag={textSavedFlag}
            setTextSavedFlag={setTextSavedFlag}
            textSaveError={textSaveError}
            setTextSaveError={setTextSaveError}
            setCalibratorOpen={setCalibratorOpen}
          />
        )}

        {activeTab === 'skills' && (
          <SkillsTab
            skills={skills}
            brokenSkillCount={brokenSkillCount}
            skillSync={skillSync}
            skillSyncing={skillSyncing}
            onRefreshSkills={onRefreshSkills}
            runSkillSync={runSkillSync}
            onSelectPreview={onSelectPreview}
          />
        )}

        {activeTab === 'memory' && (
          <MemoryTab
            projectId={projectId}
            memoryState={memoryState}
            setMemoryState={setMemoryState}
          />
        )}
      </div>

      {panoramaOpen && panoramaDataUrl && previewTarget && (
        <React.Suspense fallback={null}>
          <PanoramaViewer
            dataUrl={panoramaDataUrl}
            title={previewTarget.title}
            onClose={() => setPanoramaOpen(false)}
          />
        </React.Suspense>
      )}

      {calibratorOpen && previewTarget && previewState.kind === 'image' && previewState.content && (
        <React.Suspense fallback={null}>
          <ReferenceImageCalibrator
            key={previewTarget.path}
            imageUrl={previewState.content}
            onCancel={() => setCalibratorOpen(false)}
            onConfirm={(lines, knownMm, imageSize) => {
              setCalibratorOpen(false)
              // 参考图可能是桌面/下载目录的工作区外文件：挂进对话附件后，
              // calibrate_perspective 的 allowedReadPaths 才放行读取，不会报越界
              onAttachFileToChat?.({
                path: previewTarget.path,
                name: previewTarget.title,
                kind: 'image'
              })
              onSendTextToChat?.(
                buildPerspectiveCalibrationPrompt({
                  imagePath: previewTarget.path,
                  lines,
                  knownMm,
                  imageSize
                })
              )
            }}
          />
        </React.Suspense>
      )}
    </aside>
  )
}
