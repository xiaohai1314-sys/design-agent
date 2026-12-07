import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceAround,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceAround,
  AlertCircle,
  Columns2,
  CornerDownLeft,
  Group as GroupIcon,
  HelpCircle,
  Image as ImageIcon,
  LoaderCircle,
  MoveHorizontal,
  Sparkles,
  X
} from 'lucide-react'
import clsx from 'clsx'
import {
  baseName,
  computeEdgeAnchors,
  getNodesBoundingBox,
  isImagePath,
  type AlignMode,
  type CanvasEdge,
  type CanvasNode,
  type CanvasView,
  type NoteTone,
  type SnapGuide
} from './canvasModel'

interface ThumbRecord {
  dataUrl: string
  width?: number
  height?: number
  /** 文件 mtime：与磁盘不符时缓存失效（覆盖写 / 回滚后不再永显旧图） */
  mtimeMs?: number
}

const thumbCache = new Map<string, ThumbRecord>()

/** 文件被覆盖/回滚后主动失效缩略图缓存（不传 path 清空全部） */
export function invalidateThumbCache(path?: string): void {
  if (path) thumbCache.delete(path)
  else thumbCache.clear()
}

export function useThumb(
  path?: string,
  onDimensions?: (width: number, height: number) => void
): ThumbRecord | null {
  const [record, setRecord] = useState<ThumbRecord | null>(() =>
    path ? (thumbCache.get(path) ?? null) : null
  )
  const cbRef = useRef(onDimensions)
  cbRef.current = onDimensions

  useEffect(() => {
    if (!path) {
      setRecord(null)
      return
    }
    // 先用缓存即时显示，同时总是向主进程核对 mtime：文件被覆盖/回滚后必须刷新，
    // 否则画布节点会永远显示旧图
    const cached = thumbCache.get(path)
    if (cached) {
      setRecord(cached)
      if (cached.width && cached.height) cbRef.current?.(cached.width, cached.height)
    }
    let cancelled = false
    void window.designAgent.files.readThumb(path).then((res) => {
      if (cancelled || !res.ok || !res.dataUrl) return
      if (cached && res.mtimeMs !== undefined && cached.mtimeMs === res.mtimeMs) {
        // 文件没变：沿用缓存（同时补上老缓存缺失的 mtime）
        if (cached.mtimeMs === undefined) cached.mtimeMs = res.mtimeMs
        return
      }
      const next: ThumbRecord = {
        dataUrl: res.dataUrl,
        width: res.width,
        height: res.height,
        mtimeMs: res.mtimeMs
      }
      thumbCache.set(path, next)
      if (thumbCache.size > 160) {
        const oldest = thumbCache.keys().next().value
        if (oldest) thumbCache.delete(oldest)
      }
      setRecord(next)
      if (res.width && res.height) cbRef.current?.(res.width, res.height)
    })
    return () => {
      cancelled = true
    }
  }, [path])

  return record
}

export const Thumb: React.FC<{
  path?: string
  className?: string
  alt?: string
  onDimensions?: (w: number, h: number) => void
}> = ({ path, className, alt, onDimensions }) => {
  const rec = useThumb(path, onDimensions)
  if (!rec) {
    return (
      <div
        className={clsx(
          'bg-surface-hover flex items-center justify-center text-xs text-subtle-ink',
          className
        )}
      >
        <ImageIcon className="w-5 h-5 opacity-40" />
      </div>
    )
  }
  return (
    <img
      src={rec.dataUrl}
      alt={alt ?? ''}
      draggable={false}
      onLoad={(e) => {
        if (!rec.width || !rec.height) {
          const img = e.currentTarget
          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
            onDimensions?.(img.naturalWidth, img.naturalHeight)
          }
        }
      }}
      className={clsx('object-cover', className)}
    />
  )
}

/** 交互式前后对比拉幕滑块卡片 */
export const CompareSliderCard: React.FC<{
  beforePath: string
  afterPath: string
  beforeTitle?: string
  afterTitle?: string
}> = ({ beforePath, afterPath, beforeTitle, afterTitle }) => {
  const [ratio, setRatio] = useState(0.5)
  const containerRef = useRef<HTMLDivElement | null>(null)

  const updateFromClientX = (clientX: number): void => {
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    const next = Math.min(0.95, Math.max(0.05, (clientX - rect.left) / rect.width))
    setRatio(next)
  }

  const startSlide = (event: React.PointerEvent): void => {
    event.stopPropagation()
    event.preventDefault()
    updateFromClientX(event.clientX)
    const onMove = (e: PointerEvent): void => updateFromClientX(e.clientX)
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const pct = `${(ratio * 100).toFixed(2)}%`

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full rounded-card border border-line bg-surface overflow-hidden select-none"
    >
      {/* 底层：修改后（右） */}
      <Thumb path={afterPath} className="w-full h-full" alt={afterTitle || '后'} />

      {/* 顶层裁剪：修改前（左） */}
      <div
        className="absolute inset-0 overflow-hidden"
        style={{ clipPath: `inset(0 ${((1 - ratio) * 100).toFixed(2)}% 0 0)` }}
      >
        <Thumb path={beforePath} className="w-full h-full" alt={beforeTitle || '前'} />
      </div>

      {/* 标签 */}
      <span className="pointer-events-none absolute left-2 top-2 px-1.5 py-0.5 rounded bg-black/60 text-white text-xs font-medium backdrop-blur-xs">
        {beforeTitle ? `前 · ${beforeTitle.slice(0, 12)}` : '修改前'}
      </span>
      <span className="pointer-events-none absolute right-2 top-2 px-1.5 py-0.5 rounded bg-black/60 text-white text-xs font-medium backdrop-blur-xs">
        {afterTitle ? `后 · ${afterTitle.slice(0, 12)}` : '修改后'}
      </span>

      {/* 分割线与拖动手柄 */}
      <div
        onPointerDown={startSlide}
        title="左右拖动对比前后效果"
        className="absolute inset-y-0 -ml-3 w-6 flex items-center justify-center cursor-ew-resize z-10"
        style={{ left: pct }}
      >
        <div className="w-0.5 h-full bg-white shadow-[0_0_4px_rgba(0,0,0,0.65)]" />
        <div className="absolute w-6 h-6 rounded-full bg-white text-zinc-800 shadow-md border border-zinc-200 flex items-center justify-center">
          <MoveHorizontal className="w-3.5 h-3.5" />
        </div>
      </div>
    </div>
  )
}

/** 节点间贝塞尔连线层（含 AI 血缘线、手动关联线、正在拖动的连线预览） */
export const CanvasEdgeLayer: React.FC<{
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  selectedEdgeId: string | null
  connecting: { fromId: string; toWorld: { x: number; y: number } } | null
  onSelectEdge: (edgeId: string) => void
}> = ({ nodes, edges, selectedEdgeId, connecting, onSelectEdge }) => {
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])

  const liveLine = useMemo(() => {
    if (!connecting) return null
    const from = byId.get(connecting.fromId)
    if (!from) return null
    const x1 = from.x + from.w
    const y1 = from.y + from.h / 2
    const x2 = connecting.toWorld.x
    const y2 = connecting.toWorld.y
    const bend = Math.max(48, Math.min(180, Math.abs(x2 - x1) * 0.45))
    return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`
  }, [byId, connecting])

  return (
    <svg
      className="absolute inset-0 overflow-visible pointer-events-none"
      style={{ width: 1, height: 1, zIndex: 1 }}
    >
      <defs>
        <marker
          id="canvas-arrow-ai"
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--brand)" />
        </marker>
        <marker
          id="canvas-arrow-manual"
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--text-muted)" />
        </marker>
      </defs>

      {edges.map((edge) => {
        const from = byId.get(edge.from)
        const to = byId.get(edge.to)
        if (!from || !to) return null
        const anchor = computeEdgeAnchors(from, to)
        const selected = edge.id === selectedEdgeId
        const isGenerating = to.status === 'generating'
        return (
          <g key={edge.id} className="pointer-events-auto cursor-pointer" onPointerDown={(e) => {
            e.stopPropagation()
            onSelectEdge(edge.id)
          }}>
            {/* 透明加粗点击命中区 */}
            <path d={anchor.path} fill="none" stroke="transparent" strokeWidth={14} />
            <path
              d={anchor.path}
              fill="none"
              stroke={selected ? '#ef4444' : edge.kind === 'ai' ? 'var(--brand)' : 'var(--text-muted)'}
              strokeWidth={selected ? 2.8 : edge.kind === 'ai' ? 2 : 1.5}
              strokeDasharray={isGenerating ? '6 5' : edge.kind === 'manual' ? '5 4' : undefined}
              markerEnd={edge.kind === 'ai' ? 'url(#canvas-arrow-ai)' : 'url(#canvas-arrow-manual)'}
              opacity={selected ? 1 : 0.85}
            />
            {edge.label && (
              <g transform={`translate(${anchor.midX}, ${anchor.midY})`}>
                <rect
                  x={-Math.min(110, Math.max(36, edge.label.length * 6.5 + 12)) / 2}
                  y={-11}
                  width={Math.min(110, Math.max(36, edge.label.length * 6.5 + 12))}
                  height={22}
                  rx={11}
                  fill="var(--bg-surface)"
                  stroke={selected ? '#ef4444' : 'var(--border-line)'}
                  strokeWidth={1}
                />
                <text
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize="11"
                  fill="var(--text-muted)"
                >
                  {edge.label.length > 10 ? `${edge.label.slice(0, 10)}…` : edge.label}
                </text>
              </g>
            )}
          </g>
        )
      })}

      {liveLine && (
        <path
          d={liveLine}
          fill="none"
          stroke="var(--brand)"
          strokeWidth={2}
          strokeDasharray="6 4"
          markerEnd="url(#canvas-arrow-ai)"
        />
      )}
    </svg>
  )
}

/** 拖动时的吸附对齐参考线 */
export const CanvasSnapGuides: React.FC<{ guides: SnapGuide[] }> = ({ guides }) => {
  if (guides.length === 0) return null
  return (
    <svg
      className="absolute inset-0 overflow-visible pointer-events-none"
      style={{ width: 1, height: 1, zIndex: 9999 }}
    >
      {guides.map((g, i) =>
        g.axis === 'x' ? (
          <line
            key={`x-${i}`}
            x1={g.pos}
            y1={g.from}
            x2={g.pos}
            y2={g.to}
            stroke="var(--brand)"
            strokeWidth={1}
            strokeDasharray="4 3"
          />
        ) : (
          <line
            key={`y-${i}`}
            x1={g.from}
            y1={g.pos}
            x2={g.to}
            y2={g.pos}
            stroke="var(--brand)"
            strokeWidth={1}
            strokeDasharray="4 3"
          />
        )
      )}
    </svg>
  )
}

/** 选中 >=2 个节点时顶部浮现的对齐与分布快捷条 */
export const CanvasAlignBar: React.FC<{
  count: number
  canCompare: boolean
  onAlign: (mode: AlignMode) => void
  onGroup: () => void
  onCompare: () => void
}> = ({ count, canCompare, onAlign, onGroup, onCompare }) => {
  if (count < 2) return null
  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      className="absolute top-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-0.5 px-2 py-1 rounded-full border border-line bg-surface/95 backdrop-blur-sm shadow-modal text-xs"
    >
      <span className="px-2 text-xs font-medium text-muted-ink">已选 {count} 项</span>
      <span className="w-px h-4 bg-line mx-0.5" />
      <AlignBtn title="左对齐" onClick={() => onAlign('left')} icon={<AlignStartVertical className="w-3.5 h-3.5" />} />
      <AlignBtn title="水平居中" onClick={() => onAlign('center-x')} icon={<AlignCenterVertical className="w-3.5 h-3.5" />} />
      <AlignBtn title="右对齐" onClick={() => onAlign('right')} icon={<AlignEndVertical className="w-3.5 h-3.5" />} />
      <span className="w-px h-4 bg-line mx-0.5" />
      <AlignBtn title="顶对齐" onClick={() => onAlign('top')} icon={<AlignStartHorizontal className="w-3.5 h-3.5" />} />
      <AlignBtn title="垂直居中" onClick={() => onAlign('center-y')} icon={<AlignCenterHorizontal className="w-3.5 h-3.5" />} />
      <AlignBtn title="底对齐" onClick={() => onAlign('bottom')} icon={<AlignEndHorizontal className="w-3.5 h-3.5" />} />
      {count >= 3 && (
        <>
          <span className="w-px h-4 bg-line mx-0.5" />
          <AlignBtn title="水平等距分布" onClick={() => onAlign('dist-x')} icon={<AlignHorizontalSpaceAround className="w-3.5 h-3.5" />} />
          <AlignBtn title="垂直等距分布" onClick={() => onAlign('dist-y')} icon={<AlignVerticalSpaceAround className="w-3.5 h-3.5" />} />
        </>
      )}
      <span className="w-px h-4 bg-line mx-0.5" />
      <button
        type="button"
        onClick={onGroup}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs text-secondary-ink hover:bg-surface-hover hover:text-ink cursor-pointer"
        title="编组 (Ctrl+G)"
      >
        <GroupIcon className="w-3.5 h-3.5" />
        <span>分组</span>
      </button>
      {canCompare && (
        <button
          type="button"
          onClick={onCompare}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs bg-brand-soft text-brand hover:bg-brand-soft-hover font-medium cursor-pointer"
          title="用这两张图生成交互式前后拉幕对比卡"
        >
          <Columns2 className="w-3.5 h-3.5" />
          <span>拉幕对比</span>
        </button>
      )}
    </div>
  )
}

const AlignBtn: React.FC<{ title: string; icon: React.ReactNode; onClick: () => void }> = ({
  title,
  icon,
  onClick
}) => (
  <button
    type="button"
    title={title}
    onClick={onClick}
    className="p-1.5 rounded-full text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer transition-colors"
  >
    {icon}
  </button>
)

/** 右下角交互式小地图（lift：工具坞重叠时由 CanvasDock 计算的上移避让量，见 canvasDockLayout） */
export const CanvasMinimap: React.FC<{
  nodes: CanvasNode[]
  view: CanvasView
  viewportSize: { w: number; h: number }
  onNavigate: (nextView: CanvasView) => void
  lift?: number
}> = ({ nodes, view, viewportSize, onNavigate, lift = 0 }) => {
  const bounds = useMemo(() => getNodesBoundingBox(nodes), [nodes])
  const mapW = 168
  const mapH = 108

  if (!bounds || nodes.length === 0 || viewportSize.w <= 0 || viewportSize.h <= 0) return null

  const worldViewLeft = -view.x / view.scale
  const worldViewTop = -view.y / view.scale
  const worldViewW = viewportSize.w / view.scale
  const worldViewH = viewportSize.h / view.scale

  const minX = Math.min(bounds.minX, worldViewLeft) - 120
  const minY = Math.min(bounds.minY, worldViewTop) - 120
  const maxX = Math.max(bounds.maxX, worldViewLeft + worldViewW) + 120
  const maxY = Math.max(bounds.maxY, worldViewTop + worldViewH) + 120
  const spanW = Math.max(1, maxX - minX)
  const spanH = Math.max(1, maxY - minY)
  const k = Math.min((mapW - 12) / spanW, (mapH - 12) / spanH)
  const offX = (mapW - spanW * k) / 2
  const offY = (mapH - spanH * k) / 2

  const jumpTo = (clientX: number, clientY: number, el: HTMLDivElement): void => {
    const rect = el.getBoundingClientRect()
    const mx = clientX - rect.left
    const my = clientY - rect.top
    const wx = (mx - offX) / k + minX
    const wy = (my - offY) / k + minY
    onNavigate({
      scale: view.scale,
      x: viewportSize.w / 2 - wx * view.scale,
      y: viewportSize.h / 2 - wy * view.scale
    })
  }

  return (
    <div
      onPointerDown={(e) => {
        e.stopPropagation()
        const el = e.currentTarget
        jumpTo(e.clientX, e.clientY, el)
        const onMove = (mv: PointerEvent): void => jumpTo(mv.clientX, mv.clientY, el)
        const onUp = (): void => {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
      }}
      title="点击或拖动小地图快速定位画布"
      className="absolute right-3 z-20 rounded-card border border-line bg-surface/90 backdrop-blur-xs shadow-card overflow-hidden cursor-crosshair select-none transition-[bottom] duration-300 ease-out"
      style={{ width: mapW, height: mapH, bottom: 12 + lift }}
    >
      <svg width={mapW} height={mapH} className="block">
        {nodes.map((n) => (
          <rect
            key={n.id}
            x={offX + (n.x - minX) * k}
            y={offY + (n.y - minY) * k}
            width={Math.max(3, n.w * k)}
            height={Math.max(2, n.h * k)}
            rx={1.5}
            fill={
              n.type === 'group'
                ? 'var(--brand-soft)'
                : n.type === 'note'
                  ? '#f59e0b'
                  : n.type === 'image'
                    ? 'var(--brand)'
                    : 'var(--text-muted)'
            }
            opacity={n.type === 'group' ? 0.55 : 0.78}
          />
        ))}
        <rect
          x={offX + (worldViewLeft - minX) * k}
          y={offY + (worldViewTop - minY) * k}
          width={Math.max(8, worldViewW * k)}
          height={Math.max(6, worldViewH * k)}
          fill="var(--brand)"
          fillOpacity={0.12}
          stroke="var(--brand)"
          strokeWidth={1.25}
          rx={2}
        />
      </svg>
    </div>
  )
}

/** 底部居中悬浮：原地 AI 创作指挥栏 */
export const CanvasAiBar: React.FC<{
  selectedNodes: CanvasNode[]
  running: boolean
  hasPendingInteraction: boolean
  onRunPrompt: (prompt: string) => void
  onOpenChat: () => void
  onRemoveNodeFromSelection: (id: string) => void
  /** 底部中央让位给悬浮工具坞时抬升（坞高约 44px + 间距） */
  lifted?: boolean
}> = ({
  selectedNodes,
  running,
  hasPendingInteraction,
  onRunPrompt,
  onOpenChat,
  onRemoveNodeFromSelection,
  lifted = false
}) => {
  const [prompt, setPrompt] = useState('')
  const sourceNodes = useMemo(
    () => selectedNodes.filter((n) => (n.path || n.compare?.afterPath) && n.status !== 'generating'),
    [selectedNodes]
  )
  const imageCount = sourceNodes.filter((n) => n.type === 'image' || Boolean(n.compare)).length

  const quickPresets = useMemo(() => {
    if (sourceNodes.length === 0) {
      return [
        { label: '概念意向图', text: '生成一张现代温暖原木风客厅概念意向图，自然光漫射，16:9 高清' },
        { label: '彩色总平', text: '绘制一张社区公园景观彩色总平面概念图，清晰分区与绿植水体表达' },
        { label: '材质情绪板', text: '生成一套侘寂原木与微水泥空间的材质与配色情绪板' }
      ]
    }
    if (imageCount === 1 && sourceNodes.length === 1) {
      return [
        { label: '换夜景氛围', text: '保持原有空间构图与设计不变，切换为温暖室内灯光与蓝调黄昏夜景氛围' },
        { label: '精修光影质感', text: '保持构图与家具位置不变，强化材质肌理、自然光影反射与真实照片质感' },
        { label: '更换机位视角', text: '保持同一空间设计与材质一致，切换为更开阔的对角线人视点角度重新出图' },
        { label: '局部软装优化', text: '保持硬装结构不变，优化软装配饰、绿植与灯具层次，提升高级感' }
      ]
    }
    return [
      { label: '多图风格统一', text: '综合参考所选素材的构图与材质风格，生成一张风格统一的高清空间方案效果图' },
      { label: '生成比选方案', text: '对比所选方案的优缺点，并在此基础上生成一版优化后的新方案效果图' },
      { label: '出汇报说明', text: '基于所选画布素材，提炼空间设计亮点、材质策略与汇报解说要点' }
    ]
  }, [imageCount, sourceNodes.length])

  const submit = (text?: string): void => {
    const finalPrompt = (text ?? prompt).trim()
    if (!finalPrompt || running) return
    onRunPrompt(finalPrompt)
    if (!text) setPrompt('')
  }

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      className={`absolute ${lifted ? 'bottom-[68px]' : 'bottom-3'} left-1/2 -translate-x-1/2 z-30 w-[min(640px,calc(100%-220px))] min-w-[340px]`}
    >
      {hasPendingInteraction && (
        <div className="mb-1.5 flex items-center justify-between gap-2 px-3 py-1.5 rounded-card border border-amber-300 dark:border-amber-700/60 bg-amber-50/95 dark:bg-amber-950/90 text-xs text-amber-900 dark:text-amber-200 shadow-card">
          <span className="flex items-center gap-1.5 truncate">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>AI 正在等待你确认问题或审批操作</span>
          </span>
          <button
            type="button"
            onClick={onOpenChat}
            className="px-2 py-0.5 rounded-chip bg-amber-600 text-white hover:bg-amber-700 font-medium shrink-0 cursor-pointer"
          >
            前往处理
          </button>
        </div>
      )}

      <div className="rounded-modal border border-line bg-surface/95 backdrop-blur-md shadow-modal px-3 py-2 space-y-2">
        {/* 已选素材与快捷动作 */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {sourceNodes.length > 0 ? (
            sourceNodes.slice(0, 4).map((n) => (
              <span
                key={n.id}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-chip bg-brand-soft text-brand border border-brand-border text-xs shrink-0 max-w-[148px]"
              >
                <span className="truncate">
                  {n.title || (n.path ? baseName(n.path) : '对比图')}
                </span>
                <button
                  type="button"
                  onClick={() => onRemoveNodeFromSelection(n.id)}
                  className="hover:text-ink cursor-pointer"
                  title="移出本次参考"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))
          ) : (
            <span className="text-xs text-subtle-ink shrink-0">未选节点 · 直接生图：</span>
          )}
          {sourceNodes.length > 4 && (
            <span className="text-xs text-muted-ink shrink-0">+{sourceNodes.length - 4}</span>
          )}

          <span className="w-px h-3.5 bg-line shrink-0 mx-0.5" />

          {quickPresets.map((preset) => (
            <button
              key={preset.label}
              type="button"
              disabled={running}
              onClick={() => submit(preset.text)}
              className="px-2 py-0.5 rounded-chip border border-line bg-surface-muted hover:bg-surface-hover text-xs text-secondary-ink hover:text-ink shrink-0 cursor-pointer transition-colors disabled:opacity-45"
            >
              {preset.label}
            </button>
          ))}
        </div>

        {/* 主输入框 */}
        <div className="flex items-center gap-2">
          <span className="w-6 h-6 rounded-full bg-brand-soft text-brand flex items-center justify-center shrink-0">
            {running ? (
              <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
          </span>
          <input
            type="text"
            value={prompt}
            disabled={running}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                submit()
              }
            }}
            placeholder={
              running
                ? 'AI 正在画布中生成新成果，完成后自动落位并连线…'
                : sourceNodes.length > 0
                  ? `基于已选 ${sourceNodes.length} 项素材直接生成或改图（回车执行）…`
                  : '在画布内直接输入 AI 生图或方案指令（回车执行）…'
            }
            className="flex-1 bg-transparent text-xs text-ink placeholder:text-subtle-ink outline-none disabled:opacity-60"
          />
          {running ? (
            <button
              type="button"
              onClick={onOpenChat}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-control border border-line text-xs text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer shrink-0"
            >
              看进度
            </button>
          ) : (
            <button
              type="button"
              disabled={!prompt.trim()}
              onClick={() => submit()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-control bg-brand text-white hover:bg-brand-hover text-xs font-medium cursor-pointer shrink-0 disabled:opacity-40 transition-colors"
            >
              <span>生成</span>
              <CornerDownLeft className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export const NOTE_TONE_STYLES: Record<
  NoteTone,
  { wrap: string; header: string; swatch: string; label: string }
> = {
  amber: {
    wrap: 'bg-amber-50/80 dark:bg-amber-950/35 border-amber-200/80 dark:border-amber-700/45',
    header: 'text-amber-900 dark:text-amber-200 border-amber-200/70 dark:border-amber-700/45',
    swatch: 'bg-amber-400',
    label: '暖琥珀'
  },
  paper: {
    wrap: 'bg-surface border-line',
    header: 'text-secondary-ink border-line',
    swatch: 'bg-zinc-300 dark:bg-zinc-500',
    label: '建筑纸'
  },
  teal: {
    wrap: 'bg-brand-soft/80 border-brand-border',
    header: 'text-brand-deep border-brand-border/80',
    swatch: 'bg-[#1F4E5F]',
    label: '石墨青'
  },
  sage: {
    wrap: 'bg-emerald-50/75 dark:bg-emerald-950/35 border-emerald-200/80 dark:border-emerald-700/45',
    header: 'text-emerald-900 dark:text-emerald-200 border-emerald-200/70 dark:border-emerald-700/45',
    swatch: 'bg-emerald-500',
    label: '鼠尾草'
  }
}

export const ShortcutHelpPopover: React.FC = () => {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const items: Array<[string, string]> = [
    ['空格 + 拖拽 / 中键 / 右键', '平移画布'],
    ['滚轮', '围绕光标缩放'],
    ['拖拽节点左右圆点', '拉出方案关联连线'],
    ['拖拽图片角点（按住 Shift）', '等比缩放（Shift 自由比例）'],
    ['Ctrl+D / Ctrl+C / Ctrl+V', '复制 / 粘贴节点或剪贴板图片'],
    ['Ctrl+G / Ctrl+Shift+G', '编组 / 解组'],
    ['Ctrl+Z / Ctrl+Y', '撤销 / 重做'],
    ['Delete / Backspace', '删除选中节点或连线'],
    ['0 / F', '重置 100% / 适应全部内容']
  ]

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="画布快捷键"
        className="p-1 rounded-control text-subtle-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>
      {open && (
        <div className="absolute right-0 bottom-8 z-50 w-72 rounded-card border border-line bg-surface shadow-modal p-3 space-y-2 text-xs">
          <div className="font-semibold text-ink">AI 画布快捷键</div>
          <div className="space-y-1.5">
            {items.map(([k, desc]) => (
              <div key={k} className="flex items-center justify-between gap-2">
                <span className="text-muted-ink">{desc}</span>
                <kbd className="px-1.5 py-0.5 rounded bg-surface-hover border border-line font-mono text-xs text-ink shrink-0">
                  {k}
                </kbd>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function nodeHasFile(node: CanvasNode): boolean {
  return Boolean(node.path && isImagePath(node.path)) || Boolean(node.path) || Boolean(node.compare?.afterPath)
}
