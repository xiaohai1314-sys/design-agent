import type { DirectImageProgress } from '@shared/protocol'

/** 直连出图批量模式的实时进度（仅 generating 占位卡使用；占位卡结束即移除，不落盘） */
export interface CanvasNodeProgress {
  total: number
  completed: number
  /** 当前正在生成的步骤名称（并行模式下可能多个） */
  active: string[]
  /** 已完成的步骤名称 */
  done: string[]
  /** 单项失败的步骤名称（部分成功保留模式，非空时才挂出） */
  failed?: string[]
}

/**
 * 把运行时推送的分步进度归并成占位卡展示状态：
 * - start：把该步骤加入 active（并行模式下同时会有多个 active）
 * - done：从 active 移除并计入 done，completed 取事件里的已完成数（并行完成顺序不固定）
 * - error：从 active 移除并计入 failed，不增加 completed，其余步骤继续跑
 * - 不同 total 视为新批次（例如用户重新运行），丢弃旧状态
 */
export function mergeDirectImageProgress(
  prev: CanvasNodeProgress | undefined,
  ev: DirectImageProgress
): CanvasNodeProgress {
  const base: CanvasNodeProgress =
    prev && prev.total === ev.total ? prev : { total: ev.total, completed: 0, active: [], done: [] }
  let active = [...base.active]
  let done = [...base.done]
  let failed = [...(base.failed ?? [])]
  if (ev.state === 'start') {
    if (!active.includes(ev.label)) active.push(ev.label)
    done = done.filter((label) => label !== ev.label)
    failed = failed.filter((label) => label !== ev.label)
  } else if (ev.state === 'error') {
    active = active.filter((label) => label !== ev.label)
    done = done.filter((label) => label !== ev.label)
    if (!failed.includes(ev.label)) failed.push(ev.label)
  } else {
    active = active.filter((label) => label !== ev.label)
    failed = failed.filter((label) => label !== ev.label)
    if (!done.includes(ev.label)) done.push(ev.label)
  }
  return {
    total: ev.total,
    completed: Math.max(base.completed, ev.completed),
    active,
    done,
    ...(failed.length > 0 ? { failed } : {})
  }
}
