import { describe, expect, test } from 'vitest'
import { buildSideAskContext, buildSideAskHistory } from '../src/renderer/src/sideAsk'

describe('buildSideAskContext', () => {
  test('带入运行状态、待办与近期回合', () => {
    const { digest, meta } = buildSideAskContext(
      [
        { role: 'user', text: '帮我画一层平面' },
        {
          role: 'assistant',
          content: '已生成平面图',
          reasoning: '先定柱网再排房间',
          toolCalls: [{ name: 'generate_image' }],
          status: 'completed'
        }
      ],
      [
        { content: '定柱网', status: 'completed' },
        { content: '排房间', status: 'in_progress' }
      ],
      true
    )
    expect(digest).toContain('running (side question')
    expect(digest).toContain('[Completed] 定柱网')
    expect(digest).toContain('[In progress] 排房间')
    expect(digest).toContain('User: 帮我画一层平面')
    expect(digest).toContain('Reasoning: 先定柱网再排房间')
    expect(digest).toContain('generate_image')
    expect(meta).toEqual({ turnCount: 2, hasTodos: true, running: true })
  })

  test('只取最近 8 条回合', () => {
    const turns = Array.from({ length: 12 }, (_, i) => ({
      role: 'user' as const,
      text: `问题${i}`
    }))
    const { digest, meta } = buildSideAskContext(turns, [], false)
    expect(meta.turnCount).toBe(8)
    expect(digest).not.toContain('问题3')
    expect(digest).toContain('问题11')
    expect(digest).toContain('idle')
  })

  test('长文本截断', () => {
    const long = '长'.repeat(900)
    const { digest } = buildSideAskContext([{ role: 'user', text: long }], [], false)
    expect(digest.length).toBeLessThan(700)
    expect(digest).toContain('…')
  })

  test('无回合无待办时只有状态行', () => {
    const { digest, meta } = buildSideAskContext([], [], false)
    expect(digest).toContain('Main task status')
    expect(meta.hasTodos).toBe(false)
  })

  test('streaming 中的助手回合会标注仍在生成', () => {
    const { digest } = buildSideAskContext(
      [{ role: 'assistant', content: '正在画…', status: 'streaming' }],
      [],
      true
    )
    expect(digest).toContain('still streaming')
  })
})

describe('buildSideAskHistory', () => {
  test('只发送已有旁问记录，并限制为最近 12 条', () => {
    const entries = Array.from({ length: 14 }, (_, i) => ({
      id: `entry-${i}`,
      role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `历史${i}`
    }))
    const history = buildSideAskHistory(entries)
    expect(history).toHaveLength(12)
    expect(history[0].text).toBe('历史2')
    expect(history[11].text).toBe('历史13')
  })
})
