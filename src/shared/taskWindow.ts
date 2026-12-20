/** 任务独立窗口（双屏）的查询参数与标题口径：主进程拼 URL、渲染层解析共用。 */

export const TASK_WINDOW_QUERY_KEY = 'taskWindow'

/** 从 location.search 解析独立窗口对应的任务 id；非法或空返回 null */
export function parseTaskWindowId(search: string): string | null {
  try {
    const raw = new URLSearchParams(search).get(TASK_WINDOW_QUERY_KEY)?.trim()
    return raw || null
  } catch {
    return null
  }
}

/** 在已有 URL 上追加 taskWindow 参数（保留原有查询串与 hash） */
export function withTaskWindowQuery(url: string, taskId: string): string {
  const hashIdx = url.indexOf('#')
  const beforeHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : ''
  const trimmed = beforeHash.replace(/[?&]+$/, '')
  const sep = trimmed.includes('?') ? '&' : '?'
  return `${trimmed}${sep}${TASK_WINDOW_QUERY_KEY}=${encodeURIComponent(taskId)}${hash}`
}

export function taskWindowTitle(title?: string): string {
  const t = (title ?? '').trim()
  return t ? `${t} · 独立窗口` : '任务独立窗口'
}
