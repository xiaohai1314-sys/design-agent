/**
 * 回放基线库运行器：逐个回放 tests/replay-fixtures/*.json 里的真实/脚本轨迹，
 * 断言「工具调用序列 + 最终文本 + 产出文件」与基线一致。零网络（模型服务指向死端口）。
 *
 * 用法：
 *   npm run test:replay            # 跑全部基线
 *   npm run test:replay -- <文件>  # 只跑指定基线
 *
 * 基线格式（见 tests/replay-fixtures/README.md）：
 * { name, description?, userText, attachments?, trace, expect: { toolNames?, finalTextContains?, files? } }
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { RuntimeInbound, RuntimeOutbound } from '../src/shared/protocol'
import { mockProfile, startRuntime } from './test/harness'

interface ReplayFixture {
  name: string
  description?: string
  /** 录制该轨迹时发送的用户消息（回放时原样重放） */
  userText: string
  /** 可选：随消息附带的文件（相对运行根目录或绝对路径） */
  attachments?: Array<{ path: string; name?: string; kind?: string }>
  trace: { version: number; createdAt?: number; steps: unknown[] }
  expect: {
    /** 期望的工具调用序列（名称按发生顺序） */
    toolNames?: string[]
    /** 最终回答文本应包含的片段 */
    finalTextContains?: string
    /** 运行结束后必须存在的产出文件（相对运行根目录或绝对路径） */
    files?: string[]
  }
}

const ROOT = resolve(__dirname, '..')
const FIXTURES_DIR = join(ROOT, 'tests', 'replay-fixtures')
const RUNTIME_JS = join(ROOT, 'out', 'main', 'runtime.js')
const SKILLS_ROOT = join(ROOT, 'resources', 'skills')
const RUN_TIMEOUT_MS = 60000

function runFixture(fixture: ReplayFixture, tempRoot: string): Promise<{ toolNames: string[]; finalText: string; rootDir: string }> {
  const traceFile = join(tempRoot, 'trace.json')
  writeFileSync(traceFile, JSON.stringify(fixture.trace), 'utf8')
  const rootDir = join(tempRoot, 'root')
  mkdirSync(rootDir, { recursive: true })

  const child = startRuntime(
    { runtimeJs: RUNTIME_JS, skillsRoot: SKILLS_ROOT, workspacesBase: join(tempRoot, 'workspaces') },
    { DESIGN_AGENT_REPLAY_TRACE: traceFile }
  )
  return new Promise((resolveRun, rejectRun) => {
    const toolNames: string[] = []
    let finalText = ''
    const timer = setTimeout(() => {
      child.kill()
      rejectRun(new Error(`回放超时（${RUN_TIMEOUT_MS / 1000}s）`))
    }, RUN_TIMEOUT_MS)
    child.on('message', (raw: unknown) => {
      const ev = raw as RuntimeOutbound
      if (ev.type === 'ready') {
        child.send({
          type: 'chat',
          requestId: `req_fixture_${Date.now()}`,
          threadId: `thread_fixture_${Date.now()}`,
          text: fixture.userText,
          rootDir,
          projectId: null,
          transcriptPath: join(rootDir, 'transcript.json'),
          permissionMode: 'default',
          ...(fixture.attachments
            ? {
                filelist: fixture.attachments.map((a) => ({
                  path: resolve(rootDir, a.path),
                  name: a.name ?? a.path,
                  kind: a.kind ?? 'file'
                }))
              }
            : {}),
          // 死端口：回放模型不发网络请求，这里顺带证明零网络依赖
          modelProfile: mockProfile('http://127.0.0.1:1/v1'),
          profile: 'default'
        } as RuntimeInbound)
      } else if (ev.type === 'tool') {
        toolNames.push(ev.name)
      } else if (ev.type === 'token') {
        finalText += ev.delta
      } else if (ev.type === 'done') {
        clearTimeout(timer)
        child.kill()
        resolveRun({ toolNames, finalText, rootDir })
      } else if (ev.type === 'error') {
        clearTimeout(timer)
        child.kill()
        rejectRun(new Error(`运行时错误：${ev.message}`))
      }
    })
  })
}

async function main(): Promise<void> {
  if (!existsSync(RUNTIME_JS)) {
    console.error('❌ 缺少构建产物 out/main/runtime.js：先运行 npm run build')
    process.exit(1)
  }
  if (!existsSync(FIXTURES_DIR)) {
    console.error(`❌ 基线目录不存在：${FIXTURES_DIR}`)
    process.exit(1)
  }
  const only = process.argv[2] ? resolve(process.argv[2]) : null
  const files = readdirSync(FIXTURES_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => join(FIXTURES_DIR, f))
    .filter((f) => !only || resolve(f) === only)
  if (files.length === 0) {
    console.log('（没有可运行的基线）')
    return
  }

  let failed = 0
  for (const file of files) {
    const fixture = JSON.parse(readFileSync(file, 'utf8')) as ReplayFixture
    const tempRoot = mkdtempSync(join(tmpdir(), 'design-agent-replay-fixture-'))
    try {
      const result = await runFixture(fixture, tempRoot)
      const problems: string[] = []
      if (fixture.expect.toolNames) {
        const got = JSON.stringify(result.toolNames)
        const want = JSON.stringify(fixture.expect.toolNames)
        if (got !== want) problems.push(`工具序列不一致：期望 ${want}，实际 ${got}`)
      }
      if (fixture.expect.finalTextContains && !result.finalText.includes(fixture.expect.finalTextContains)) {
        problems.push(`最终文本缺少「${fixture.expect.finalTextContains}」：实际 ${JSON.stringify(result.finalText.slice(0, 200))}`)
      }
      for (const rel of fixture.expect.files ?? []) {
        const p = resolve(result.rootDir, rel)
        if (!existsSync(p)) problems.push(`缺少产出文件：${rel}`)
      }
      if (problems.length > 0) {
        failed += 1
        console.log(`❌ ${fixture.name}`)
        for (const p of problems) console.log(`   - ${p}`)
      } else {
        console.log(`✅ ${fixture.name}（工具：${result.toolNames.join(' -> ') || '无'}）`)
      }
    } catch (err) {
      failed += 1
      console.log(`❌ ${fixture.name} —— ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  }
  console.log(`\n=== 回放基线：${failed === 0 ? '✅ PASS' : `❌ FAIL（${failed} 条失败）`} ===`)
  process.exit(failed === 0 ? 0 : 1)
}

void main()
