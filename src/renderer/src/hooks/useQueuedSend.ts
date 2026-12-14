import { useEffect, useRef, useState } from 'react'

/** App.tsx 消息队列机制：任务进行中按下的消息排队，本轮结束后按顺序发出（见 useQueuedSend） */

export type QueuedSend = {
  taskId: string | null
  payload: Parameters<(...args: never[]) => unknown> extends never ? never : { text: string } & Record<string, unknown> & { restore: () => void }
}

/**
 * 排队发送机制 hook。payload 类型与 App 的 sendMessage 入参 + restore 对齐，
 * 由调用方以泛型约束传入。
 */
export function useQueuedSend<T extends { restore: () => void }>(opts: {
  activeTaskId: string | null
  running: boolean
  sendMessage: (payload: Omit<T, 'restore'>) => Promise<{ ok: boolean; error?: string }>
  setSendError: (v: string | null) => void
}) {
  const { activeTaskId, running, sendMessage, setSendError } = opts
  /** 任务进行中按下的消息先排队，本轮结束后按顺序发出（以前是直接丢弃，用户以为发出去了） */
  const queuedSendRef = useRef<Array<{ taskId: string | null; payload: T }>>([])
  /** 排队消息发送失败后暂停的任务：不自动重试（多半是密钥 / 网络问题，连发只会连败），用户在输入框按回车再继续 */
  const queuePausedRef = useRef<Set<string | null>>(new Set())
  const [queuedCount, setQueuedCount] = useState(0)
  /** 队列内容变了但 running / activeTaskId 没变时，用它触发出队 effect */
  const [queueVersion, setQueueVersion] = useState(0)

  const queuedFor = (taskId: string | null): number =>
    queuedSendRef.current.filter((q) => q.taskId === taskId).length

  /** fromQueue：排队消息出队发送。失败时放回队首并暂停，不把内容倒回输入框（用户可能正在打下一条） */
  const dispatchSend = async (
    payload: T,
    fromQueue?: { taskId: string | null; payload: T }
  ): Promise<{ ok: boolean; error?: string }> => {
    setSendError(null)
    const { restore, ...message } = payload
    let res: { ok: boolean; error?: string }
    try {
      res = await sendMessage(message as Omit<T, 'restore'>)
    } catch (err) {
      // 主进程异常会让 invoke 直接 reject，这里兜底成可展示的错误，避免消息无声丢失
      res = { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
    if (!res.ok && res.error) {
      if (fromQueue) {
        queuedSendRef.current.unshift(fromQueue)
        queuePausedRef.current.add(fromQueue.taskId)
        setQueuedCount(queuedFor(fromQueue.taskId))
        setSendError(`${res.error}（排队的消息已暂停，处理好后在输入框按回车继续，或点「清空」放弃）`)
      } else {
        setSendError(res.error)
        restore()
      }
    }
    return res
  }

  const clearQueued = (taskId: string | null): void => {
    queuedSendRef.current = queuedSendRef.current.filter((q) => q.taskId !== taskId)
    queuePausedRef.current.delete(taskId)
    setQueuedCount(0)
  }

  const bumpQueueVersion = (): void => setQueueVersion((v) => v + 1)

  // 每轮结束发出一条排队消息；发出后 running 会重新变 true，剩下的等下一轮结束再发。
  // 只发排给自己那个任务的：切到别的会话时不能把上一条排队的消息发过去
  // 按任务找第一条，别的会话排的消息不挡住这里
  useEffect(() => {
    setQueuedCount(queuedFor(activeTaskId))
    if (running) return
    if (queuePausedRef.current.has(activeTaskId)) return
    const index = queuedSendRef.current.findIndex((q) => q.taskId === activeTaskId)
    if (index < 0) return
    const [item] = queuedSendRef.current.splice(index, 1)
    setQueuedCount(queuedFor(activeTaskId))
    void dispatchSend(item.payload, item)
    // dispatchSend 每次渲染重建，只依赖稳定的 store 方法与 setState
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, activeTaskId, queueVersion])

  return {
    queuedSendRef,
    queuePausedRef,
    queuedCount,
    setQueuedCount,
    queuedFor,
    dispatchSend,
    clearQueued,
    bumpQueueVersion
  }
}
