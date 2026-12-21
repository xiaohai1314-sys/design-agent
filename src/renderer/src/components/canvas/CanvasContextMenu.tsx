import React from 'react'
import clsx from 'clsx'
import {
  ArrowLeftRight,
  Blend,
  Box,
  Boxes,
  Columns2,
  Combine,
  Copy,
  Eraser,
  ExternalLink,
  Film,
  FolderOpen,
  Group as GroupIcon,
  Layers,
  LayoutGrid,
  Lock,
  Maximize2,
  Orbit,
  PaintBucket,
  Palette,
  Send,
  Trash2,
  Ungroup,
  Unlock,
  Wand2,
  Zap
} from 'lucide-react'
import type { GenerateMode } from '@shared/imageTaskPresets'
import { baseName, type CanvasNode } from './canvasModel'
import { openLocalEditSession } from './CanvasLocalEdit'

export const ToolbarButton: React.FC<{ icon: React.ReactNode; label: string; onClick: () => void }> = ({
  icon,
  label,
  onClick
}) => (
  <button
    type="button"
    onClick={onClick}
    title={label}
    className="inline-flex items-center gap-1 px-2 py-1 rounded-control text-muted-ink hover:text-ink hover:bg-surface-hover text-xs cursor-pointer transition-colors"
  >
    {icon}
    <span className="hidden sm:inline">{label}</span>
  </button>
)

const MenuItem: React.FC<{
  icon: React.ReactNode
  label: string
  onClick: () => void
  danger?: boolean
}> = ({ icon, label, onClick, danger }) => (
  <button
    type="button"
    onClick={onClick}
    className={clsx(
      'w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-surface-hover cursor-pointer',
      danger ? 'text-rose-600' : 'text-secondary-ink'
    )}
  >
    {icon}
    {label}
  </button>
)

/** 右键菜单分组小标题：细分割线 + 低对比度文字，便于在一屏多选项里快速扫读 */
const MenuSectionLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="mt-1 border-t border-line px-3 pt-2 pb-1 text-[11px] font-medium leading-none text-muted-ink select-none">
    {children}
  </div>
)

export interface CanvasContextMenuProps {
  menu: { x: number; y: number; nodeId?: string } | null
  menuNode: CanvasNode | undefined
  selectedNodes: CanvasNode[]
  closeMenu: (arg?: unknown) => void
  onOpenPreview: (path: string, title: string) => void
  sendSelected: () => void
  deleteSelected: () => void
  duplicateSelected: () => void
  toggleLockSelected: (id?: string) => void
  groupSelected: () => void
  ungroupSelected: () => void
  bringToFront: (id?: string) => void
  makeCompare: () => void
  canCompare: boolean
  selection: Set<string>
  /** 右键图片快捷生成：新建对应模式的生成节点并自动连入本图 */
  onQuickGenerate?: (mode: GenerateMode) => void
  /** 多选了至少两张图片时可用：风格复刻（第 1 张底图 + 第 2 张风格参考） */
  canStyleClone?: boolean
  onStyleClone?: () => void
  /** 多选图片：多图融合（底图 + 其余参考图融合） */
  onFusion?: () => void
  /** 多选图片：叠加混合（第 1 张底图，后续依次叠加） */
  onBlend?: () => void
  /** 多选图片：通道迁移（第 1 张底图 + 第 2 张通道源） */
  onChannelTransfer?: () => void
  /** 图片/三视图右键：创建「家具 3D 建模」节点并自动连入参考图 */
  onGenerateFurniture3D?: () => void
  /** 右键目标是否为「家具三视图」产物（菜单文案提示自动带入全套三视图） */
  isThreeViewMenuTarget?: boolean
}

/** 画布右键菜单（自 CanvasBoard 原样外移） */
export const CanvasContextMenu: React.FC<CanvasContextMenuProps> = (props) => {
  const {
    menu, menuNode, selectedNodes,
    closeMenu: setMenu,
    onOpenPreview, sendSelected, deleteSelected, duplicateSelected,
    toggleLockSelected, groupSelected, ungroupSelected, bringToFront, makeCompare,
    canCompare, selection, onQuickGenerate, canStyleClone, onStyleClone,
    onFusion, onBlend, onChannelTransfer, onGenerateFurniture3D, isThreeViewMenuTarget
  } = props
  if (!menu) return null
  return (
          <div
            className="absolute z-50 min-w-44 max-h-[70vh] overflow-y-auto rounded-card border border-line bg-surface shadow-modal py-1 text-xs"
            style={{ left: menu.x, top: menu.y }}
            onPointerDown={(event) => event.stopPropagation()}
          >
            {menuNode?.path && (
              <MenuItem
                icon={<ExternalLink className="w-3.5 h-3.5" />}
                label="打开预览"
                onClick={() => {
                  onOpenPreview(menuNode.path!, menuNode.title || baseName(menuNode.path!))
                  setMenu(null)
                }}
              />
            )}
            {menuNode?.type === 'image' && menuNode.path && !menuNode.compare && (
              <MenuItem
                icon={<Wand2 className="w-3.5 h-3.5" />}
                label="局部修改（框选/涂抹重绘）"
                onClick={() => {
                  openLocalEditSession(menuNode)
                  setMenu(null)
                }}
              />
            )}
            {menuNode?.type === 'image' && menuNode.path && !menuNode.compare && onQuickGenerate && (
              <>
                <MenuSectionLabel>本地处理</MenuSectionLabel>
                <MenuItem
                  icon={<Maximize2 className="w-3.5 h-3.5" />}
                  label="高清放大（2×/4×）"
                  onClick={() => {
                    onQuickGenerate('upscale')
                    setMenu(null)
                  }}
                />
                {canStyleClone && onBlend && (
                  <MenuItem
                    icon={<Blend className="w-3.5 h-3.5" />}
                    label="叠加混合（选中图片）"
                    onClick={() => {
                      onBlend()
                      setMenu(null)
                    }}
                  />
                )}
                {canStyleClone && onChannelTransfer && (
                  <MenuItem
                    icon={<ArrowLeftRight className="w-3.5 h-3.5" />}
                    label="通道迁移（第 1 张底图 + 第 2 张源）"
                    onClick={() => {
                      onChannelTransfer()
                      setMenu(null)
                    }}
                  />
                )}

                <MenuSectionLabel>AI 渲染</MenuSectionLabel>
                <MenuItem
                  icon={<Layers className="w-3.5 h-3.5" />}
                  label="图层分解（主体层 + 背景层）"
                  onClick={() => {
                    onQuickGenerate('layerSplit')
                    setMenu(null)
                  }}
                />
                <MenuItem
                  icon={<Palette className="w-3.5 h-3.5" />}
                  label="灯光 / 风格迁移"
                  onClick={() => {
                    onQuickGenerate('styleTransfer')
                    setMenu(null)
                  }}
                />
                <MenuItem
                  icon={<Orbit className="w-3.5 h-3.5" />}
                  label="多角度一致性"
                  onClick={() => {
                    onQuickGenerate('multiAngle')
                    setMenu(null)
                  }}
                />
                <MenuItem
                  icon={<Film className="w-3.5 h-3.5" />}
                  label="作为分镜参考图"
                  onClick={() => {
                    onQuickGenerate('storyboard')
                    setMenu(null)
                  }}
                />
                <MenuItem
                  icon={<Eraser className="w-3.5 h-3.5" />}
                  label="模型净化（去标注 / 杂物）"
                  onClick={() => {
                    onQuickGenerate('modelPurify')
                    setMenu(null)
                  }}
                />
                <MenuItem
                  icon={<Zap className="w-3.5 h-3.5" />}
                  label="一键渲染（白模 / 线稿 → 效果图）"
                  onClick={() => {
                    onQuickGenerate('quickRender')
                    setMenu(null)
                  }}
                />
                <MenuItem
                  icon={<PaintBucket className="w-3.5 h-3.5" />}
                  label="平面填色"
                  onClick={() => {
                    onQuickGenerate('planColorize')
                    setMenu(null)
                  }}
                />
                <MenuItem
                  icon={<Boxes className="w-3.5 h-3.5" />}
                  label="家具三视图"
                  onClick={() => {
                    onQuickGenerate('furnitureThreeView')
                    setMenu(null)
                  }}
                />
                {onGenerateFurniture3D && (
                  <MenuItem
                    icon={<Box className="w-3.5 h-3.5" />}
                    label={
                      isThreeViewMenuTarget
                        ? '生成 3D 家具模型（自动带入三视图）'
                        : '生成 3D 家具模型 (GLB)'
                    }
                    onClick={() => {
                      onGenerateFurniture3D()
                      setMenu(null)
                    }}
                  />
                )}

                {canStyleClone && (onStyleClone || onFusion) && (
                  <>
                    <MenuSectionLabel>多图合成</MenuSectionLabel>
                    {onStyleClone && (
                      <MenuItem
                        icon={<Palette className="w-3.5 h-3.5" />}
                        label="风格复刻（底图 + 风格参考）"
                        onClick={() => {
                          onStyleClone()
                          setMenu(null)
                        }}
                      />
                    )}
                    {onFusion && (
                      <MenuItem
                        icon={<Combine className="w-3.5 h-3.5" />}
                        label="多图融合（选中图片）"
                        onClick={() => {
                          onFusion()
                          setMenu(null)
                        }}
                      />
                    )}
                  </>
                )}
              </>
            )}
            {menuNode?.path && (
              <MenuItem
                icon={<FolderOpen className="w-3.5 h-3.5" />}
                label="在文件夹中显示"
                onClick={() => {
                  void window.designAgent.shell.showItemInFolder(menuNode.path!)
                  setMenu(null)
                }}
              />
            )}
            {canCompare && (
              <MenuItem
                icon={<Columns2 className="w-3.5 h-3.5" />}
                label="生成拉幕前后对比"
                onClick={() => {
                  makeCompare()
                  setMenu(null)
                }}
              />
            )}
            {selection.size > 0 && (
              <MenuItem
                icon={<Copy className="w-3.5 h-3.5" />}
                label="复制节点 (Ctrl+D)"
                onClick={() => {
                  duplicateSelected()
                  setMenu(null)
                }}
              />
            )}
            {selection.size > 0 && (
              <MenuItem
                icon={menuNode?.locked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                label={menuNode?.locked ? '解锁位置' : '锁定防误拖'}
                onClick={() => {
                  toggleLockSelected(menuNode?.id)
                  setMenu(null)
                }}
              />
            )}
            <MenuItem
              icon={<GroupIcon className="w-3.5 h-3.5" />}
              label="分组 (Ctrl+G)"
              onClick={() => {
                groupSelected()
                setMenu(null)
              }}
            />
            {selectedNodes.some((node) => node.type === 'group') && (
              <MenuItem
                icon={<Ungroup className="w-3.5 h-3.5" />}
                label="解组"
                onClick={() => {
                  ungroupSelected()
                  setMenu(null)
                }}
              />
            )}
            <MenuItem
              icon={<LayoutGrid className="w-3.5 h-3.5" />}
              label="置顶"
              onClick={() => {
                bringToFront(menuNode?.id)
                setMenu(null)
              }}
            />
            {selectedNodes.some((node) => node.path || node.compare) && (
              <MenuItem
                icon={<Send className="w-3.5 h-3.5" />}
                label="送入对话输入框"
                onClick={() => {
                  sendSelected()
                  setMenu(null)
                }}
              />
            )}
            <MenuItem
              icon={<Trash2 className="w-3.5 h-3.5" />}
              label="删除"
              danger
              onClick={() => {
                deleteSelected()
                setMenu(null)
              }}
            />
          </div>
  )
}
