import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowLeftRight,
  Blend,
  Box,
  Boxes,
  ChevronDown,
  Clapperboard,
  Combine,
  Eraser,
  Film,
  Images,
  Layers,
  LayoutGrid,
  Maximize,
  Maximize2,
  MoreHorizontal,
  Orbit,
  PaintBucket,
  Palette,
  Play,
  Plus,
  Search,
  Sparkles,
  StickyNote,
  Zap
} from 'lucide-react'
import clsx from 'clsx'
import { GENERATE_MODE_LIST, type GenerateMode } from '@shared/imageTaskPresets'
import type { ImageRecipe } from '../../imageRecipes'
import type { ViewportCaptureHostId } from '../../viewportCapture'
import { RecipeHistoryButton } from '../ImageRecipeHistory'
import { CanvasCaptureButton } from './CanvasCaptureButton'
import {
  MINIMAP_EDGE,
  MINIMAP_HEIGHT,
  VIEW_GROUP_GAP,
  resolveDockOverflow,
  resolveMinimapLift
} from './canvasDockLayout'
import type { CanvasNodeType } from './canvasModel'

export interface CanvasDockProps {
  /** 素材面板是否已展开 */
  assetPanelOpen?: boolean
  onToggleAssets?: () => void
  onAddFromTask: () => void
  onAddNote: () => void
  onAddActionNode: (
    type: Extract<CanvasNodeType, 'generate' | 'agent' | 'videoGen'>,
    generateMode?: GenerateMode
  ) => void
  onReuseRecipe: (recipe: ImageRecipe) => Promise<string>
  onCaptureHost: (hostId: ViewportCaptureHostId) => void
  onOpenSearch: () => void
  onAutoLayout: () => void
  /** 按拓扑顺序运行选中节点及其下游 */
  onRunWorkflow: () => void
  onFitView: () => void
  /** 坞与小地图重叠时需要小地图上移的像素数（0 = 不重叠），由 Board 转交 CanvasMinimap */
  onMinimapLiftChange?: (lift: number) => void
}

const DockButton: React.FC<{
  icon: React.ReactNode
  label: string
  title?: string
  primary?: boolean
  onClick: () => void
}> = ({ icon, label, title, primary = false, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    title={title ?? label}
    className={clsx(
      'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs whitespace-nowrap cursor-pointer transition-colors',
      primary
        ? 'bg-brand text-white font-medium shadow-sm hover:bg-brand-hover'
        : 'text-secondary-ink hover:text-ink hover:bg-surface-hover'
    )}
  >
    {icon}
    <span>{label}</span>
  </button>
)

const ViewButton: React.FC<{
  icon: React.ReactNode
  title: string
  onClick: () => void
}> = ({ icon, title, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    title={title}
    className="p-1.5 rounded-full text-secondary-ink hover:text-ink hover:bg-surface-hover cursor-pointer transition-colors"
  >
    {icon}
  </button>
)

const MoreMenuItem: React.FC<{
  icon: React.ReactNode
  label: string
  onClick: () => void
}> = ({ icon, label, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs text-secondary-ink hover:bg-surface-hover hover:text-ink cursor-pointer"
  >
    {icon}
    {label}
  </button>
)

/**
 * 画布悬浮层（方案 B）：
 * - 底部中央工具坞：导入交付物 / 备注 / 生图（主按钮）/ 建模 / 视频 / 视口截取 / 生图历史；
 *   视口变窄时按「备注 → 导入」顺序收进坞内「更多」菜单（见 canvasDockLayout）。
 * - 右下角视图组（小地图上方）：搜索 / 自动排列 / 适应，纯图标。
 * 两者均为悬浮定位，外层 pointer-events-none，只有胶囊本体拦截指针，不挡画布操作。
 * 坞居中不动：实测坞宽与视口宽判定与小地图的重叠（见 canvasDockLayout 的
 * resolveMinimapLift），重叠时视图组随小地图一起上移避让，本组件内视图组直接
 * 应用 lift，小地图的 lift 经 onMinimapLiftChange 报给 Board 转交。
 */
export const CanvasDock: React.FC<CanvasDockProps> = ({
  assetPanelOpen = false,
  onToggleAssets,
  onAddFromTask,
  onAddNote,
  onAddActionNode,
  onReuseRecipe,
  onCaptureHost,
  onOpenSearch,
  onAutoLayout,
  onRunWorkflow,
  onFitView,
  onMinimapLiftChange
}) => {
  const wrapRef = useRef<HTMLDivElement>(null)
  const dockRef = useRef<HTMLDivElement>(null)
  const [viewportWidth, setViewportWidth] = useState(0)
  const [dockSize, setDockSize] = useState({ w: 0, h: 0 })
  const [moreOpen, setMoreOpen] = useState(false)
  const [genMenuOpen, setGenMenuOpen] = useState(false)
  const modeIcon: Record<GenerateMode, React.ReactNode> = {
    image: <Sparkles className="w-3.5 h-3.5" />,
    upscale: <Maximize2 className="w-3.5 h-3.5" />,
    layerSplit: <Layers className="w-3.5 h-3.5" />,
    styleTransfer: <Palette className="w-3.5 h-3.5" />,
    multiAngle: <Orbit className="w-3.5 h-3.5" />,
    storyboard: <Film className="w-3.5 h-3.5" />,
    fusion: <Combine className="w-3.5 h-3.5" />,
    blend: <Blend className="w-3.5 h-3.5" />,
    channelTransfer: <ArrowLeftRight className="w-3.5 h-3.5" />,
    modelPurify: <Eraser className="w-3.5 h-3.5" />,
    quickRender: <Zap className="w-3.5 h-3.5" />,
    planColorize: <PaintBucket className="w-3.5 h-3.5" />,
    furnitureThreeView: <Boxes className="w-3.5 h-3.5" />
  }

  // 实测定位宿主（视口）宽度驱动收纳；坞自身宽度不影响视口，无反馈环
  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    let ro: ResizeObserver | null = null
    let host: HTMLElement | null = null
    const update = (): void => setViewportWidth((host ?? wrap).clientWidth || wrap.clientWidth)
    const attach = (): void => {
      const next = wrap.offsetParent as HTMLElement | null
      if (!next) return
      if (next !== host) {
        host = next
        ro?.disconnect()
        ro = new ResizeObserver(update)
        ro.observe(host)
      }
      update()
    }
    // 画布容器初始 display:none 时 offsetParent 为空；观察 wrap 自身，隐藏→可见时盒子从 0 变化会触发回调
    const wrapRo = new ResizeObserver(attach)
    wrapRo.observe(wrap)
    attach()
    return () => {
      wrapRo.disconnect()
      ro?.disconnect()
    }
  }, [])

  // 实测坞胶囊宽高（随收纳形态变化），驱动小地图避让计算
  useEffect(() => {
    const el = dockRef.current
    if (!el) return
    const update = (): void => setDockSize({ w: el.clientWidth, h: el.clientHeight })
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const overflow = resolveDockOverflow(viewportWidth)
  const minimapLift = resolveMinimapLift({
    viewportWidth,
    dockWidth: dockSize.w,
    dockHeight: dockSize.h
  }).lift

  useEffect(() => {
    onMinimapLiftChange?.(minimapLift)
  }, [minimapLift, onMinimapLiftChange])

  useEffect(() => {
    if (!overflow.showMore) setMoreOpen(false)
  }, [overflow.showMore])

  const runAndCloseMore = (fn: () => void): void => {
    setMoreOpen(false)
    fn()
  }

  return (
    <>
      {/* 底部中央悬浮工具坞 */}
      <div
        ref={wrapRef}
        className="pointer-events-none absolute inset-x-0 bottom-3 z-30 flex justify-center px-3"
      >
        <div
          ref={dockRef}
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto flex items-center gap-0.5 rounded-full border border-line bg-surface/92 px-1.5 py-1 shadow-modal backdrop-blur"
        >
          {overflow.showMore && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setMoreOpen((v) => !v)}
                title="更多"
                className="inline-flex items-center p-1.5 rounded-full text-secondary-ink hover:text-ink hover:bg-surface-hover cursor-pointer transition-colors"
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>
              {moreOpen && (
                <>
                  <button
                    type="button"
                    aria-label="关闭更多菜单"
                    className="fixed inset-0 z-30 cursor-default"
                    onClick={() => setMoreOpen(false)}
                  />
                  <div className="absolute left-0 bottom-full z-40 mb-2 w-44 rounded-card border border-line bg-elevated py-1 shadow-xl">
                    {!overflow.showNote && (
                      <MoreMenuItem
                        icon={<StickyNote className="w-3.5 h-3.5" />}
                        label="备注"
                        onClick={() => runAndCloseMore(onAddNote)}
                      />
                    )}
                    {!overflow.showImport && (
                      <MoreMenuItem
                        icon={<Plus className="w-3.5 h-3.5" />}
                        label="导入交付物"
                        onClick={() => runAndCloseMore(onAddFromTask)}
                      />
                    )}
                  </div>
                </>
              )}
            </div>
          )}
          {overflow.showImport && (
            <DockButton
              icon={<Plus className="w-3.5 h-3.5" />}
              label="导入交付物"
              onClick={onAddFromTask}
            />
          )}
          {overflow.showNote && (
            <DockButton
              icon={<StickyNote className="w-3.5 h-3.5" />}
              label="备注"
              onClick={onAddNote}
            />
          )}
          {onToggleAssets && (
            <button
              type="button"
              onClick={onToggleAssets}
              title="素材面板：从本地资料库把图片加入画布或发到对话"
              className={clsx(
                'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs whitespace-nowrap cursor-pointer transition-colors',
                assetPanelOpen
                  ? 'bg-brand-soft text-brand-deep font-medium'
                  : 'text-secondary-ink hover:text-ink hover:bg-surface-hover'
              )}
            >
              <Images className="w-3.5 h-3.5" />
              <span>素材</span>
            </button>
          )}
          <div className="relative flex items-center">
            <DockButton
              primary
              icon={<Sparkles className="w-3.5 h-3.5" />}
              label="生图节点"
              onClick={() => onAddActionNode('generate', 'image')}
            />
            <button
              type="button"
              onClick={() => setGenMenuOpen((v) => !v)}
              title="更多生成节点（高清放大 / 图层分解 / 风格迁移 / 多角度 / 分镜拼图 / 多图融合 / 叠加混合 / 通道迁移 / 模型净化 / 一键渲染 / 平面填色 / 家具三视图）"
              className="inline-flex items-center p-1 -ml-1 rounded-full text-white/85 hover:text-white hover:bg-brand-hover cursor-pointer transition-colors"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
            {genMenuOpen && (
              <>
                <button
                  type="button"
                  aria-label="关闭生成节点菜单"
                  className="fixed inset-0 z-30 cursor-default"
                  onClick={() => setGenMenuOpen(false)}
                />
                <div className="absolute left-0 bottom-full z-40 mb-2 w-64 max-h-[60vh] overflow-y-auto rounded-card border border-line bg-elevated py-1 shadow-xl">
                  {GENERATE_MODE_LIST.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setGenMenuOpen(false)
                        onAddActionNode('generate', m.id)
                      }}
                      className="w-full flex items-start gap-2 px-3 py-1.5 text-left text-xs text-secondary-ink hover:bg-surface-hover hover:text-ink cursor-pointer"
                    >
                      <span className="mt-0.5 text-brand-deep shrink-0">{modeIcon[m.id]}</span>
                      <span className="min-w-0">
                        <span className="block font-medium">{m.label}</span>
                        <span className="block text-[11px] text-muted-ink leading-snug">{m.hint}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <DockButton
            icon={<Box className="w-3.5 h-3.5" />}
            label="建模节点"
            onClick={() => onAddActionNode('agent')}
          />
          <DockButton
            icon={<Clapperboard className="w-3.5 h-3.5" />}
            label="视频节点"
            onClick={() => onAddActionNode('videoGen')}
          />
          <CanvasCaptureButton dropUp onCapture={onCaptureHost} />
          <RecipeHistoryButton label="生图历史" onReuse={onReuseRecipe} />
        </div>
      </div>

      {/* 右下角悬浮视图组（小地图上方：小地图高 108 + 底部 12 + 间隔 12 = 132；坞重叠时随小地图同量上移） */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        style={{ bottom: MINIMAP_EDGE + MINIMAP_HEIGHT + VIEW_GROUP_GAP + minimapLift }}
        className="absolute right-3 z-30 flex items-center gap-0.5 rounded-full border border-line bg-surface/92 px-1 py-1 shadow-modal backdrop-blur transition-[bottom] duration-300 ease-out"
      >
        <ViewButton
          icon={<Play className="w-3.5 h-3.5" />}
          title="按拓扑顺序运行所选节点及下游"
          onClick={onRunWorkflow}
        />
        <ViewButton
          icon={<Search className="w-3.5 h-3.5" />}
          title="搜索 (Ctrl+F)"
          onClick={onOpenSearch}
        />
        <ViewButton
          icon={<LayoutGrid className="w-3.5 h-3.5" />}
          title="自动排列"
          onClick={onAutoLayout}
        />
        <ViewButton
          icon={<Maximize className="w-3.5 h-3.5" />}
          title="适应 (F)"
          onClick={onFitView}
        />
      </div>
    </>
  )
}
