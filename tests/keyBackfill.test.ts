import { describe, expect, it } from 'vitest'
import { keyBackfillAllowed } from '../src/main/ipc/keyBackfill'

describe('keyBackfillAllowed（测活 Key 同源守卫）', () => {
  it('已保存配置同源时放行', () => {
    expect(
      keyBackfillAllowed({
        requestedBaseUrl: 'https://api.example.com/v1/chat/completions',
        savedBaseUrl: 'https://api.example.com/v1'
      })
    ).toBe(true)
  })

  it('候选未保存但同源时也放行（导入前测活）', () => {
    expect(
      keyBackfillAllowed({
        requestedBaseUrl: 'https://candidate.example.com/v1/models',
        candidateBaseUrl: 'https://candidate.example.com/v1'
      })
    ).toBe(true)
  })

  it('异源一律拒绝，防止真实 Key 被发往任意地址', () => {
    expect(
      keyBackfillAllowed({
        requestedBaseUrl: 'https://evil.example.com/v1',
        savedBaseUrl: 'https://api.example.com/v1'
      })
    ).toBe(false)
    expect(
      keyBackfillAllowed({
        requestedBaseUrl: 'https://evil.example.com/v1',
        candidateBaseUrl: 'https://candidate.example.com/v1'
      })
    ).toBe(false)
  })

  it('没有任何可信来源时拒绝', () => {
    expect(keyBackfillAllowed({ requestedBaseUrl: 'https://api.example.com/v1' })).toBe(false)
  })

  it('ccUid 回填只认候选地址同源，saved 同源不能替它背书', () => {
    expect(
      keyBackfillAllowed({
        requestedBaseUrl: 'https://evil.example.com/v1',
        savedBaseUrl: 'https://api.example.com/v1',
        candidateBaseUrl: 'https://candidate.example.com/v1',
        requireCandidateOrigin: true
      })
    ).toBe(false)
    expect(
      keyBackfillAllowed({
        requestedBaseUrl: 'https://candidate.example.com/v1',
        savedBaseUrl: 'https://api.example.com/v1',
        candidateBaseUrl: 'https://candidate.example.com/v1',
        requireCandidateOrigin: true
      })
    ).toBe(true)
  })
})
