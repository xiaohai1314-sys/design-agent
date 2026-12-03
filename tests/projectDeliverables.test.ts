import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalAppStore } from '../src/main/store'
import type { PersistedTurnItem } from '../src/shared/ipc'

let sandbox = ''
let store: LocalAppStore

function writeTranscript(projectId: string | null, taskId: string, turns: PersistedTurnItem[]): void {
  // 布局：workspaces/<projectId 或 '_default'>/conversations/<taskId>/transcript.json。
  // 测试直接落盘，避免依赖私有方法。
  const dir = join(sandbox, 'workspaces', projectId ?? '_default', 'conversations', taskId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'transcript.json'), JSON.stringify(turns), 'utf8')
}

function assistantWithDeliverables(id: string, deliverables: Array<{ path: string; title: string }>): PersistedTurnItem {
  return {
    id,
    role: 'assistant',
    requestId: `req_${id}`,
    reasoning: '',
    content: '',
    toolCalls: [],
    todos: [],
    deliverables: deliverables as never,
    status: 'completed',
    createdAt: Date.now()
  }
}

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'proj-deliv-test-'))
  store = new LocalAppStore(sandbox, sandbox, sandbox)
  const project = store.createProject('测试项目', join(sandbox, 'proj'))
  const pid = project.id
  mkdirSync(join(sandbox, 'proj', 'renders'), { recursive: true })
  // projectRecentDeliverables 遍历 listTasks()，必须登记任务
  store.createTask({ id: 'taskA', title: '任务A', projectId: pid, rootDir: join(sandbox, 'proj') })
  store.createTask({ id: 'taskB', title: '任务B', projectId: pid, rootDir: join(sandbox, 'proj') })

  // 任务 A：两个交付物，其中一个与任务 B 重复（同一路径）
  writeTranscript(pid, 'taskA', [
    assistantWithDeliverables('a1', [
      { path: join(sandbox, 'proj', 'renders', 'v1.png'), title: '效果图 v1' },
      { path: join(sandbox, 'proj', 'out.dwg'), title: '总图' }
    ]),
    { id: 'a0', role: 'user', text: '来一张图', createdAt: Date.now() },
    assistantWithDeliverables('a2', [{ path: join(sandbox, 'proj', 'renders', 'v2.png'), title: '效果图 v2' }])
  ])
  // 任务 B：重复引用 out.dwg（应按路径去重）+ 一个不存在磁盘上的文件（应被过滤）+ 一份文档
  writeTranscript(pid, 'taskB', [
    assistantWithDeliverables('b1', [
      { path: join(sandbox, 'proj', 'out.dwg'), title: '总图' },
      { path: join(sandbox, 'proj', 'ghost.png'), title: '磁盘上不存在的图' },
      { path: join(sandbox, 'proj', 'report.docx'), title: '汇报文档' }
    ])
  ])
  // 真实写三个存在的文件，mtime 依次错开：v1 < report < v2 < out
  writeFileSync(join(sandbox, 'proj', 'renders', 'v1.png'), 'x')
  writeFileSync(join(sandbox, 'proj', 'renders', 'v2.png'), 'xx')
  writeFileSync(join(sandbox, 'proj', 'report.docx'), 'xxx')
  writeFileSync(join(sandbox, 'proj', 'out.dwg'), 'xxxx')
  const t = (name: string, ms: number) => {
    utimesSync(join(sandbox, 'proj', name), new Date(ms), new Date(ms))
  }
  t(join('renders', 'v1.png'), 1000)
  t('report.docx', 2000)
  t(join('renders', 'v2.png'), 3000)
  t('out.dwg', 4000)
})

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

describe('LocalAppStore.projectRecentDeliverables', () => {
  it('汇总项目下全部任务的交付物并按 mtime 倒序', () => {
    const rows = store.projectRecentDeliverables('__nope__', 12)
    expect(rows).toEqual([]) // 未知项目返回空

    const pid = store.listProjects()[0].id
    const rows2 = store.projectRecentDeliverables(pid, 12)
    // ghost.png 不存在磁盘 → 过滤；out.dwg 两任务重复 → 只出现一次
    expect(rows2.map((r) => r.path)).toEqual([
      join(sandbox, 'proj', 'out.dwg'),
      join(sandbox, 'proj', 'renders', 'v2.png'),
      join(sandbox, 'proj', 'report.docx'),
      join(sandbox, 'proj', 'renders', 'v1.png')
    ])
  })

  it('limit 截断生效', () => {
    const pid = store.listProjects()[0].id
    const rows = store.projectRecentDeliverables(pid, 2)
    expect(rows).toHaveLength(2)
    expect(rows[0].path).toBe(join(sandbox, 'proj', 'out.dwg'))
  })

  it('名称优先用交付物 title', () => {
    const pid = store.listProjects()[0].id
    const rows = store.projectRecentDeliverables(pid, 12)
    expect(rows.find((r) => r.name === '汇报文档')).toBeTruthy()
    // out.dwg 被两个任务引用，按路径去重后只出现一次
    expect(rows.filter((r) => r.path === join(sandbox, 'proj', 'out.dwg'))).toHaveLength(1)
  })

  it('分类：dwg 归 cad3d、png 归 image、docx 归 doc', () => {
    const pid = store.listProjects()[0].id
    const rows = store.projectRecentDeliverables(pid, 12)
    const byName = new Map(rows.map((r) => [r.name, r.group]))
    expect(byName.get('总图')).toBe('cad3d')
    expect(byName.get('效果图 v2')).toBe('image')
    expect(byName.get('汇报文档')).toBe('doc')
  })
})
