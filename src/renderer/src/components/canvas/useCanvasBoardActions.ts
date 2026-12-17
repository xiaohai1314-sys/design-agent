import React, { useCallback } from 'react'
import type { AgentAttachment, Deliverable } from '@shared/protocol'
import {
  baseName,
  createNodeFromPath,
  getNodesBoundingBox,
  newEdgeId,
  newNodeId,
  nextZ,
  toAttachment,
  type CanvasEdge,
  type CanvasNode,
} from './canvasModel'
import { renderCanvasToHiResPng } from './canvasExport'
import type { CanvasPendingAiJob } from './CanvasActionNodes'
import { isDirectImageBusy } from './canvasDirectImage'

const AI_JOB_START_TIMEOUT_MS = 120_000

interface CanvasBoardActionsParams {
  activeTaskId: string | null
  activeTaskTitle?: string
  deliverables: Array<Deliverable & { turnNumber: number }>
  nodesRef: { current: CanvasNode[] }
  edgesRef: { current: CanvasEdge[] }
  selectionRef: { current: Set<string> }
  applyGraph: (nextNodes: CanvasNode[], nextEdges?: CanvasEdge[]) => void
  pushHistory: () => void
  setSelection: React.Dispatch<React.SetStateAction<Set<string>>>
  setNotice: React.Dispatch<React.SetStateAction<string | null>>
  selectedNodes: CanvasNode[]
  onSendToComposer: (items: AgentAttachment[]) => void
  onRunAiPrompt?: (
    prompt: string,
    attachments: AgentAttachment[],
    opts?: { imageChannelId?: string }
  ) => Promise<{ ok: boolean; error?: string }>
  pendingAiJobRef: { current: CanvasPendingAiJob | null }
  aiStartTimerRef: { current: number | null }
  clientToWorld: (clientX: number, clientY: number) => { x: number; y: number }
  viewportRef: { current: HTMLDivElement | null }
  setExportMenuOpen: React.Dispatch<React.SetStateAction<boolean>>
  setExporting: React.Dispatch<React.SetStateAction<boolean>>
}

export function useCanvasBoardActions({
  activeTaskId,
  activeTaskTitle,
  deliverables,
  nodesRef,
  edgesRef,
  selectionRef,
  applyGraph,
  pushHistory,
  setSelection,
  setNotice,
  selectedNodes,
  onSendToComposer,
  onRunAiPrompt,
  pendingAiJobRef,
  aiStartTimerRef,
  clientToWorld,
  viewportRef,
  setExportMenuOpen,
  setExporting
}: CanvasBoardActionsParams) {
  const addFromTask = useCallback(() => {
    if (!activeTaskId) {
      setNotice('当前没有活动任务，先打开一个任务再添加')
      return
    }
    const existing = new Set(nodesRef.current.map((node) => node.path).filter(Boolean) as string[])
    const items = deliverables
      .filter((item) => !existing.has(item.path))
      .map((item) => ({ path: item.path, title: item.title, turnNumber: item.turnNumber }))
    if (items.length === 0) {
      setNotice('本任务的交付物都已经在画布上了')
      return
    }
    pushHistory()
    const bounds = getNodesBoundingBox(nodesRef.current)
    const baseX = bounds ? bounds.minX : 80
    const baseY = bounds ? bounds.maxY + 40 : 80
    const startZ = nextZ(nodesRef.current)
    const added = items.map((item, index) =>
      createNodeFromPath(
        item.path,
        item.title,
        baseX + (index % 4) * 304,
        baseY + Math.floor(index / 4) * 236,
        startZ + index,
        { taskId: activeTaskId, turnNumber: item.turnNumber }
      )
    )
    applyGraph([...nodesRef.current, ...added])
    setSelection(new Set(added.map((node) => node.id)))
    setNotice(`已添加 ${added.length} 个任务交付物`)
  }, [activeTaskId, applyGraph, deliverables, pushHistory])

  // 按真实宽高流式分行排列：分组框带着组内子节点整体平移，绝不重叠
  const autoLayout = useCallback(() => {
    const list = nodesRef.current
    if (list.length === 0) return
    pushHistory()
    const groupIds = new Set(list.filter((n) => n.type === 'group').map((n) => n.id))
    const topLevel = list
      .filter((n) => n.type === 'group' || !n.groupId || !groupIds.has(n.groupId))
      .sort((a, b) => a.createdAt - b.createdAt)

    const gap = 28
    const startX = 80
    const maxRowWidth = 1220
    let cursorX = startX
    let cursorY = 80
    let rowHeight = 0

    const deltaById = new Map<string, { dx: number; dy: number }>()
    for (const node of topLevel) {
      if (cursorX > startX && cursorX + node.w - startX > maxRowWidth) {
        cursorX = startX
        cursorY += rowHeight + gap
        rowHeight = 0
      }
      deltaById.set(node.id, { dx: cursorX - node.x, dy: cursorY - node.y })
      cursorX += node.w + gap
      rowHeight = Math.max(rowHeight, node.h)
    }

    applyGraph(
      list.map((node) => {
        const ownDelta = deltaById.get(node.id)
        if (ownDelta) return { ...node, x: node.x + ownDelta.dx, y: node.y + ownDelta.dy }
        const parentDelta = node.groupId ? deltaById.get(node.groupId) : undefined
        if (parentDelta) return { ...node, x: node.x + parentDelta.dx, y: node.y + parentDelta.dy }
        return node
      })
    )
  }, [applyGraph, pushHistory])

  const sendSelected = useCallback(() => {
    const items = selectedNodes
      .map((node) => toAttachment(node))
      .filter((item): item is AgentAttachment => Boolean(item))
    if (items.length === 0) {
      setNotice('先选中带图片或文件的节点')
      return
    }
    onSendToComposer(items)
  }, [onSendToComposer, selectedNodes])

  // 画布内原地 AI 创作：创建生成中骨架卡 + 虚线血缘连线 → 后台触发 Agent → 自动落位新图
  const clearAiStartTimer = useCallback(() => {
    if (aiStartTimerRef.current) {
      window.clearTimeout(aiStartTimerRef.current)
      aiStartTimerRef.current = null
    }
  }, [])
  const handleRunInCanvasAi = useCallback(
    async (prompt: string) => {
      if (!onRunAiPrompt) {
        setNotice('当前环境不支持画布内直接生成')
        return
      }
      // 与节点运行共用同一把并发锁：不能直接覆盖进行中的 job（含直连出图）
      if (pendingAiJobRef.current || isDirectImageBusy()) {
        setNotice('已有画布 AI 任务在执行，等它完成后再运行节点')
        return
      }
      const sourceNodes = nodesRef.current.filter(
        (n) => selectionRef.current.has(n.id) && (n.path || n.compare?.afterPath) && n.status !== 'generating'
      )
      const attachments = sourceNodes
        .map((n) => toAttachment(n))
        .filter((a): a is AgentAttachment => Boolean(a))

      const bounds = getNodesBoundingBox(sourceNodes)
      const rect = viewportRef.current?.getBoundingClientRect()
      const fallbackCenter = rect
        ? clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2)
        : { x: 240, y: 180 }

      const placeX = bounds ? bounds.maxX + 96 : fallbackCenter.x - 140
      const placeY = bounds ? bounds.minY : fallbackCenter.y - 100
      const placeholderId = newNodeId()
      const placeholder: CanvasNode = {
        id: placeholderId,
        type: 'image',
        status: 'generating',
        x: placeX,
        y: placeY,
        w: 280,
        h: 200,
        z: nextZ(nodesRef.current),
        title: 'AI 生成中…',
        aiPrompt: prompt,
        sourceNodeIds: sourceNodes.map((n) => n.id),
        createdAt: Date.now()
      }
      const tempEdges: CanvasEdge[] = sourceNodes.map((src) => ({
        id: newEdgeId(),
        from: src.id,
        to: placeholderId,
        kind: 'ai',
        label: '生成中'
      }))

      pendingAiJobRef.current = {
        placeholderId,
        sourceIds: sourceNodes.map((n) => n.id),
        prompt,
        baselinePaths: new Set(deliverables.map((d) => d.path)),
        sawRunning: false,
        startedAt: Date.now()
      }

      applyGraph([...nodesRef.current, placeholder], [...edgesRef.current, ...tempEdges])
      setSelection(new Set([placeholderId]))
      aiStartTimerRef.current = window.setTimeout(() => {
        const job = pendingAiJobRef.current
        if (!job || job.placeholderId !== placeholderId || job.sawRunning) return
        pendingAiJobRef.current = null
        applyGraph(
          nodesRef.current.filter((n) => n.id !== placeholderId),
          edgesRef.current.filter((e) => e.to !== placeholderId)
        )
        setNotice('AI 任务没有启动，已移除占位卡；请回到对话检查模型或登录状态')
      }, AI_JOB_START_TIMEOUT_MS)

      const res = await onRunAiPrompt(prompt, attachments)
      if (!res.ok) {
        clearAiStartTimer()
        pendingAiJobRef.current = null
        applyGraph(
          nodesRef.current.filter((n) => n.id !== placeholderId),
          edgesRef.current.filter((e) => e.to !== placeholderId)
        )
        setNotice(res.error || 'AI 生成启动失败，请检查模型配置')
      }
    },
    [applyGraph, clientToWorld, deliverables, onRunAiPrompt, clearAiStartTimer]
  )

  const makeCompare = useCallback(() => {
    const images = nodesRef.current.filter(
      (node) => selectionRef.current.has(node.id) && node.type === 'image' && node.path && !node.compare
    )
    if (images.length !== 2) {
      setNotice('选中两张图片才能生成交互式前后对比')
      return
    }
    pushHistory()
    const [before, after] = images.sort((a, b) => a.createdAt - b.createdAt)
    const ratio =
      after.naturalWidth && after.naturalHeight
        ? after.naturalWidth / after.naturalHeight
        : after.w / Math.max(1, after.h)
    const w = 480
    const h = Math.min(420, Math.max(220, Math.round(w / Math.max(0.6, Math.min(2.2, ratio)))))
    const node: CanvasNode = {
      id: newNodeId(),
      type: 'image',
      x: Math.min(before.x, after.x),
      y: Math.max(before.y + before.h, after.y + after.h) + 28,
      w,
      h,
      z: nextZ(nodesRef.current),
      title: '交互式前后对比',
      compare: {
        beforePath: before.path!,
        afterPath: after.path!,
        beforeTitle: before.title,
        afterTitle: after.title
      },
      createdAt: Date.now()
    }
    applyGraph([...nodesRef.current, node])
    setSelection(new Set([node.id]))
    setNotice('已生成拉幕对比卡，拖动中间圆柄可对比细节')
  }, [applyGraph, pushHistory])

  const exportHiResPng = useCallback(
    async (mode: 'all' | 'selection') => {
      setExportMenuOpen(false)
      const targetNodes =
        mode === 'selection'
          ? nodesRef.current.filter((n) => selectionRef.current.has(n.id))
          : nodesRef.current
      if (targetNodes.length === 0) {
        setNotice(mode === 'selection' ? '请先选中要导出的节点' : '画布为空，无法导出')
        return
      }
      setExporting(true)
      try {
        const targetIds = new Set(targetNodes.map((n) => n.id))
        const targetEdges = edgesRef.current.filter((e) => targetIds.has(e.from) && targetIds.has(e.to))
        const isDark = document.documentElement.classList.contains('dark')
        const rendered = await renderCanvasToHiResPng({
          nodes: targetNodes,
          edges: targetEdges,
          dark: isDark
        })
        if (!rendered.ok) {
          setNotice(rendered.error)
          return
        }
        const suffix = mode === 'selection' ? '_选区高清' : '_全画幅高清'
        const result = await window.designAgent.canvas.savePngData({
          dataUrl: rendered.dataUrl,
          suggestedName: `${activeTaskTitle || 'AI画布'}${suffix}.png`
        })
        if (result.ok && result.savedPath) {
          setNotice(`已导出高清图（${rendered.width}×${rendered.height}）：${baseName(result.savedPath)}`)
        } else if (!result.canceled) {
          setNotice(result.error || '导出失败')
        }
      } finally {
        setExporting(false)
      }
    },
    [activeTaskTitle]
  )

  return {
    addFromTask,
    autoLayout,
    sendSelected,
    clearAiStartTimer,
    handleRunInCanvasAi,
    makeCompare,
    exportHiResPng
  }
}
