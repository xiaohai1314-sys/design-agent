import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalAppStore } from '../src/main/store'
import type { PersistedTurnItem } from '../src/shared/ipc'

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    const raw = readFileSync(filePath, 'utf8')
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

let sandbox = ''
let store: LocalAppStore

function assistantTurn(id: string, content: string): PersistedTurnItem {
  return {
    id,
    role: 'assistant',
    requestId: `req_${id}`,
    reasoning: '',
    content,
    toolCalls: [],
    todos: [],
    deliverables: [],
    status: 'completed',
    createdAt: Date.now()
  }
}

function userTurn(id: string, text: string): PersistedTurnItem {
  return { id, role: 'user', text, createdAt: Date.now() }
}

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'branch-task-test-'))
  store = new LocalAppStore(sandbox, sandbox, sandbox)
  const project = store.createProject('分支测试项目', join(sandbox, 'proj'))
  store.createTask({ id: 'src-task', title: '源任务', projectId: project.id, rootDir: join(sandbox, 'proj') })
  const dir = join(sandbox, 'workspaces', project.id, 'conversations', 'src-task')
  mkdirSync(dir, { recursive: true })
  const turns: PersistedTurnItem[] = [
    userTurn('u1', '第一问'),
    assistantTurn('a1', '第一答'),
    userTurn('u2', '第二问'),
    assistantTurn('a2', '第二答')
  ]
  writeFileSync(join(dir, 'transcript.json'), JSON.stringify(turns), 'utf8')
})

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

describe('LocalAppStore.branchTask', () => {
  it('从某轮回答分叉：新任务继承到该轮为止的前缀，源任务不变', () => {
    const project = store.listProjects()[0]
    const created = store.branchTask('src-task', 'a1')
    expect(created).toBeTruthy()
    expect(created!.projectId).toBe(project.id)
    expect(created!.title).toBe('源任务（分支）')

    const branchTurns = readJsonSafe<PersistedTurnItem[]>(
      join(sandbox, 'workspaces', project.id, 'conversations', created!.id, 'transcript.json'),
      []
    )
    expect(branchTurns.map((t) => t.id)).toEqual(['u1', 'a1'])

    // 源任务 transcript 保持四轮不变
    const sourceTurns = readJsonSafe<PersistedTurnItem[]>(
      join(sandbox, 'workspaces', project.id, 'conversations', 'src-task', 'transcript.json'),
      []
    )
    expect(sourceTurns).toHaveLength(4)
  })

  it('turnId 不存在或任务不存在时返回 undefined', () => {
    expect(store.branchTask('src-task', 'nope')).toBeUndefined()
    expect(store.branchTask('ghost-task', 'a1')).toBeUndefined()
  })

  it('分叉到最后一轮 = 完整继承', () => {
    const project = store.listProjects()[0]
    const created = store.branchTask('src-task', 'a2')!
    const branchTurns = readJsonSafe<PersistedTurnItem[]>(
      join(sandbox, 'workspaces', project.id, 'conversations', created.id, 'transcript.json'),
      []
    )
    expect(branchTurns).toHaveLength(4)
  })
})
