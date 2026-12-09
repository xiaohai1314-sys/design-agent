import { describe, expect, it } from 'vitest'
import {
  decideUpdateInstall,
  evaluatePendingUpdate,
  parsePendingUpdateMarker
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
