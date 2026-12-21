import type React from 'react'
import type { CanvasEdge, CanvasNode } from './canvasModel'
import { createNodeFromPath, newEdgeId, newNodeId, nextZ } from './canvasModel'
import { PANORAMA_SEGMENT_TEXT } from '../../panorama'
import { composeRenderParams } from '../../renderParams'
import { confirmInApp } from './canvasConfirm'
import { mergeDirectImageProgress } from './canvasDirectImageProgress'
import { markRecipeDone, registerRecipe } from '../../imageRecipeTracker'
import {
  clampBlendOpacity,
  clampChannelStrength,
  clampStoryboardShots,
  generateModeMeta,
  hasStyleTransferInput,
  modeMinRefs,
  normalizeAngles,
  normalizeBlendMode,
  normalizeChannelMode,
  normalizeGenerateMode,
  normalizePlanPalette,
  stylePresetById
} from '@shared/imageTaskPresets'

/**
 * 画布生图节点「直连出图」：无参考图的 generate 节点不经自然语言 Agent，
 * 直接经 agent:direct-image IPC 走生图公共函数（候选渠道解析 + 降级链 + renders/ 落盘）。
 * 从 CanvasActionNodes 抽出，避免该文件越过 800 行结构预算（ADR #13）。
 */

/**
 * 直连出图多张结果落位的网格步长：按图片节点加载后自动缩放的最大尺寸
 * （fitImageDimensions：宽 ≤ 360、高 ≤ 380）+ 间距（32 / 44）取值，避免 autoSized 撑大后重叠
 */
export const DIRECT_IMAGE_GRID_COL_STEP = 392
export const DIRECT_IMAGE_GRID_ROW_STEP = 424

/**
 * 计算直连出图多张结果的画布落位坐标：
 * - 1–3 张保持单列竖排；
 * - 4 张及以上（如家具三视图 1 拼版 + 3 视图、多角度 4 视角、分镜 1 总览 + 多格）自动排成 2 列网格，
 *   总览拼版占据左上首格，避免长单列垂直拉太长。
 */
export function layoutDirectImageNodes(
  anchor: { x: number; y: number },
  count: number
): Array<{ x: number; y: number }> {
  const cols = count >= 4 ? 2 : 1
  return Array.from({ length: count }, (_, i) => ({
    x: anchor.x + (i % cols) * DIRECT_IMAGE_GRID_COL_STEP,
    y: anchor.y + Math.floor(i / cols) * DIRECT_IMAGE_GRID_ROW_STEP
  }))
}

/** 直连出图进行中（不占 pendingAiJobRef，避免交付物监听误认领；单独防并发） */
let directImageBusy = false
/** 在飞请求的占位卡与任务 id，供占位卡「停止」按钮定位取消 */
let activeRun: { placeholderId: string; taskId: string; cancelRequested?: boolean } | null = null

/** 是否有直连出图在执行（板内并发锁需与 pendingAiJobRef 一并判断） */
export function isDirectImageBusy(): boolean {
  return directImageBusy
}

/**
 * 任务切换时终止在飞的直连出图（结果不再写回当前画布）。
 * 切到首页（taskId=null）同样要取消，否则请求会空跑完；同一轮只下发一次取消，
 * 防止 effect 重入导致重复调用。
 */
export function cancelActiveDirectImageIfTaskChanged(taskId: string | null): boolean {
  if (!activeRun || activeRun.taskId === taskId || activeRun.cancelRequested) return false
  activeRun.cancelRequested = true
  const cancel = window.designAgent?.agent?.cancelDirectImage
  if (typeof cancel === 'function') void cancel({ threadId: activeRun.taskId }).catch(() => {})
  return true
}

/** 占位卡「停止」：命中在飞请求则下发取消，返回是否命中 */
export function cancelDirectImageRun(placeholderId: string): boolean {
  if (!activeRun || activeRun.placeholderId !== placeholderId) return false
  const cancel = window.designAgent?.agent?.cancelDirectImage
  if (typeof cancel === 'function') void cancel({ threadId: activeRun.taskId }).catch(() => {})
  return true
}

export interface DirectImageNodeDeps {
  node: CanvasNode
  /** 交给占位卡展示的任务文本（与 Agent 路径同一口径） */
  text: string
  sourceIds: string[]
  /** 上游图片节点的参考图绝对路径（非空即图生图，由运行时按渠道 maxRefImages 裁剪） */
  refPaths: string[]
  all: CanvasNode[]
  activeTaskId: string
  applyGraph: (nextNodes: CanvasNode[], nextEdges?: CanvasEdge[]) => void
  nodesRef: React.MutableRefObject<CanvasNode[]>
  edgesRef: React.MutableRefObject<CanvasEdge[]>
  setNotice: (v: string | null) => void
  setSelection: (s: Set<string>) => void
  /** 读取当前挂载的任务 id：任务切换后结果不得写进新画布 */
  getActiveTaskId?: () => string | null
}

/** 返回是否出图成功；成功时 created 为落位的新节点，供调用方触发拓扑串联 */
export async function runDirectImageNode(
  deps: DirectImageNodeDeps
): Promise<{ ok: boolean; created: CanvasNode[] }> {
  const { node, text, sourceIds, refPaths, all, activeTaskId, applyGraph, nodesRef, edgesRef, setNotice, setSelection } =
    deps
  const directApi = window.designAgent?.agent?.directImage
  if (typeof directApi !== 'function') return { ok: false, created: [] }
  if (directImageBusy) {
    setNotice('已有直连出图在执行，等它完成后再运行节点')
    return { ok: false, created: [] }
  }
  const mode = normalizeGenerateMode(node.generateMode)
  const modeMeta = generateModeMeta(mode)
  if (mode !== 'image') {
    const minRefs = modeMinRefs(mode)
    if (minRefs > 0 && refPaths.length < minRefs) {
      setNotice(
        minRefs >= 2
          ? `${modeMeta.label}需要先连入至少 ${minRefs} 张图片`
          : `${modeMeta.label}需要先把一张图片连入节点左侧`
      )
      return { ok: false, created: [] }
    }
    if (
      mode === 'styleTransfer' &&
      !hasStyleTransferInput({
        prompt: node.prompt,
        stylePreset: node.stylePreset,
        refCount: refPaths.length
      })
    ) {
      setNotice('选择灯光/风格预设、填写提示词，或连入两张图（底图 + 风格参考图）做风格复刻')
      return { ok: false, created: [] }
    }
    if (mode === 'storyboard' && !(node.prompt ?? '').trim()) {
      setNotice('先在分镜拼图节点里填写分镜故事或逐行分镜描述')
      return { ok: false, created: [] }
    }
  }
  directImageBusy = true
  const phId = newNodeId()
  activeRun = { placeholderId: phId, taskId: activeTaskId }
  const ph: CanvasNode = {
    id: phId,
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
  const phEdges: CanvasEdge[] = sourceIds.map((src) => ({
    id: newEdgeId(),
    from: src,
    to: phId,
    kind: 'ai',
    label: '生成中'
  }))
  applyGraph([...all, ph], [...edgesRef.current, ...phEdges])
  setSelection(new Set([phId]))
  // 批量模式分步进度：主进程广播到所有窗口，这里按任务与当前占位卡认领
  const offProgress =
    typeof window.designAgent?.agent?.onDirectImageProgress === 'function'
      ? window.designAgent.agent.onDirectImageProgress((ev) => {
          if (!ev || ev.threadId !== activeTaskId) return
          if ((deps.getActiveTaskId?.() ?? activeTaskId) !== activeTaskId) return
          if (!activeRun || activeRun.placeholderId !== phId) return
          const current = nodesRef.current.find((n) => n.id === phId)
          if (!current) return
          const next = mergeDirectImageProgress(current.progress, ev.progress)
          applyGraph(nodesRef.current.map((n) => (n.id === phId ? { ...n, progress: next } : n)))
        })
      : () => {}
  const removePh = (): void =>
    applyGraph(
      nodesRef.current.filter((n) => n.id !== phId),
      edgesRef.current.filter((e) => e.to !== phId)
    )
  const basePrompt =
    mode === 'image'
      ? [
          (node.prompt ?? '').trim(),
          node.renderSelection ? composeRenderParams(node.renderSelection) : '',
          node.panorama ? PANORAMA_SEGMENT_TEXT : ''
        ]
          .filter(Boolean)
          .join('。')
      : (node.prompt ?? '').trim()
  const payload = {
    threadId: activeTaskId,
    mode,
    prompt: basePrompt,
    size: node.imageSize,
    batch: mode === 'image' && node.imageBatch && node.imageBatch > 1 ? node.imageBatch : undefined,
    imageChannelId: node.imageChannelId,
    refPaths: refPaths.length > 0 ? refPaths : undefined,
    ...(mode === 'upscale'
      ? {
          upscaleFactor: node.upscaleFactor === 4 ? 4 : 2,
          upscaleSharpen: node.upscaleSharpen !== false
        }
      : {}),
    ...(mode === 'styleTransfer' || mode === 'quickRender'
      ? { stylePreset: stylePresetById(node.stylePreset)?.id }
      : {}),
    ...(mode === 'multiAngle' ? { angles: normalizeAngles(node.angles) } : {}),
    ...(mode === 'storyboard'
      ? {
          storyboardShots: clampStoryboardShots(node.storyboardShots),
          storyboardCollage: node.storyboardCollage !== false
        }
      : {}),
    ...(mode === 'blend'
      ? {
          blendMode: normalizeBlendMode(node.blendMode),
          blendOpacity: clampBlendOpacity(node.blendOpacity)
        }
      : {}),
    ...(mode === 'channelTransfer'
      ? {
          channelMode: normalizeChannelMode(node.channelMode),
          channelStrength: clampChannelStrength(node.channelStrength)
        }
      : {}),
    ...(mode === 'planColorize' ? { planPalette: normalizePlanPalette(node.planPalette) } : {}),
    ...(mode === 'furnitureThreeView'
      ? { threeViewConsistent: node.threeViewConsistent !== false }
      : {})
  }
  try {
    let r = await directApi(payload)
    if (!r.ok && r.needsApproval) {
      const ok = await confirmInApp({
        title: mode === 'image' ? '确认直接出图？' : `确认${modeMeta.label}？`,
        message: (basePrompt || text).slice(0, 300),
        confirmText: mode === 'image' ? '出图' : '运行'
      })
      if (!ok) {
        removePh()
        setNotice('已取消出图')
        return { ok: false, created: [] }
      }
      r = await directApi({ ...payload, approved: true })
    }
    if (!r.ok || !r.paths?.length) {
      removePh()
      setNotice(r.error || '直连出图失败')
      return { ok: false, created: [] }
    }
    // 任务切换护栏：图已落盘到原任务 renders/，但绝不能写进当前挂载的新画布
    const mountedTaskId = deps.getActiveTaskId?.() ?? activeTaskId
    if (mountedTaskId !== activeTaskId) {
      setNotice('任务已切换，本次出图结果保留在原任务目录，未写入当前画布')
      return { ok: false, created: [] }
    }
    // 与交付物落位同一工厂：尺寸/类型/autoSized 口径一致；4 张及以上按 2 列网格排布
    const startZ = nextZ(nodesRef.current)
    const positions = layoutDirectImageNodes({ x: ph.x, y: ph.y }, r.paths.length)
    const created: CanvasNode[] = r.paths.map((p, i) => {
      const pos = positions[i] ?? { x: ph.x, y: ph.y + i * DIRECT_IMAGE_GRID_ROW_STEP }
      const n = createNodeFromPath(p, p.split(/[\\/]/).pop() || p, pos.x, pos.y, startZ + i, {
        taskId: activeTaskId,
        aiPrompt: basePrompt,
        sourceNodeIds: sourceIds
      })
      if (node.panorama && mode === 'image') n.panorama = true
      return n
    })
    // 配方：直连不经回合对账，登记后立即回填结果并标成功（非普通生图模式不写入配方历史）
    if (mode === 'image') {
      const recipe = registerRecipe({
        createdAt: Date.now(),
        source: 'canvas',
        taskId: activeTaskId,
        nodeId: node.id,
        prompt: basePrompt,
        templateName: node.templateName,
        size: node.imageSize,
        refPaths
      })
      markRecipeDone(recipe.id, {
        resultPaths: r.paths,
        channelName: r.channelName,
        model: r.model,
        finalPrompt: basePrompt
      })
    }
    const newEdges: CanvasEdge[] = created.flatMap((c) =>
      sourceIds.map((src) => ({ id: newEdgeId(), from: src, to: c.id, kind: 'ai' as const }))
    )
    applyGraph(
      [...nodesRef.current.filter((n) => n.id !== phId), ...created],
      [...edgesRef.current.filter((e) => e.to !== phId), ...newEdges]
    )
    setSelection(new Set(created.map((c) => c.id)))
    // 参考图能力降级要如实告知：渠道吃不下全部参考图时只送了前 N 张
    const refNote =
      r.requestedRefCount !== undefined &&
      r.usedRefCount !== undefined &&
      r.usedRefCount < r.requestedRefCount
        ? `，参考图仅用 ${r.usedRefCount}/${r.requestedRefCount} 张`
        : ''
    setNotice(
      mode === 'image'
        ? `已出图 ${created.length} 张（${r.channelName ?? ''}${r.model ? ' · ' + r.model : ''}${refNote}）`
        : `已完成${modeMeta.label}：生成 ${created.length} 项（${r.channelName ?? ''}${r.model ? ' · ' + r.model : ''}${refNote}${r.note ? '；' + r.note : ''}）`
    )
    return { ok: true, created }
  } catch (err) {
    removePh()
    setNotice(`直连出图失败：${err instanceof Error ? err.message : String(err)}`)
    return { ok: false, created: [] }
  } finally {
    offProgress()
    directImageBusy = false
    activeRun = null
  }
}
