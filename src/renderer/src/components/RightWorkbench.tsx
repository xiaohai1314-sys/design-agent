import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  BookOpen,
  BrainCircuit,
  Check,
  ClipboardCheck,
  CloudDownload,
  ExternalLink,
  Eye,
  File,
  Folder,
  FolderOpen,
  History,
  MessageSquarePlus,
  Pencil,
  RefreshCw,
  Save,
  Sparkles,
  X
} from 'lucide-react'
import clsx from 'clsx'
import type { FileSnapshotEntry, SkillInfo, SkillSyncStateInfo, WorkspaceEntry } from '@shared/ipc'
import type { AgentAttachment, Deliverable, ModelAnnotationRef, PptProposal, PptWorkbenchSelection } from '@shared/protocol'
import { previewUrlFor } from '@shared/previewOrigin'
import { isReviewResultPath } from '@shared/reviewStatus'
import { looksLikePanorama } from '../panorama'
import { BeforeAfterDiffView } from './BeforeAfterDiffView'
import { ErrorBoundary } from './ErrorBoundary'
import { MarkdownRenderer } from './MarkdownRenderer'
import { EmptyState, SkeletonLines } from './ui/EmptyState'
import { buildPerspectiveCalibrationPrompt } from './modeling/calibrationPrompt'

// 重型预览器按需加载：只有真正打开对应文件时才拉取 three/pdfjs/office 等 chunk
const CadViewerPanel = React.lazy(() => import('./CadViewerPanel').then((m) => ({ default: m.CadViewerPanel })))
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
const ModelViewerPanel = React.lazy(() => import('./ModelViewerPanel').then((m) => ({ default: m.ModelViewerPanel })))
const PptWorkbenchPanel = React.lazy(() => import('./PptWorkbenchPanel').then((m) => ({ default: m.PptWorkbenchPanel })))
const PlanCheckPanel = React.lazy(() => import('./PlanCheckPanel').then((m) => ({ default: m.PlanCheckPanel })))
const ReviewWorkbenchPanel = React.lazy(() =>
  import('./ReviewWorkbenchPanel').then((m) => ({ default: m.ReviewWorkbenchPanel }))
)
const PdfPreviewPanel = React.lazy(() => import('./OfficePreviewPanels').then((m) => ({ default: m.PdfPreviewPanel })))
const SheetPreviewPanel = React.lazy(() => import('./OfficePreviewPanels').then((m) => ({ default: m.SheetPreviewPanel })))
const DocxPreviewPanel = React.lazy(() => import('./OfficePreviewPanels').then((m) => ({ default: m.DocxPreviewPanel })))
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

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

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

interface RightWorkbenchProps {
  rootDir?: string
  projectId?: string | null
  /** 当前任务：审图工作台从任务对话里取 AI 效果图审查结果 */
  activeTaskId?: string | null
  skills: SkillInfo[]
  activeTab: 'files' | 'deliverables' | 'preview' | 'skills' | 'memory' | 'review'
  previewTarget: {
    path: string
    title: string
    compareBeforePath?: string
    compareMode?: boolean
  } | null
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
  const [previewState, setPreviewState] = useState<{
    loading: boolean
    kind?: 'text' | 'image' | 'binary' | 'html'
    content?: string
    size?: number
    error?: string
    naturalWidth?: number
    naturalHeight?: number
  }>({ loading: false })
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
        )}

        {activeTab === 'review' && (
          <ErrorBoundary name="审图工作台">
            <React.Suspense fallback={<SkeletonLines rows={5} />}>
              <ReviewWorkbenchPanel
                rootDir={rootDir}
                activeTaskId={activeTaskId}
                onOpenPreview={onSelectPreview}
              />
            </React.Suspense>
          </ErrorBoundary>
        )}

        {activeTab === 'files' && (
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
        )}

        {activeTab === 'preview' && (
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
        )}

        {activeTab === 'skills' && (
          <div className="p-3 space-y-2.5">
            <div className="rounded-xl bg-brand-soft border border-brand-border p-3 space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs text-brand-deep leading-relaxed">
                  {skills.length === 0
                    ? '尚未在技能目录发现可用的本地技能。'
                    : brokenSkillCount > 0
                      ? `已发现 ${skills.length} 个本地技能，其中 ${brokenSkillCount} 个契约不完整、本轮不会被加载（见下方标黄卡片）。`
                      : `以下 ${skills.length} 个本地专业技能已原装挂载至智能体。`}
                  智能体会在命中对应设计场景时自动按需读取对应的{' '}
                  <code className="font-mono">SKILL.md</code> 与执行脚本。
                </p>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void onRefreshSkills()}
                    title="重新扫描本地技能目录（模型自建技能无需重启即可显示）"
                    className="p-1 rounded hover:bg-brand-soft-hover cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-brand" />
                  </button>
                  <button
                    type="button"
                    disabled={skillSyncing}
                    onClick={() => void runSkillSync()}
                    title="从远端技能源检查更新"
                    className="p-1 rounded hover:bg-brand-soft-hover disabled:opacity-50 cursor-pointer"
                  >
                    <CloudDownload
                      className={clsx('w-3.5 h-3.5 text-brand', skillSyncing && 'animate-pulse')}
                    />
                  </button>
                </div>
              </div>
              {skillSync && (
                <div className="text-xs text-brand-deep/80 leading-relaxed">
                  {skillSync.status === 'disabled' && '未配置远端技能源（可选），本地技能已直接生效。'}
                  {skillSync.status === 'idle' && '尚未检查过远端更新。'}
                  {skillSync.status === 'syncing' && '正在检查更新…'}
                  {skillSync.status === 'up-to-date' &&
                    `已是最新${skillSync.lastCheckedAt ? ` · ${new Date(skillSync.lastCheckedAt).toLocaleString()}` : ''}`}
                  {skillSync.status === 'updated' &&
                    `已更新 ${skillSync.updatedFiles.length} 个文件${
                      skillSync.updatedSkills.length > 0 ? `（${skillSync.updatedSkills.join('、')}）` : ''
                    }`}
                  {skillSync.status === 'error' && `同步失败：${skillSync.error ?? '未知错误'}`}
                </div>
              )}
            </div>
            {skills.map((sk) => (
              <div
                key={sk.path}
                className={clsx(
                  'rounded-xl border bg-surface p-3 space-y-1.5 transition-colors',
                  sk.contractBroken
                    ? 'border-amber-300 bg-amber-50/40'
                    : 'border-line hover:border-brand-border'
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Sparkles
                      className={clsx(
                        'w-3.5 h-3.5 shrink-0',
                        sk.contractBroken ? 'text-amber-600' : 'text-brand'
                      )}
                    />
                    <span className="text-xs font-semibold text-ink truncate">{sk.name}</span>
                    {sk.contractBroken && (
                      <span className="shrink-0 text-[11px] px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">
                        契约不完整
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectPreview(sk.path, `${sk.name}/SKILL.md`)}
                    className="inline-flex items-center gap-1 text-xs text-brand hover:underline cursor-pointer shrink-0"
                  >
                    <BookOpen className="w-3 h-3" />
                    <span>查看规则</span>
                  </button>
                </div>
                <p className="text-xs text-muted-ink leading-relaxed">{sk.description}</p>
                {sk.contractBroken && (
                  <div className="text-[11px] text-amber-800 leading-relaxed">
                    缺少工具：{sk.contractBroken.missingTools.join('、') || '（未声明）'}
                    ；该技能本轮不会被加载，请补装对应连接器/工具或联系技能作者更新。
                  </div>
                )}
              </div>
            ))}
            {skills.length === 0 && (
              <EmptyState
                compact
                icon={<Sparkles className="w-4 h-4" />}
                title="尚未发现本地技能"
                description="确认技能目录存在后点右上角刷新；模型用 save_skill 自建的技能无需重启即可显示。"
              />
            )}
          </div>
        )}

        {activeTab === 'memory' && projectId && (
          <div className="p-3 space-y-3">
            <div className="flex items-center justify-between px-2.5 py-2 rounded-xl bg-indigo-50/70 border border-indigo-100 text-xs text-indigo-900">
              <span className="flex items-center gap-1.5">
                <BrainCircuit className="w-3.5 h-3.5 text-indigo-600" />
                <span>项目记忆由自动蒸馏器在每轮结束后沉淀，跨会话自动生效</span>
              </span>
              <button
                type="button"
                onClick={() => void window.designAgent.projects.readMemory(projectId).then(setMemoryState)}
                className="p-1 rounded hover:bg-indigo-100 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="rounded-xl border border-line bg-surface p-3 space-y-2">
              <div className="text-xs font-semibold text-ink">关键决策记录 (project_decisions.md)</div>
              {memoryState.decisions ? (
                <div className="design-agent-markdown text-xs">
                  <MarkdownRenderer content={memoryState.decisions} />
                </div>
              ) : (
                <div className="text-xs text-subtle-ink">暂无自动蒸馏的项目决策记录</div>
              )}
            </div>

            {memoryState.memory && (
              <div className="rounded-xl border border-line bg-surface p-3 space-y-2">
                <div className="text-xs font-semibold text-ink">长期记忆索引 (memory.md)</div>
                <div className="design-agent-markdown text-xs">
                  <MarkdownRenderer content={memoryState.memory} />
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'memory' && !projectId && (
          <div className="p-3">
            <EmptyState
              compact
              icon={<BrainCircuit className="w-4 h-4" />}
              title="当前对话未关联项目空间"
              description="项目记忆与决策记录按项目归档；把对话归入某个项目后即可在这里查看，也可以切回「文件」页签浏览工作区。"
            />
          </div>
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
