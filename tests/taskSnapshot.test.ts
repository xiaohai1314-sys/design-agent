import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalAppStore } from '../src/main/store'
import type { RuntimeOutbound } from '../src/shared/protocol'

let sandbox = ''
let store: LocalAppStore
let projectId = ''

function userTurn(id: string, text: string): Record<string, unknown> {
  return { id, role: 'user', text, createdAt: Date.now() }
}
function assistantTurn(id: string, reqId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    role: 'assistant',
    requestId: reqId,
    reasoning: '',
    content: '最终回答内容',
    toolCalls: [],
    todos: [{ id: 't1', content: '整理交付', status: 'completed' }],
    deliverables: [{ path: join(sandbox, 'proj', 'out.png'), title: '效果图', kind: 'image' }],
    status: 'streaming',
    createdAt: Date.now(),
    ...overrides
  }
}

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'task-snapshot-test-'))
  store = new LocalAppStore(sandbox, sandbox, sandbox)
  projectId = store.createProject('快照项目', join(sandbox, 'proj')).id
  store.createTask({ id: 'snap-task', title: '快照任务', projectId, rootDir: join(sandbox, 'proj') })
  const dir = join(sandbox, 'workspaces', projectId, 'conversations', 'snap-task')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'transcript.json'),
    JSON.stringify([userTurn('u1', '出一版效果图'), assistantTurn('a1', 'req_1')]),
    'utf8'
  )
})

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

function doneEvent(deliverables: Array<{ path: string; title: string; kind: string }>): RuntimeOutbound {
  return {
    type: 'done',
    requestId: 'req_1',
    threadId: 'snap-task',
    deliverables: deliverables as never,
    usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheCreationTokens: 0, totalTokens: 150, modelCalls: 1 }
  } as RuntimeOutbound
}

describe('任务终态快照', () => {
  it('done 事件落快照：终态内容与轮数完整', () => {
    store.applyRuntimeEventToTranscript(doneEvent([{ path: join(sandbox, 'proj', 'out.png'), title: '效果图', kind: 'image' }]))
    const snap = store.readTaskSnapshot('snap-task')
    expect(snap).toBeTruthy()
    expect(snap!.status).toBe('completed')
    expect(snap!.threadId).toBe('snap-task')
    expect(snap!.taskTitle).toBe('快照任务')
    expect(snap!.projectId).toBe(projectId)
    expect(snap!.turnCount).toBe(1)
    expect(snap!.lastTurn.id).toBe('a1')
    expect(snap!.lastTurn.contentPreview).toBe('最终回答内容')
    expect(snap!.lastTurn.todos).toHaveLength(1)
    expect(snap!.lastTurn.deliverables).toHaveLength(1)
    expect(snap!.lastTurn.usage?.totalTokens).toBe(150)
  })

  it('aborted 事件覆盖快照状态', () => {
    store.applyRuntimeEventToTranscript({
      type: 'aborted',
      requestId: 'req_1',
      threadId: 'snap-task',
      deliverables: []
    } as RuntimeOutbound)
    const snap = store.readTaskSnapshot('snap-task')
    expect(snap!.status).toBe('aborted')
    expect(snap!.lastTurn.deliverables).toHaveLength(0)
  })

  it('listTaskSnapshots 按任务返回；无快照任务缺席', () => {
    const all = store.listTaskSnapshots()
    expect(all['snap-task']).toBeTruthy()
    // 分叉等新建任务没有终态 → 不在快照表里
    const other = store.createTask({ title: '无快照任务', projectId, rootDir: join(sandbox, 'proj') })
    expect(store.listTaskSnapshots()[other.id]).toBeUndefined()
  })

  it('快照文件损坏时 readTaskSnapshot 返回 null（回退 transcript，不影响正确性）', () => {
    const dir = join(sandbox, 'workspaces', projectId, 'conversations', 'snap-task')
    const backup = 'snapshot.json.bak-test'
    const { readFileSync, renameSync, writeFileSync } = require('node:fs') as typeof import('node:fs')
    // 备份正常快照 → 写坏文件 → 断言 null → 还原
    renameSync(join(dir, 'snapshot.json'), join(dir, backup))
    writeFileSync(join(dir, 'snapshot.json'), '{broken json!', 'utf8')
    expect(store.readTaskSnapshot('snap-task')).toBeNull()
    renameSync(join(dir, backup), join(dir, 'snapshot.json'))
    expect(readFileSync(join(dir, 'snapshot.json'), 'utf8')).toContain('"version":1')
  })
})
