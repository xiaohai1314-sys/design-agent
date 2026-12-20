import type { UpdateStatus } from './protocol'
export type UpdateInstallBlockReason = 'disabled' | 'not-ready' | 'active-jobs'

export interface UpdateInstallResult {
  ok: boolean
  reason?: UpdateInstallBlockReason
  /** reason === 'active-jobs' 时返回进行中的任务数 */
  activeJobs?: number
}

/**
 * 安装前判定：未打包/未下载完成直接拒绝；有后台任务时先拦下，
 * 由界面确认后带 force 再调一次，避免重启静默中断索引/下载/校准。
 */
export function decideUpdateInstall(input: {
  wired: boolean
  status: UpdateStatus
  activeJobs: number
  force: boolean
}): UpdateInstallResult {
  if (!input.wired) return { ok: false, reason: 'disabled' }
  if (input.status !== 'downloaded') return { ok: false, reason: 'not-ready' }
  if (input.activeJobs > 0 && !input.force) {
    return { ok: false, reason: 'active-jobs', activeJobs: input.activeJobs }
  }
  return { ok: true }
}

/** 安装前落盘，下次启动据此判断更新是否真正生效 */
export interface PendingUpdateMarker {
  fromVersion: string
  toVersion: string
  at: number
}

export type PendingUpdateOutcome =
  | { outcome: 'none' }
  | { outcome: 'applied' }
  | { outcome: 'failed'; error: string }

export function evaluatePendingUpdate(
  marker: PendingUpdateMarker | null,
  currentVersion: string
): PendingUpdateOutcome {
  if (!marker) return { outcome: 'none' }
  if (marker.toVersion === currentVersion) return { outcome: 'applied' }
  if (marker.fromVersion === currentVersion) {
    return {
      outcome: 'failed',
      error: `上次更新到 v${marker.toVersion} 未完成，已保留当前版本 v${marker.fromVersion}，可重新检查更新。`
    }
  }
  // 既不是来源也不是目标：两次启动之间换了安装包，旧标记失效
  return { outcome: 'none' }
}

export function parsePendingUpdateMarker(raw: unknown): PendingUpdateMarker | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  if (typeof rec.fromVersion !== 'string' || typeof rec.toVersion !== 'string') return null
  if (typeof rec.at !== 'number' || !Number.isFinite(rec.at)) return null
  return { fromVersion: rec.fromVersion, toVersion: rec.toVersion, at: rec.at }
}

// ---------- 更新下载错误分类与自动重试（体验第三批：更新下载鲁棒性） ----------

export type UpdateErrorCategory =
  | 'network'
  | 'timeout'
  | 'checksum'
  | 'disk'
  | 'permission'
  | 'not-found'
  | 'unknown'

export const MAX_UPDATE_DOWNLOAD_ATTEMPTS = 3

/** 错误消息 → 分类（按特征串匹配，大小写不敏感；无法识别归为 unknown） */
export function classifyUpdateError(message: string | undefined): UpdateErrorCategory {
  const m = (message ?? '').toLowerCase()
  if (!m) return 'unknown'
  if (/enospc|no space|disk full|磁盘空间/.test(m)) return 'disk'
  if (/eacces|eperm|permission denied|operation not permitted|access is denied/.test(m)) {
    return 'permission'
  }
  if (/checksum|sha512|sha256|integrity|corrupt|校验失败/.test(m)) return 'checksum'
  if (/404|not found|enoent/.test(m)) return 'not-found'
  if (/timeout|timed out|etimedout|超时/.test(m)) return 'timeout'
  if (
    /etimedout|econnreset|econnrefused|enotfound|eai_again|epipe|socket hang up|net::err_|network|fetch failed|getaddrinfo|tunneling socket|\b(429|500|502|503|504)\b/.test(
      m
    )
  ) {
    return 'network'
  }
  return 'unknown'
}

/** 是否值得自动重试：网络/超时/校验失败可重试；磁盘/权限/404 重试无意义 */
export function isRetryableUpdateError(message: string | undefined): boolean {
  const cat = classifyUpdateError(message)
  return cat === 'network' || cat === 'timeout' || cat === 'checksum'
}

/** 给界面用的可操作提示（与分类一一对应） */
export function updateErrorHint(message: string | undefined): string {
  switch (classifyUpdateError(message)) {
    case 'network':
      return '网络连接中断，请检查网络或代理后重试'
    case 'timeout':
      return '下载超时，请检查网络后重试'
    case 'checksum':
      return '安装包校验失败，请重新下载'
    case 'disk':
      return '磁盘空间不足，请清理磁盘后重试'
    case 'permission':
      return '没有写入权限，请检查安装目录权限或杀毒软件拦截'
    case 'not-found':
      return '未找到更新包（可能版本已撤回），请稍后再试'
    default:
      return '更新失败，请稍后重试'
  }
}

/** 第 attempt 次失败后到下一次重试的退避间隔（attempt 从 1 起） */
export function nextUpdateRetryDelayMs(attempt: number): number {
  const table = [2000, 5000, 15000]
  const idx = Math.max(0, Math.min(table.length - 1, Math.floor(attempt) - 1))
  return table[idx]
}

export type UpdateRetryPlan =
  | { retry: true; nextAttempt: number; delayMs: number; category: UpdateErrorCategory }
  | { retry: false; category: UpdateErrorCategory; hint: string }

/** 下载失败后的重试决策（纯函数，便于单测）：可重试且未达上限才退避重试 */
export function planUpdateRetry(input: {
  attempt: number
  maxAttempts?: number
  error: string | undefined
}): UpdateRetryPlan {
  const maxAttempts = Math.max(1, input.maxAttempts ?? MAX_UPDATE_DOWNLOAD_ATTEMPTS)
  const category = classifyUpdateError(input.error)
  const attempt = Math.max(1, Math.floor(input.attempt))
  if (isRetryableUpdateError(input.error) && attempt < maxAttempts) {
    return {
      retry: true,
      nextAttempt: attempt + 1,
      delayMs: nextUpdateRetryDelayMs(attempt),
      category
    }
  }
  return { retry: false, category, hint: updateErrorHint(input.error) }
}
