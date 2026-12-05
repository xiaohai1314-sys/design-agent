import React, { useCallback, useState } from 'react'
import { Box, Play, Sparkles } from 'lucide-react'
import type { AgentAttachment } from '@shared/protocol'
import { TemplatePickerButton, useTemplateChannelBinding } from '../PromptTemplatePicker'
import { RenderParamsButton } from '../RenderParamsPanel'
import {
  composeRenderParams,
  countRenderSelection,
  emptyRenderSelection
} from '../../renderParams'
import {
  buildAgentTaskText,
  buildGeneratePrompt,
  createActionNode,
  incomingSourceNodes,
  newEdgeId,
  newNodeId,
  nextZ,
  referenceAttachments,
  type CanvasEdge,
  type CanvasNode
} from './canvasModel'

/**
 * 画布可执行节点（借鉴 Co-Worker 画布的 generate / su-agent 节点，按本仓媒体板形态落地）：
 * - generate 生图节点：自带提示词，运行时收集连入的 image 节点作参考图；
 * - agent 建模节点：goal + 参考图 + 步数上限，运行时拼成一条建模任务文本。
 *
 * 运行通道不新造：两者都经 CanvasBoard 既有的 onRunAiPrompt（= 当前会话 sendMessage）
 * 发起任务，成果由 CanvasBoard 的交付物监听（pendingAiJob）落回画布并自动连线——
 * 与画布 AI 输入栏同一条链路。本文件只负责「按节点组装任务 + 放占位卡 + 登记 job」。
 */

/** 与 CanvasBoard 内 PendingAiJob 结构一致的 job 登记（完成落位由 CanvasBoard 的监听 effect 处理） */
export interface CanvasPendingAiJob {
  placeholderId: string
  sourceIds: string[]
  prompt: string
  baselinePaths: Set<string>
  sawRunning: boolean
  startedAt: number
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
  deliverables: Array<{ path: string }>
  setNotice: (v: string | null) => void
  setSelection: (s: Set<string>) => void
  /** 新节点放置点（视口中心的世界坐标），由 CanvasBoard 用 clientToWorld 提供 */
  placeCenter: () => { x: number; y: number }
}

export function useCanvasNodeRun(deps: CanvasNodeRunDeps): {
  runActionNode: (node: CanvasNode) => Promise<void>
  addActionNode: (type: 'generate' | 'agent') => void
  updateNodeData: (id: string, patch: Partial<CanvasNode>) => void
} {
  const {
    onRunAiPrompt,
    nodesRef,
    edgesRef,
    applyGraph,
    pushHistory,
    pendingAiJobRef,
    deliverables,
    setNotice,
    setSelection,
    placeCenter
  } = deps

  const updateNodeData = useCallback(
    (id: string, patch: Partial<CanvasNode>): void => {
      applyGraph(nodesRef.current.map((n) => (n.id === id ? { ...n, ...patch } : n)))
    },
    [applyGraph, nodesRef]
  )

  const addActionNode = useCallback(
    (type: 'generate' | 'agent'): void => {
      const center = placeCenter()
      const node = createActionNode(type, center.x - 132, center.y - 106, nextZ(nodesRef.current))
      pushHistory()
      applyGraph([...nodesRef.current, node])
      setSelection(new Set([node.id]))
    },
    [applyGraph, nodesRef, placeCenter, pushHistory, setSelection]
  )

  const runActionNode = useCallback(
    async (node: CanvasNode): Promise<void> => {
      if (!onRunAiPrompt) {
        setNotice('当前环境不支持画布内直接运行')
        return
      }
      if (pendingAiJobRef.current) {
        setNotice('已有画布 AI 任务在执行，等它完成后再运行节点')
        return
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
          return
        }
        text = buildGeneratePrompt(node, refs.length)
      } else if (node.type === 'agent') {
        if (!(node.goal ?? '').trim()) {
          setNotice('先在建模节点里填写目标')
          return
        }
        text = buildAgentTaskText(node, refs)
      } else {
        return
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
        baselinePaths: new Set(deliverables.map((d) => d.path)),
        sawRunning: false,
        startedAt: Date.now()
      }
      applyGraph([...all, placeholder], [...edgesRef.current, ...tempEdges])
      setSelection(new Set([placeholderId]))

      window.setTimeout(() => {
        const job = pendingAiJobRef.current
        if (!job || job.placeholderId !== placeholderId || job.sawRunning) return
        pendingAiJobRef.current = null
        applyGraph(
          nodesRef.current.filter((n) => n.id !== placeholderId),
          edgesRef.current.filter((e) => e.to !== placeholderId)
        )
        setNotice('AI 任务没有启动，已移除占位卡；请回到对话检查模型或登录状态')
      }, NODE_RUN_START_TIMEOUT_MS)

      const res = await onRunAiPrompt(text, refs)
      if (!res.ok) {
        pendingAiJobRef.current = null
        applyGraph(
          nodesRef.current.filter((n) => n.id !== placeholderId),
          edgesRef.current.filter((e) => e.to !== placeholderId)
        )
        setNotice(res.error || 'AI 任务启动失败，请检查模型配置')
      }
    },
    [
      applyGraph,
      deliverables,
      edgesRef,
      nodesRef,
      onRunAiPrompt,
      pendingAiJobRef,
      setNotice,
      setSelection
    ]
  )

  return { runActionNode, addActionNode, updateNodeData }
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
  const bindChannel = useTemplateChannelBinding()
  const [toolNotice, setToolNotice] = useState<string | null>(null)
  return (
    <div className="w-full h-full rounded-card border border-brand-border bg-surface flex flex-col overflow-hidden shadow-2xs">
      <div className="h-7 shrink-0 px-2.5 flex items-center gap-1.5 text-xs font-medium border-b border-line bg-brand-soft/50 text-brand-deep">
        {isGenerate ? <Sparkles className="w-3 h-3 shrink-0" /> : <Box className="w-3 h-3 shrink-0" />}
        <span className="truncate">{node.title || (isGenerate ? '生图节点' : '建模节点')}</span>
      </div>
      {isGenerate ? (
        <textarea
          value={node.prompt ?? ''}
          readOnly={Boolean(node.locked)}
          onPointerDown={(event) => event.stopPropagation()}
          onFocus={() => pushHistory()}
          onChange={(event) => updateNodeData(node.id, { prompt: event.target.value })}
          placeholder="写清画面、材质、光影；把参考图连到本节点左侧即可垫图…"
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
              updateNodeData(node.id, { prompt: t.prompt })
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
          {refCount > 0 ? `已连入 ${refCount} 张参考图` : '未连入参考图'}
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
