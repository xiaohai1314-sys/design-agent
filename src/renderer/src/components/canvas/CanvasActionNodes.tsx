import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Box, Clapperboard, Play, Sparkles } from 'lucide-react'
import type { AgentAttachment, Deliverable } from '@shared/protocol'
import { TemplatePickerButton, useTemplateChannelBinding } from '../PromptTemplatePicker'
import { RenderParamsButton } from '../RenderParamsPanel'
import {
  composeRenderParams,
  countRenderSelection,
  emptyRenderSelection
} from '../../renderParams'
import { hasPanoramaSegment } from '../../panorama'
import {
  baseName,
  buildAgentTaskText,
  buildGeneratePrompt,
  buildVideoTaskText,
  createActionNode,
  createNodeFromPath,
  defaultNodeSize,
  incomingSourceNodes,
  isImagePath,
  newEdgeId,
  newNodeId,
  nextZ,
  referenceAttachments,
  type CanvasEdge,
  type CanvasNode
} from './canvasModel'
import { findFreeNodePlacement } from './canvasPlacement'
import { buildReusePlan, splitExistingRefs, type ImageRecipe } from '../../imageRecipes'
import { useWorkspaceStore } from '../../store/useWorkspaceStore'
import { topologicalRunOrder } from './canvasWorkflow'
import {
  ensureRecipeTracker,
  markRecipeFailed,
  registerRecipe
} from '../../imageRecipeTracker'
import { useRecipeChannelSwitch } from '../ImageRecipeHistory'
/** 画布可执行节点（generate / videoGen / agent）：组装任务并走 onRunAiPrompt 落回画布。 */
/** 画布 AI 任务的登记结构（CanvasBoard 的 ref 与收尾 hook 共用，唯一定义在此） */
export interface CanvasPendingAiJob {
  placeholderId: string
  sourceIds: string[]
  prompt: string
  baselinePaths: Set<string>
  sawRunning: boolean
  startedAt: number
  /** 功能一：本 job 对应的配方 id（超时/失败时标 failed，完成由 tracker 对账回填） */
  recipeId?: string
  /** 单回合多批交付时继续落位的锚点（首张交付后占位卡已移除） */
  anchorX?: number
  anchorY?: number
  /** 已落位交付数：>0 时回合结束不再补「纯文字」便签 */
  placedCount?: number
  /** 本轮已落位的全部节点（跨多批交付累积，供拓扑串联传给下游节点） */
  createdNodes?: CanvasNode[]
  /** 源生图节点是否开启全景模式：结果图自动继承 panorama: true */
  panorama?: boolean
}
export type CanvasJobFinishedPayload = {
  ok: boolean
  createdNodes: CanvasNode[]
  sourceIds: string[]
}
/** 节点任务迟迟没有进入 running 时移除占位卡（与 CanvasBoard AI 栏同一口径） */
const NODE_RUN_START_TIMEOUT_MS = 120_000
export interface CanvasNodeRunDeps {
  onRunAiPrompt?: (
    prompt: string,
    attachments: AgentAttachment[]
  ) => Promise<{ ok: boolean; error?: string }>
  nodesRef: React.MutableRefObject<CanvasNode[]>
  edgesRef: React.MutableRefObject<CanvasEdge[]>
  applyGraph: (nextNodes: CanvasNode[], nextEdges?: CanvasEdge[]) => void
  pushHistory: () => void
  pendingAiJobRef: React.MutableRefObject<CanvasPendingAiJob | null>
  /** 当前选中节点集合（拓扑串联起点） */
  selectionRef: React.MutableRefObject<Set<string>>
  deliverables: Array<{ path: string }>
  setNotice: (v: string | null) => void
  setSelection: (s: Set<string>) => void
  /** 新节点放置点（视口中心的世界坐标），由 CanvasBoard 用 clientToWorld 提供 */
  placeCenter: () => { x: number; y: number }
  /** 当前任务 id（配方登记与对账用） */
  activeTaskId?: string | null
  /** 画布当前是否可见 + 磁盘异步加载是否已落地（防 StrictMode 双写与 load 覆盖） */
  active?: boolean
  boardLoaded?: boolean
  /** usePendingAiJob 回合终态回调 ref：驱动拓扑串联下一步 */
  onJobFinishedRef?: React.MutableRefObject<((res: CanvasJobFinishedPayload) => void) | null>
  onClearBoardStartTimer?: () => void
}
export function useCanvasNodeRun(deps: CanvasNodeRunDeps): {
  runActionNode: (node: CanvasNode) => Promise<boolean>
  addActionNode: (type: 'generate' | 'agent' | 'videoGen') => void
  updateNodeData: (id: string, patch: Partial<CanvasNode>) => void
  reuseRecipe: (recipe: ImageRecipe) => Promise<string>
  /** 从当前选中节点起，按拓扑顺序依次运行下游动作节点 */
  runSelectedWorkflow: () => void
  /** 停止当前生成中占位卡（停任务 + 清定时器 + 标配方失败 + 清空拓扑队列 + 移除占位卡） */
  stopGeneratingNode: (placeholderId: string) => void
} {
  const {
    onRunAiPrompt,
    nodesRef,
    edgesRef,
    applyGraph,
    pushHistory,
    pendingAiJobRef,
    selectionRef,
    deliverables,
    setNotice,
    setSelection,
    placeCenter,
    activeTaskId,
    active = true,
    boardLoaded = true,
    onJobFinishedRef,
    onClearBoardStartTimer
  } = deps
  // 用 ref 持有最新 deliverables，避免拓扑串联异步步骤捕获点击时的旧快照
  const deliverablesRef = useRef(deliverables)
  deliverablesRef.current = deliverables
  const workflowQueueRef = useRef<string[]>([])
  const workflowTotalRef = useRef(0)
  // 外部页面（校准台等）送入的资产：仅在画布可见且异步 load 落地后原子消费（立即置 null 防 StrictMode 双写）
  const hasPendingAsset = useWorkspaceStore((s) => Boolean(s.pendingCanvasAsset))
  const startTimerRef = useRef<number | null>(null)
  // 卸载时清掉「节点任务未启动」的 120s 定时器
  useEffect(
    () => () => {
      if (startTimerRef.current) window.clearTimeout(startTimerRef.current)
    },
    []
  )
  useEffect(() => {
    if (!active || !boardLoaded || !hasPendingAsset) return
    const asset = useWorkspaceStore.getState().pendingCanvasAsset
    if (!asset) return
    useWorkspaceStore.getState().setPendingCanvasAsset(null)
    const center = placeCenter()
    const node = createNodeFromPath(
      asset.path,
      asset.name,
      center.x - 140,
      center.y - 100,
      nextZ(nodesRef.current)
    )
    pushHistory()
    applyGraph([...nodesRef.current, node])
    setSelection(new Set([node.id]))
  }, [
    active,
    boardLoaded,
    hasPendingAsset,
    applyGraph,
    nodesRef,
    pushHistory,
    placeCenter,
    setSelection
  ])
  const updateNodeData = useCallback(
    (id: string, patch: Partial<CanvasNode>): void => {
      applyGraph(nodesRef.current.map((n) => (n.id === id ? { ...n, ...patch } : n)))
    },
    [applyGraph, nodesRef]
  )
  const addActionNode = useCallback(
    (type: 'generate' | 'agent' | 'videoGen'): void => {
      const center = placeCenter()
      const size = defaultNodeSize(type)
      const pos = findFreeNodePlacement(nodesRef.current, size, center)
      const node = createActionNode(type, pos.x, pos.y, nextZ(nodesRef.current))
      pushHistory()
      applyGraph([...nodesRef.current, node])
      setSelection(new Set([node.id]))
    },
    [applyGraph, nodesRef, placeCenter, pushHistory, setSelection]
  )
  const runActionNode = useCallback(
    async (node: CanvasNode): Promise<boolean> => {
      if (!onRunAiPrompt) {
        setNotice('当前环境不支持画布内直接运行')
        return false
      }
      if (pendingAiJobRef.current) {
        setNotice('已有画布 AI 任务在执行，等它完成后再运行节点')
        return false
      }
      const all = nodesRef.current
      const refs = referenceAttachments(all, edgesRef.current, node.id)
      const refIds = incomingSourceNodes(all, edgesRef.current, node.id)
        .filter((n) => n.type === 'image' || Boolean(n.compare))
        .map((n) => n.id)
      let text: string
      if (node.type === 'generate') {
        if (!(node.prompt ?? '').trim()) {
          setNotice('先在生图节点里填写提示词')
          return false
        }
        text = buildGeneratePrompt(node, refs.length)
      } else if (node.type === 'videoGen') {
        if (!(node.prompt ?? '').trim()) {
          setNotice('先在视频节点里填写视频描述（画面与镜头运动）')
          return false
        }
        text = buildVideoTaskText(node, refs)
      } else if (node.type === 'agent') {
        if (!(node.goal ?? '').trim()) {
          setNotice('先在建模节点里填写目标')
          return false
        }
        text = buildAgentTaskText(node, refs)
      } else {
        return false
      }
      const sourceIds = [node.id, ...refIds]
      const placeholderId = newNodeId()
      const placeholder: CanvasNode = {
        id: placeholderId,
        type: 'image',
        status: 'generating',
        x: node.x + node.w + 96,
        y: node.y,
        w: 280,
        h: 200,
        z: nextZ(all),
        title: 'AI 生成中…',
        aiPrompt: text,
        sourceNodeIds: sourceIds,
        createdAt: Date.now()
      }
      const tempEdges: CanvasEdge[] = sourceIds.map((src) => ({
        id: newEdgeId(),
        from: src,
        to: placeholderId,
        kind: 'ai',
        label: '生成中'
      }))
      pendingAiJobRef.current = {
        placeholderId,
        sourceIds,
        prompt: text,
        baselinePaths: new Set(deliverablesRef.current.map((d) => d.path)),
        sawRunning: false,
        startedAt: Date.now(),
        panorama: Boolean(node.panorama) || hasPanoramaSegment(text)
      }
      applyGraph([...all, placeholder], [...edgesRef.current, ...tempEdges])
      setSelection(new Set([placeholderId]))
      if (startTimerRef.current) window.clearTimeout(startTimerRef.current)
      startTimerRef.current = window.setTimeout(() => {
        startTimerRef.current = null
        if (startTimerRef.current) {
          window.clearTimeout(startTimerRef.current)
          startTimerRef.current = null
        }
        const job = pendingAiJobRef.current
        if (!job || job.placeholderId !== placeholderId || job.sawRunning) return
        if (job.recipeId) markRecipeFailed(job.recipeId)
        workflowQueueRef.current = []
        workflowTotalRef.current = 0
        pendingAiJobRef.current = null
        applyGraph(
          nodesRef.current.filter((n) => n.id !== placeholderId),
          edgesRef.current.filter((e) => e.to !== placeholderId)
        )
        setNotice('AI 任务没有启动，已移除占位卡；请回到对话检查模型或登录状态')
      }, NODE_RUN_START_TIMEOUT_MS)
      let res: { ok: boolean; error?: string }
      try {
        res = await onRunAiPrompt(text, refs)
      } catch (err) {
        if (startTimerRef.current) {
          window.clearTimeout(startTimerRef.current)
          startTimerRef.current = null
        }
        pendingAiJobRef.current = null
        applyGraph(
          nodesRef.current.filter((n) => n.id !== placeholderId),
          edgesRef.current.filter((e) => e.to !== placeholderId && e.from !== placeholderId)
        )
        workflowQueueRef.current = []
        workflowTotalRef.current = 0
        setNotice(`AI 任务启动失败：${err instanceof Error ? err.message : String(err)}`)
        return false
      }
      if (!res.ok) {
        if (startTimerRef.current) {
          window.clearTimeout(startTimerRef.current)
          startTimerRef.current = null
        }
        pendingAiJobRef.current = null
        applyGraph(
          nodesRef.current.filter((n) => n.id !== placeholderId),
          edgesRef.current.filter((e) => e.to !== placeholderId)
        )
        setNotice(res.error || 'AI 任务启动失败，请检查模型配置')
        if (workflowQueueRef.current.length > 0) {
          workflowQueueRef.current = []
          workflowTotalRef.current = 0
        }
        return false
      } else if (node.type === 'generate') {
        // 功能一：生图节点发起成功 → 登记配方；完成/失败由 tracker 按回合对账回填
        ensureRecipeTracker()
        const taskId = activeTaskId ?? undefined
        const turns = taskId ? (useWorkspaceStore.getState().slices[taskId]?.turns ?? []) : []
        const userTurn = [...turns]
          .reverse()
          .find((t) => t.role === 'user' && t.text === text)
        const recipe = registerRecipe({
          createdAt: Date.now(),
          source: 'canvas',
          taskId,
          userTurnId: userTurn?.id,
          nodeId: node.id,
          prompt: text,
          templateName: node.templateName,
          refPaths: refs.filter((a) => a.kind === 'image').map((a) => a.path)
        })
        const job = pendingAiJobRef.current
        if (job && job.placeholderId === placeholderId) job.recipeId = recipe.id
      }
      return true
    },
    [
      activeTaskId,
      applyGraph,
      edgesRef,
      nodesRef,
      onRunAiPrompt,
      pendingAiJobRef,
      setNotice,
      setSelection
    ]
  )
  const switchChannel = useRecipeChannelSwitch()
  // 回合终态回调：成功则把新落位图片接入下游并推进队列；失败/中止立即清空队列
  if (onJobFinishedRef) {
    onJobFinishedRef.current = (res: CanvasJobFinishedPayload) => {
      // 非工作流回合（普通 AI 栏/局部修图）没有队列，不参与串联推进
      if (workflowTotalRef.current === 0) return
      const queue = workflowQueueRef.current
      if (!res.ok) {
        workflowQueueRef.current = []
        workflowTotalRef.current = 0
        setNotice('画布工作流已中止')
        return
      }
      // 最后一步完成：队列已空，收尾并提示总数
      if (queue.length === 0) {
        const total = workflowTotalRef.current
        workflowTotalRef.current = 0
        setNotice(`已按拓扑顺序运行 ${total} 个节点`)
        return
      }
      const nextId = queue.shift()!
      if (res.createdNodes.length > 0) {
        // 把本步成图连到下一步动作节点作为参考图（去重，避免重复画上游边）
        const existing = new Set(edgesRef.current.map((e) => `${e.from}->${e.to}`))
        const extra: CanvasEdge[] = []
        for (const out of res.createdNodes) {
          if (existing.has(`${out.id}->${nextId}`)) continue
          extra.push({ id: newEdgeId(), from: out.id, to: nextId, kind: 'ai', label: '工作流' })
        }
        applyGraph(nodesRef.current, [...edgesRef.current, ...extra])
      }
      const nextNode = nodesRef.current.find((n) => n.id === nextId)
      if (nextNode) {
        void runActionNode(nextNode).then((ok) => {
          if (!ok) {
            workflowQueueRef.current = []
            workflowTotalRef.current = 0
          }
        })
      } else {
        workflowQueueRef.current = []
        workflowTotalRef.current = 0
        setNotice('画布工作流中止：下一个节点已不存在')
      }
    }
  }
  const runSelectedWorkflow = useCallback((): void => {
    if (
      workflowQueueRef.current.length > 0 ||
      workflowTotalRef.current > 0 ||
      pendingAiJobRef.current
    ) {
      setNotice('已有画布工作流或 AI 任务在执行')
      return
    }
    const first = nodesRef.current.find(
      (n) => selectionRef.current.has(n.id) && ['generate', 'agent', 'videoGen'].includes(n.type)
    )
    if (!first) {
      setNotice('先选中一个生图/建模/视频节点')
      return
    }
    const ids = topologicalRunOrder(nodesRef.current, edgesRef.current, first.id)
    if (ids.length === 0) {
      setNotice('未找到可运行的下游动作节点')
      return
    }
    const started = ids.shift()!
    workflowQueueRef.current = ids
    workflowTotalRef.current = ids.length + 1
    const node = nodesRef.current.find((n) => n.id === started)
    if (node) {
      void runActionNode(node).then((ok) => {
        if (!ok) {
          workflowQueueRef.current = []
          workflowTotalRef.current = 0
        }
      })
    } else {
      workflowQueueRef.current = []
      workflowTotalRef.current = 0
    }
  }, [nodesRef, edgesRef, selectionRef, runActionNode, applyGraph, setNotice])
  const stopGeneratingNode = useCallback(
    (placeholderId: string): void => {
      const job = pendingAiJobRef.current
      if (!job || job.placeholderId !== placeholderId) return
      if (job.recipeId) markRecipeFailed(job.recipeId)
      workflowQueueRef.current = []
      workflowTotalRef.current = 0
      if (startTimerRef.current) {
        window.clearTimeout(startTimerRef.current)
        startTimerRef.current = null
      }
      onClearBoardStartTimer?.()
      pendingAiJobRef.current = null
      applyGraph(
        nodesRef.current.filter((n) => n.id !== placeholderId),
        edgesRef.current.filter((e) => e.to !== placeholderId && e.from !== placeholderId)
      )
      activeTaskId && void useWorkspaceStore.getState().stopTask(activeTaskId)
      setNotice('已停止画布生成任务')
    },
    [pendingAiJobRef, nodesRef, edgesRef, applyGraph, activeTaskId, onClearBoardStartTimer, setNotice]
  )
  /** 一键同款（画布侧）：按配方新建生图节点并回填提示词/模版，参考图仍存在时自动连线 */
  const reuseRecipe = useCallback(
    async (recipe: ImageRecipe): Promise<string> => {
      const plan = buildReusePlan(recipe)
      const center = placeCenter()
      const all = nodesRef.current
      const node = createActionNode(
        'generate',
        center.x - 132,
        center.y - 106,
        nextZ(all)
      )
      node.prompt = plan.promptText
      if (plan.templateName) node.templateName = plan.templateName
      const byPath = new Map(
        all.filter((n) => n.type === 'image' && n.path).map((n) => [n.path!, n])
      )
      const existing = new Set(plan.refPaths.filter((p) => byPath.has(p)))
      const { attach, missing } = splitExistingRefs(plan.refPaths, existing)
      const newEdges: CanvasEdge[] = attach.map((p) => ({
        id: newEdgeId(),
        from: byPath.get(p)!.id,
        to: node.id,
        kind: 'manual' as const
      }))
      pushHistory()
      applyGraph([...all, node], [...edgesRef.current, ...newEdges])
      setSelection(new Set([node.id]))
      const notes: string[] = ['已按配方新建生图节点（未自动运行）']
      const channelNote = await switchChannel(recipe)
      if (channelNote) notes.push(channelNote)
      if (attach.length > 0) notes.push(`已连入 ${attach.length} 张参考图`)
      if (missing.length > 0) {
        notes.push(`参考图不在当前画布上 ${missing.length} 张，未连入：${missing.join('；')}`)
      }
      return notes.join('；')
    },
    [applyGraph, edgesRef, nodesRef, placeCenter, pushHistory, setSelection, switchChannel]
  )
  return {
    runActionNode,
    addActionNode,
    updateNodeData,
    reuseRecipe,
    runSelectedWorkflow,
    stopGeneratingNode
  }
}
/** generate / agent 节点卡片：头部（类型+标题）+ 文本域 + 底部（参考图计数 + 运行按钮） */
export const CanvasActionNodeCard: React.FC<{
  node: CanvasNode
  refCount: number
  /** 连入本节点的参考图附件（识别参数用；用户自己连入的图片） */
  refImages?: AgentAttachment[]
  updateNodeData: (id: string, patch: Partial<CanvasNode>) => void
  onRunNode: (node: CanvasNode) => void
  pushHistory: () => void
}> = ({ node, refCount, refImages, updateNodeData, onRunNode, pushHistory }) => {
  const isGenerate = node.type === 'generate'
  const isVideo = node.type === 'videoGen'
  const bindChannel = useTemplateChannelBinding()
  const [toolNotice, setToolNotice] = useState<string | null>(null)
  return (
    <div className="w-full h-full rounded-card border border-brand-border bg-surface flex flex-col overflow-hidden shadow-2xs">
      <div className="h-7 shrink-0 px-2.5 flex items-center gap-1.5 text-xs font-medium border-b border-line bg-brand-soft/50 text-brand-deep">
        {isGenerate ? (
          <Sparkles className="w-3 h-3 shrink-0" />
        ) : isVideo ? (
          <Clapperboard className="w-3 h-3 shrink-0" />
        ) : (
          <Box className="w-3 h-3 shrink-0" />
        )}
        <span className="truncate">
          {node.title || (isGenerate ? '生图节点' : isVideo ? '视频节点' : '建模节点')}
        </span>
      </div>
      {isGenerate || isVideo ? (
        <textarea
          value={node.prompt ?? ''}
          readOnly={Boolean(node.locked)}
          onPointerDown={(event) => event.stopPropagation()}
          onFocus={() => pushHistory()}
          onChange={(event) => updateNodeData(node.id, { prompt: event.target.value })}
          placeholder={
            isVideo
              ? '写清画面内容与镜头运动；把一张图连到本节点左侧作首帧（图生视频）…'
              : '写清画面、材质、光影；把参考图连到本节点左侧即可垫图…'
          }
          className="flex-1 resize-none bg-transparent outline-none text-xs text-ink p-2.5 leading-relaxed"
        />
      ) : (
        <>
          <textarea
            value={node.goal ?? ''}
            readOnly={Boolean(node.locked)}
            onPointerDown={(event) => event.stopPropagation()}
            onFocus={() => pushHistory()}
            onChange={(event) => updateNodeData(node.id, { goal: event.target.value })}
            placeholder="建模目标：造型、尺度、宿主（SketchUp / Blender）…"
            className="flex-1 resize-none bg-transparent outline-none text-xs text-ink p-2.5 leading-relaxed"
          />
          <div
            className="shrink-0 px-2.5 pb-1 flex items-center gap-1.5 text-[11px] text-muted-ink"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <span>步数上限</span>
            <input
              type="number"
              min={1}
              max={200}
              value={node.maxSteps ?? 40}
              onFocus={() => pushHistory()}
              onChange={(event) => {
                const v = Math.max(1, Math.min(200, Math.floor(Number(event.target.value) || 40)))
                updateNodeData(node.id, { maxSteps: v })
              }}
              className="w-14 px-1.5 py-0.5 rounded-chip border border-line bg-surface text-xs text-ink outline-none"
            />
          </div>
        </>
      )}
      {isGenerate && (
        <div
          className="shrink-0 px-2.5 py-1.5 border-t border-line flex items-center gap-1.5 flex-wrap"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <TemplatePickerButton
            label="模版"
            onPick={(t) => {
              updateNodeData(node.id, { prompt: t.prompt, templateName: t.name })
              void bindChannel(t).then(setToolNotice)
            }}
          />
          <RenderParamsButton
            label="渲染器"
            selection={node.renderSelection ?? emptyRenderSelection()}
            onConfirm={(sel) => updateNodeData(node.id, { renderSelection: sel })}
            refImages={(refImages ?? [])
              .filter((a) => a.kind === 'image')
              .map((a) => ({ path: a.path, name: a.name }))}
          />
          <button
            type="button"
            onClick={() => updateNodeData(node.id, { panorama: !node.panorama })}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-chip border text-xs cursor-pointer ${
              node.panorama
                ? 'border-brand bg-brand-soft text-brand-deep'
                : 'border-line bg-surface text-secondary-ink hover:bg-surface-hover'
            }`}
            title="全景模式：附加等距圆柱投影 2:1 约束段，生成后可在结果图上打开全景预览"
          >
            全景{node.panorama ? ' · 开' : ''}
          </button>
          {node.renderSelection && countRenderSelection(node.renderSelection) > 0 && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-chip bg-brand-soft text-brand-deep text-[11px] max-w-full">
              <span className="truncate" title={composeRenderParams(node.renderSelection)}>
                {composeRenderParams(node.renderSelection)}
              </span>
              <button
                type="button"
                onClick={() => updateNodeData(node.id, { renderSelection: undefined })}
                className="hover:text-ink cursor-pointer shrink-0"
                title="清空渲染参数"
              >
                ×
              </button>
            </span>
          )}
          {toolNotice && (
            <span className="text-[11px] text-brand-deep truncate">{toolNotice}</span>
          )}
        </div>
      )}
      <div
        className="shrink-0 px-2.5 py-1.5 border-t border-line flex items-center justify-between gap-2"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <span className="text-[11px] text-subtle-ink">
          {isVideo
            ? refCount > 0
              ? `已连入 ${refCount} 张图（首张作首帧）`
              : '未连入首帧图（文生视频）'
            : refCount > 0
              ? `已连入 ${refCount} 张参考图`
              : '未连入参考图'}
        </span>
        <button
          type="button"
          onClick={() => onRunNode(node)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-chip bg-brand text-white text-xs font-medium hover:bg-brand-hover transition-colors cursor-pointer"
        >
          <Play className="w-3 h-3" />
          运行
        </button>
      </div>
    </div>
  )
}
/** 画布 AI 任务收尾 effect：有新交付就落位连线，纯文字回合转便签；超时补检防任务锁残留。 */
export function usePendingAiJob(deps: {
  pendingAiJobRef: React.MutableRefObject<CanvasPendingAiJob | null>
  running: boolean
  deliverables: Array<Deliverable & { turnNumber: number }>
  activeTaskId: string | null
  nodesRef: React.MutableRefObject<CanvasNode[]>
  edgesRef: React.MutableRefObject<CanvasEdge[]>
  applyGraph: (nextNodes: CanvasNode[], nextEdges?: CanvasEdge[]) => void
  pushHistory: () => void
  setSelection: (s: Set<string>) => void
  setNotice: (v: string | null) => void
  onFinished?: (res: CanvasJobFinishedPayload) => void
}): void {
  const {
    pendingAiJobRef, running, deliverables, activeTaskId, nodesRef, edgesRef,
    applyGraph, pushHistory, setSelection, setNotice, onFinished
  } = deps
  const [jobTick, setJobTick] = useState(0)
  useEffect(() => {
    const job = pendingAiJobRef.current
    if (!job) return
    if (running) {
      job.sawRunning = true
    }
    const freshDeliverables = deliverables.filter((d) => !job.baselinePaths.has(d.path))
    if (freshDeliverables.length > 0 && (!running || freshDeliverables.some((d) => isImagePath(d.path)))) {
      const placeholder = nodesRef.current.find((n) => n.id === job.placeholderId)
      const anchorX = job.anchorX ?? placeholder?.x ?? 420
      const anchorY = job.anchorY ?? placeholder?.y ?? 120
      const withoutPlaceholder = nodesRef.current.filter((n) => n.id !== job.placeholderId)
      const startZ = nextZ(withoutPlaceholder)
      const created: CanvasNode[] = freshDeliverables.map((item, idx) => {
        const node = createNodeFromPath(
          item.path,
          item.title || baseName(item.path),
          anchorX,
          anchorY + idx * 244,
          startZ + idx,
          {
            taskId: activeTaskId ?? undefined,
            turnNumber: item.turnNumber,
            aiPrompt: job.prompt,
            sourceNodeIds: job.sourceIds
          }
        )
        if (job.panorama && isImagePath(item.path)) node.panorama = true
        return node
      })
      // 已落位路径登记进 baseline：同一回合后续交付继续复用本 job 落位，
      // 不能首张交付就释放 job，否则多图/审图重出的后续成图全部丢失
      for (const item of freshDeliverables) job.baselinePaths.add(item.path)
      job.placedCount = (job.placedCount ?? 0) + created.length
      job.createdNodes = [...(job.createdNodes ?? []), ...created]
      // 占位卡已移除时，下一批交付从本批末尾继续往下排
      job.anchorX = anchorX
      job.anchorY = anchorY + created.length * 244
      const remainingEdges = edgesRef.current.filter((e) => e.to !== job.placeholderId)
      const label = job.prompt.length > 10 ? `${job.prompt.slice(0, 10)}…` : job.prompt
      const newEdges: CanvasEdge[] = []
      for (const outNode of created) {
        for (const srcId of job.sourceIds) {
          newEdges.push({
            id: newEdgeId(),
            from: srcId,
            to: outNode.id,
            kind: 'ai',
            label
          })
        }
      }
      pushHistory()
      applyGraph([...withoutPlaceholder, ...created], [...remainingEdges, ...newEdges])
      setSelection(new Set(created.map((n) => n.id)))
      setNotice(`AI 已生成 ${created.length} 项成果并落位连线`)
      // 回合仍在跑：保留 job 等后续交付；已结束则收尾并通知工作流队列
      if (!running) {
        const finished = { ok: job.placedCount > 0 || created.length > 0, createdNodes: job.createdNodes ?? created, sourceIds: job.sourceIds }
        pendingAiJobRef.current = null
        onFinished?.(finished)
      }
      return
    }
    // 纯文字回合：占位卡转石墨青结论便签（含 800ms 防抖窗口内快速结束的补检）
    if (!running && job.sawRunning) {
      const remain = 800 - (Date.now() - job.startedAt)
      if (remain > 0) {
        const timer = window.setTimeout(() => setJobTick((v) => v + 1), remain + 50)
        return () => window.clearTimeout(timer)
      }
      const placeholder = nodesRef.current.find((n) => n.id === job.placeholderId)
      // 外部停止 / 模型报错的回合不能生成「AI 回复已完成」假便签，直接清占位卡并标配方失败
      const latestAssistant = activeTaskId
        ? [...(useWorkspaceStore.getState().slices[activeTaskId]?.turns ?? [])]
            .reverse()
            .find((t) => t.role === 'assistant')
        : undefined
      const failedTurn =
        latestAssistant?.role === 'assistant' &&
        (latestAssistant.status === 'aborted' || latestAssistant.status === 'error')
      if (failedTurn) {
        if (job.recipeId) markRecipeFailed(job.recipeId)
        applyGraph(
          nodesRef.current.filter((n) => n.id !== job.placeholderId),
          edgesRef.current.filter((e) => e.to !== job.placeholderId && e.from !== job.placeholderId)
        )
        const finished = { ok: false, createdNodes: [], sourceIds: job.sourceIds }
        pendingAiJobRef.current = null
        onFinished?.(finished)
        return
      }
      // 已有成图落位时不再补便签，只收尾
      if (placeholder && (job.placedCount ?? 0) === 0) {
        const noteNode: CanvasNode = {
          id: newNodeId(),
          type: 'note',
          tone: 'teal',
          x: placeholder.x,
          y: placeholder.y,
          w: 280,
          h: 156,
          z: placeholder.z,
          title: 'AI 回复已完成',
          note: `指令：${job.prompt}\n\n本轮输出为文字/方案说明，请点击右上角「返回」在对话中查看完整内容。`,
          aiPrompt: job.prompt,
          sourceNodeIds: job.sourceIds,
          taskId: activeTaskId ?? undefined,
          createdAt: Date.now()
        }
        const remEdges = edgesRef.current.filter((e) => e.to !== job.placeholderId)
        const mappedEdges: CanvasEdge[] = job.sourceIds.map((srcId) => ({
          id: newEdgeId(),
          from: srcId,
          to: noteNode.id,
          kind: 'ai',
          label: 'AI 说明'
        }))
        applyGraph(
          [...nodesRef.current.filter((n) => n.id !== job.placeholderId), noteNode],
          [...remEdges, ...mappedEdges]
        )
        setSelection(new Set([noteNode.id]))
      }
      const placed = job.createdNodes ?? []
      const finished = {
        ok: (job.placedCount ?? 0) > 0,
        createdNodes: placed,
        sourceIds: job.sourceIds
      }
      pendingAiJobRef.current = null
      onFinished?.(finished)
    }
  }, [activeTaskId, applyGraph, deliverables, pushHistory, running, jobTick, onFinished])
}
