import { useCallback, useEffect } from 'react'
import type { Deliverable } from '@shared/protocol'
import { createNodeFromPath, nextZ, type CanvasEdge, type CanvasNode } from './canvasModel'
import { cancelActiveDirectImageIfTaskChanged } from './canvasDirectImage'
import {
  planDeliverableReconcile,
  readReconcileMarker,
  reconcileAnchor,
  writeReconcileMarker
} from './canvasReconcile'

/**
 * 画布任务的作用域守卫（从 CanvasActionNodes 外移，守住其 800 行预算，ADR #13）：
 * 1. 任务切换：上一任务的画布任务必须脱离画布（否则并发锁永不释放、结果会串写到新画布）；
 * 2. 交付图补位：离开画布/切换任务期间出的图，回到该任务时补进画布（幂等，按路径去重）。
 *
 * 这里只读取 job 的 taskId，用结构化只读形态接收 ref，避免与 CanvasActionNodes 形成循环依赖。
 */

interface JobLike {
  taskId?: string
}

export function useCanvasJobScope(params: {
  boardLoaded: boolean
  activeTaskId: string | null
  deliverables: Array<Deliverable & { turnNumber: number }>
  pendingAiJobRef: { readonly current: JobLike | null }
  /** 释放任务登记（由宿主执行，避免本模块直接改写别人的 ref） */
  detachJob: () => void
  nodesRef: React.MutableRefObject<CanvasNode[]>
  applyGraph: (nodes: CanvasNode[], edges?: CanvasEdge[]) => void
  pushHistory: () => void
  setSelection: (s: Set<string>) => void
  setNotice: (v: string | null) => void
}): { advanceReconcile: () => void } {
  const {
    boardLoaded,
    activeTaskId,
    deliverables,
    pendingAiJobRef,
    detachJob,
    nodesRef,
    applyGraph,
    pushHistory,
    setSelection,
    setNotice
  } = params

  // 任务切换：释放登记 + 取消在飞直连出图
  useEffect(() => {
    const job = pendingAiJobRef.current
    if (job && job.taskId && job.taskId !== activeTaskId) {
      // 只释放登记（结果仍留在原任务），补位由下方对账负责
      detachJob()
      setNotice('已切换任务，上一任务的画布生成已脱离画布（成图仍保留在该任务对话中）')
    }
    cancelActiveDirectImageIfTaskChanged(activeTaskId)
  }, [activeTaskId, pendingAiJobRef, detachJob, setNotice])

  /** 任务正常回填后推进对账标记：否则用户删掉的图会在下一回合被「补」回来 */
  const advanceReconcile = useCallback((): void => {
    if (!activeTaskId) return
    writeReconcileMarker(
      activeTaskId,
      deliverables.reduce((m, d) => Math.max(m, d.turnNumber), 0)
    )
  }, [activeTaskId, deliverables])

  // 交付图补位：无在飞任务时才执行，避免与任务回填重复落位
  useEffect(() => {
    if (!boardLoaded || !activeTaskId) return
    if (pendingAiJobRef.current) return
    const plan = planDeliverableReconcile({
      deliverables,
      nodes: nodesRef.current,
      marker: readReconcileMarker(activeTaskId)
    })
    writeReconcileMarker(activeTaskId, plan.marker)
    if (plan.add.length === 0) return
    const base = nodesRef.current
    const anchor = reconcileAnchor(base)
    const created: CanvasNode[] = plan.add.map((item, i) =>
      createNodeFromPath(item.path, item.title, anchor.x, anchor.y + i * 244, nextZ(base) + i, {
        taskId: activeTaskId,
        turnNumber: item.turnNumber
      })
    )
    pushHistory()
    applyGraph([...base, ...created])
    setSelection(new Set(created.map((c) => c.id)))
    setNotice(`已补位 ${created.length} 张离开画布期间生成的图`)
  }, [
    boardLoaded,
    activeTaskId,
    deliverables,
    pendingAiJobRef,
    detachJob,
    nodesRef,
    applyGraph,
    pushHistory,
    setSelection,
    setNotice
  ])

  return { advanceReconcile }
}
