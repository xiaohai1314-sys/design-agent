import { describe, expect, it } from 'vitest'
import { buildResumePrompt, findResumeSource, isResumeMessage } from '../src/renderer/src/resumePrompt'
import type { PersistedTurnItem } from '../src/shared/ipc'

type AssistantTurn = Extract<PersistedTurnItem, { role: 'assistant' }>

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return {
    id: 'asst_1',
    role: 'assistant',
    requestId: 'req_1',
    reasoning: '',
    content: '',
    toolCalls: [],
    todos: [],
    deliverables: [],
    status: 'aborted',
    createdAt: 1,
    ...partial
  } as AssistantTurn
}

function tool(name: string, status: 'success' | 'error' | 'running', delta?: string) {
  return { id: `call_${name}_${status}`, name, message: name, delta, status } as never
}

describe('buildResumePrompt', () => {
  it('带上卡住的工具和最近完成的工具，避免重做已完成的步骤', () => {
    const prompt = buildResumePrompt(
      turn({
        content: '三张图已生成。标注存在文字重叠和遮挡问题，我会重新排布。先看另外两张。',
        toolCalls: [
          tool('review_image', 'success', '审查效果图'),
          tool('write_file', 'success', 'draw_nodes.py'),
          tool('execute', 'success', '绘制三个节点大样图并合并 PDF'),
          tool('read_file', 'success', '节点01_穿孔铝板吊顶与落地窗收口.png'),
          tool('read_file', 'success', '节点02_窗内侧护栏与浅木窗台矮台收口.png'),
          tool('read_file', 'error', '节点03_沿窗通长桌与结构柱交接.png')
        ]
      })
    )
    expect(prompt).toContain('【继续上次中断的任务】')
    expect(prompt).toContain('中断时卡在：read_file（节点03_沿窗通长桌与结构柱交接.png）（失败）')
    expect(prompt).toContain('最近完成：')
    expect(prompt).toContain('write_file')
    expect(prompt).toContain('不要重做已完成的步骤')
    expect(prompt).toContain('不要重新审查已经审查过的图片')
    // 有工具锚点时不再复述可能跑偏的上一轮正文
    expect(prompt).not.toContain('上一轮最后说明')
  })

  it('带上未完成任务清单', () => {
    const prompt = buildResumePrompt(
      turn({
        todos: [
          { content: '重出 B 克制工业版', status: 'in_progress' },
          { content: '审查新图', status: 'pending' },
          { content: '读取底图', status: 'completed' }
        ]
      })
    )
    expect(prompt).toContain('未完成任务：')
    expect(prompt).toContain('重出 B 克制工业版（进行中）')
    expect(prompt).toContain('审查新图（待办）')
    expect(prompt).not.toContain('读取底图')
  })

  it('带上已交付成果', () => {
    const prompt = buildResumePrompt(
      turn({
        deliverables: [
          { path: 'renders/a.png', title: 'a.png', kind: 'image', size: 1 }
        ] as never
      })
    )
    expect(prompt).toContain('已交付：a.png')
  })

  it('没有工具/待办锚点时保留上一轮最后说明', () => {
    const prompt = buildResumePrompt(turn({ content: '我准备先画三个节点，再逐张审查。' }))
    expect(prompt).toContain('上一轮最后说明：我准备先画三个节点，再逐张审查。')
  })

  it('把与中断回合对应的原始用户需求放进续接提示', () => {
    const prompt = buildResumePrompt(
      turn({ toolCalls: [tool('read_file', 'error', '节点03.png')] }),
      '完成三个办公室节点并交付 PDF'
    )
    expect(prompt).toContain('原始用户需求：完成三个办公室节点并交付 PDF')
  })

  it('中断回合没有任何可续信息时退回通用指令', () => {
    expect(buildResumePrompt(turn({}))).toBe('请从上次中断的步骤继续执行剩余任务。')
  })
})

describe('findResumeSource', () => {
  const user = (id: string, text: string): PersistedTurnItem => ({
    id,
    role: 'user',
    text,
    createdAt: 1
  })

  it('沿「继续消息 + 中断回合」回到最初中断的步骤', () => {
    const turns: PersistedTurnItem[] = [
      user('u1', '给出 3 个办公室节点'),
      turn({
        id: 'a1',
        status: 'aborted',
        toolCalls: [
          tool('write_file', 'success', 'draw_nodes.py'),
          tool('read_file', 'success', '节点02.png'),
          tool('read_file', 'error', '节点03.png')
        ]
      }),
      user('u2', '请从上次中断的步骤继续执行剩余任务。'),
      turn({
        id: 'a2',
        status: 'aborted',
        toolCalls: [tool('edit_image_with_ref', 'error', '办公区_B克制工业')]
      })
    ]
    const source = findResumeSource(turns, 3)
    expect(source?.id).toBe('a1')
    const prompt = buildResumePrompt(source!)
    expect(prompt).toContain('read_file（节点03.png）（失败）')
    expect(prompt).not.toContain('办公区_B克制工业')
  })

  it('没有继续链时返回当前回合', () => {
    const turns: PersistedTurnItem[] = [
      user('u1', '画图'),
      turn({ id: 'a1', status: 'aborted', toolCalls: [tool('read_file', 'error', 'x.png')] })
    ]
    expect(findResumeSource(turns, 1)?.id).toBe('a1')
  })

  it('识别新旧两种继续文案', () => {
    expect(isResumeMessage('请从上次中断的步骤继续执行剩余任务。')).toBe(true)
    expect(isResumeMessage('【继续上次中断的任务】\n未完成任务：…')).toBe(true)
    expect(isResumeMessage('再试试')).toBe(false)
  })
})
