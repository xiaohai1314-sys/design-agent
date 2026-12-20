import { describe, expect, it } from 'vitest'
import {
  MAX_UPDATE_DOWNLOAD_ATTEMPTS,
  classifyUpdateError,
  decideUpdateInstall,
  evaluatePendingUpdate,
  isRetryableUpdateError,
  nextUpdateRetryDelayMs,
  parsePendingUpdateMarker,
  planUpdateRetry,
  updateErrorHint
} from '../src/shared/updatePolicy'

describe('decideUpdateInstall', () => {
  it('未打包时拒绝', () => {
    expect(
      decideUpdateInstall({ wired: false, status: 'downloaded', activeJobs: 0, force: false })
    ).toEqual({ ok: false, reason: 'disabled' })
  })

  it('尚未下载完成时拒绝', () => {
    expect(
      decideUpdateInstall({ wired: true, status: 'available', activeJobs: 0, force: false })
    ).toEqual({ ok: false, reason: 'not-ready' })
  })

  it('有后台任务时先拦下并返回数量', () => {
    expect(
      decideUpdateInstall({ wired: true, status: 'downloaded', activeJobs: 3, force: false })
    ).toEqual({ ok: false, reason: 'active-jobs', activeJobs: 3 })
  })

  it('用户确认后 force 放行', () => {
    expect(
      decideUpdateInstall({ wired: true, status: 'downloaded', activeJobs: 3, force: true })
    ).toEqual({ ok: true })
  })

  it('无后台任务时直接放行', () => {
    expect(
      decideUpdateInstall({ wired: true, status: 'downloaded', activeJobs: 0, force: false })
    ).toEqual({ ok: true })
  })
})

describe('evaluatePendingUpdate', () => {
  it('没有标记时无事发生', () => {
    expect(evaluatePendingUpdate(null, '1.0.2')).toEqual({ outcome: 'none' })
  })

  it('启动版本等于目标版本说明更新已生效', () => {
    expect(
      evaluatePendingUpdate({ fromVersion: '1.0.2', toVersion: '1.0.3', at: 1 }, '1.0.3')
    ).toEqual({ outcome: 'applied' })
  })

  it('仍停留在来源版本时提示上次更新未完成', () => {
    const res = evaluatePendingUpdate(
      { fromVersion: '1.0.2', toVersion: '1.0.3', at: 1 },
      '1.0.2'
    )
    expect(res.outcome).toBe('failed')
    if (res.outcome === 'failed') {
      expect(res.error).toContain('v1.0.3')
      expect(res.error).toContain('v1.0.2')
    }
  })

  it('版本既非来源也非目标时旧标记失效', () => {
    expect(
      evaluatePendingUpdate({ fromVersion: '1.0.2', toVersion: '1.0.3', at: 1 }, '1.1.0')
    ).toEqual({ outcome: 'none' })
  })
})

describe('parsePendingUpdateMarker', () => {
  it('接受合法标记', () => {
    expect(parsePendingUpdateMarker({ fromVersion: '1.0.2', toVersion: '1.0.3', at: 5 })).toEqual({
      fromVersion: '1.0.2',
      toVersion: '1.0.3',
      at: 5
    })
  })

  it('拒绝缺字段或类型不符的标记', () => {
    expect(parsePendingUpdateMarker(null)).toBeNull()
    expect(parsePendingUpdateMarker('x')).toBeNull()
    expect(parsePendingUpdateMarker({ fromVersion: '1.0.2', at: 5 })).toBeNull()
    expect(parsePendingUpdateMarker({ fromVersion: '1.0.2', toVersion: '1.0.3', at: 'x' })).toBeNull()
  })
})

describe('update error classification & retry policy', () => {
  it('按错误特征分类', () => {
    expect(classifyUpdateError('net::ERR_CONNECTION_RESET')).toBe('network')
    expect(classifyUpdateError('socket hang up')).toBe('network')
    expect(classifyUpdateError('ETIMEDOUT while downloading')).toBe('timeout')
    expect(classifyUpdateError('sha512 checksum mismatch')).toBe('checksum')
    expect(classifyUpdateError('ENOSPC: no space left on device')).toBe('disk')
    expect(classifyUpdateError('EACCES: permission denied')).toBe('permission')
    expect(classifyUpdateError('404 Not Found')).toBe('not-found')
    expect(classifyUpdateError('something odd')).toBe('unknown')
    expect(classifyUpdateError(undefined)).toBe('unknown')
  })

  it('只有网络 / 超时 / 校验失败可重试', () => {
    expect(isRetryableUpdateError('ECONNRESET')).toBe(true)
    expect(isRetryableUpdateError('request timed out')).toBe(true)
    expect(isRetryableUpdateError('checksum failed')).toBe(true)
    expect(isRetryableUpdateError('ENOSPC')).toBe(false)
    expect(isRetryableUpdateError('EACCES')).toBe(false)
    expect(isRetryableUpdateError('404')).toBe(false)
    expect(isRetryableUpdateError('weird error')).toBe(false)
  })

  it('提示文案与分类对应', () => {
    expect(updateErrorHint('ENOSPC')).toContain('磁盘')
    expect(updateErrorHint('EACCES')).toContain('权限')
    expect(updateErrorHint('404')).toContain('更新包')
    expect(updateErrorHint('checksum')).toContain('校验')
    expect(updateErrorHint('ECONNRESET')).toContain('网络')
    expect(updateErrorHint('timeout')).toContain('超时')
    expect(updateErrorHint('mystery')).toBe('更新失败，请稍后重试')
  })

  it('退避间隔按次数递增并封顶', () => {
    expect(nextUpdateRetryDelayMs(1)).toBe(2000)
    expect(nextUpdateRetryDelayMs(2)).toBe(5000)
    expect(nextUpdateRetryDelayMs(3)).toBe(15000)
    expect(nextUpdateRetryDelayMs(99)).toBe(15000)
    expect(nextUpdateRetryDelayMs(0)).toBe(2000)
  })

  it('可重试错误未达上限时安排下一次重试', () => {
    const plan = planUpdateRetry({ attempt: 1, maxAttempts: 3, error: 'ECONNRESET' })
    expect(plan).toEqual({ retry: true, nextAttempt: 2, delayMs: 2000, category: 'network' })
  })

  it('达到上限后不再重试并给出提示', () => {
    const plan = planUpdateRetry({ attempt: 3, maxAttempts: 3, error: 'ETIMEDOUT' })
    expect(plan.retry).toBe(false)
    if (!plan.retry) {
      expect(plan.category).toBe('timeout')
      expect(plan.hint).toContain('超时')
    }
  })

  it('不可重试错误直接失败', () => {
    const plan = planUpdateRetry({ attempt: 1, maxAttempts: 3, error: 'ENOSPC: no space' })
    expect(plan.retry).toBe(false)
    if (!plan.retry) {
      expect(plan.category).toBe('disk')
      expect(plan.hint).toContain('磁盘')
    }
  })

  it('默认最大尝试次数为 3', () => {
    expect(MAX_UPDATE_DOWNLOAD_ATTEMPTS).toBe(3)
    expect(planUpdateRetry({ attempt: 2, error: 'ECONNRESET' }).retry).toBe(true)
    expect(planUpdateRetry({ attempt: 3, error: 'ECONNRESET' }).retry).toBe(false)
  })
})
