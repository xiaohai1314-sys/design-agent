import { useCallback, useEffect, useRef } from 'react'
import type { McpConnectorInfo } from '@shared/ipc'
import type { AgentAttachment, Deliverable } from '@shared/protocol'
import { newNodeId, type CanvasEdge, type CanvasNode } from './canvasModel'
import { findFreeNodePlacement } from './canvasPlacement'
import type { CanvasPendingAiJob } from './CanvasActionNodes'
import {
  VIEWPORT_CAPTURE_HOSTS,
  buildViewportCaptureTaskText,
  type ViewportCaptureHostId
} from '../../viewportCapture'

/** 与 CanvasBoard AI 栏同一口径：任务迟迟没进入 running 就撤占位卡 */
const CAPTURE_START_TIMEOUT_MS = 120_000

export interface CanvasCaptureDeps {
  pendingAiJobRef: React.MutableRefObject<CanvasPendingAiJob | null>
  nodesRef: React.MutableRefObject<CanvasNode[]>
  edgesRef: React.MutableRefObject<CanvasEdge[]>
  deliverables: Deliverable[]
  mcpConnectors?: McpConnectorInfo[]
  /** 当前任务回合是否运行中：有运行中的 AI 任务时不能占同一交付物监听槽 */
  running?: boolean
  applyGraph: (nextNodes: CanvasNode[], nextEdges?: CanvasEdge[]) => void
  pushHistory: () => void
  setNotice: (v: string | null) => void
  setSelection: (v: Set<string>) => void
  onRunAiPrompt?: (
    prompt: string,
    attachments: AgentAttachment[]
  ) => Promise<{ ok: boolean; error?: string }>
  /** 当前视口中心的世界坐标（占位卡落点） */
  getCenterWorld: () => { x: number; y: number }
}

/**
 * 视口截取（第 6 项）：渲染层没有 MCP 直连，取图走既有画布 AI 任务通道——
 * 放一张 generating 占位卡并登记 pendingAiJob，任务文本限定只能用宿主自己的
 * 视口工具取图、经 deliver 交付；成果落位/失败转便签由 usePendingAiJob 统一处理，
 * 与节点 AI 任务同一条链路。
 */
export function useCanvasCapture(deps: CanvasCaptureDeps): {
  runCapture: (hostId: ViewportCaptureHostId) => Promise<void>
} {
  const {
    pendingAiJobRef,
    nodesRef,
    edgesRef,
    deliverables,
    mcpConnectors,
    running,
    applyGraph,
    pushHistory,
    setNotice,
    setSelection,
    onRunAiPrompt,
    getCenterWorld
  } = deps
  const startTimerRef = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (startTimerRef.current) window.clearTimeout(startTimerRef.current)
    },
    []
  )

  const runCapture = useCallback(
    async (hostId: ViewportCaptureHostId) => {
      const host = VIEWPORT_CAPTURE_HOSTS.find((h) => h.id === hostId)
      if (!host) return
      if (!onRunAiPrompt) {
        setNotice('当前会话不支持画布 AI 任务，无法截取视口')
        return
      }
      if (pendingAiJobRef.current) {
        setNotice('已有画布 AI 任务进行中，请等它完成后再截取')
        return
      }
      if (running) {
        setNotice('当前对话已有任务运行中，请等它结束后再截取视口')
        return
      }
      const connector = mcpConnectors?.find((c) => c.name === host.connectorName)
      if (!connector?.enabled || !connector.hostRunning || !connector.available) {
        setNotice(`请先打开 ${host.label} 并在设置中启用「${host.connectorName}」连接器`)
        return
      }
      pushHistory()
      const text = buildViewportCaptureTaskText(hostId)
      const center = getCenterWorld()
      const placeholderId = newNodeId()
      const size = { w: 260, h: 180 }
      const pos = findFreeNodePlacement(nodesRef.current, size, center)
      const placeholder: CanvasNode = {
        id: placeholderId,
        type: 'generate',
        status: 'generating',
        x: pos.x,
        y: pos.y,
        w: size.w,
        h: size.h,
        z: nodesRef.current.reduce((m, n) => Math.max(m, n.z), 0) + 1,
        title: `视口截取 · ${host.label}`,
        prompt: text,
        createdAt: Date.now()
      }
      pendingAiJobRef.current = {
        placeholderId,
        sourceIds: [],
        prompt: text,
        baselinePaths: new Set(deliverables.map((d) => d.path)),
        sawRunning: false,
        startedAt: Date.now()
      }
      applyGraph([...nodesRef.current, placeholder], edgesRef.current)
      setSelection(new Set([placeholderId]))
      setNotice(`正在截取 ${host.label} 视口（${host.requirement}）…`)

      if (startTimerRef.current) window.clearTimeout(startTimerRef.current)
      startTimerRef.current = window.setTimeout(() => {
        startTimerRef.current = null
        const job = pendingAiJobRef.current
        if (!job || job.placeholderId !== placeholderId || job.sawRunning) return
        pendingAiJobRef.current = null
        applyGraph(
          nodesRef.current.filter((n) => n.id !== placeholderId),
          edgesRef.current
        )
        setNotice('截取任务没有启动，已移除占位卡；请回到对话检查模型或登录状态')
      }, CAPTURE_START_TIMEOUT_MS)

      const res = await onRunAiPrompt(text, [])
      if (!res.ok) {
        if (startTimerRef.current) {
          window.clearTimeout(startTimerRef.current)
          startTimerRef.current = null
        }
        if (pendingAiJobRef.current?.placeholderId === placeholderId) {
          pendingAiJobRef.current = null
        }
        applyGraph(
          nodesRef.current.filter((n) => n.id !== placeholderId),
          edgesRef.current
        )
        setNotice(res.error || '视口截取启动失败，请检查模型配置')
      }
    },
    [
      applyGraph,
      deliverables,
      edgesRef,
      getCenterWorld,
      mcpConnectors,
      running,
      nodesRef,
      onRunAiPrompt,
      pendingAiJobRef,
      pushHistory,
      setNotice,
      setSelection
    ]
  )

  return { runCapture }
}
