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
