/**
 * 回放基线库运行器：逐个回放 tests/replay-fixtures/*.json 里的真实/脚本轨迹，
 * 断言「工具调用序列 + 工具结果（成功/失败、渠道归属）+ 最终文本 + 产出文件」与基线一致。
 * 模型零网络（服务指向死端口）；涉及生图工具时由运行器起本地 mock 渠道。
 *
 * 用法：
 *   npm run test:replay            # 跑全部基线
 *   npm run test:replay -- <文件>  # 只跑指定基线
 *
 * 基线格式（见 tests/replay-fixtures/README.md）：
 * { name, description?, userText, attachments?, imageChannel?, permissionMode?, trace,
 *   expect: { toolNames?, toolResults?, finalTextContains?, files?, absentFiles?, runError? } }
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ImageGenConfig, PermissionMode, RuntimeInbound, RuntimeOutbound } from '../src/shared/protocol'
import { mockProfile, startMockServer, startRuntime } from './test/harness'

interface ReplayToolResultExpect {
  name: string
  ok: boolean
  kind?: string
  channelName?: string
  model?: string
}

interface ReplayFixture {
  name: string
  description?: string
  /** 录制该轨迹时发送的用户消息（回放时原样重放） */
  userText: string
  /** 可选：随消息附带的文件（相对运行根目录或绝对路径） */
  attachments?: Array<{ path: string; name?: string; kind?: string }>
  /** 涉及生图工具时由运行器起一个本地 mock 渠道，不依赖外网 */
  imageChannel?: { b64?: string; failStatus?: number; failBody?: string }
  /** 生图等审批门控工具在本地回放时直接通过，避免挂起等用户点确认 */
  permissionMode?: PermissionMode
  trace: { version: number; createdAt?: number; steps: unknown[] }
  expect: {
    /** 期望的工具调用序列（名称按发生顺序） */
    toolNames?: string[]
    /** 期望的工具结果（顺序、成功标志与渠道归属） */
    toolResults?: ReplayToolResultExpect[]
    /** 最终回答文本应包含的片段 */
    finalTextContains?: string
    /** 运行结束后必须存在的产出文件（相对运行根目录或绝对路径） */
    files?: string[]
    /** 运行结束后必须不存在的产出文件（如失败路径不得造假图） */
    absentFiles?: string[]
    /** 期望的回合级失败事件（失败基线用；不填则任何 error 都算失败） */
    runError?: { kind?: string; messageContains?: string }
  }
}

const ROOT = resolve(__dirname, '..')
const FIXTURES_DIR = join(ROOT, 'tests', 'replay-fixtures')
const RUNTIME_JS = join(ROOT, 'out', 'main', 'runtime.js')
const SKILLS_ROOT = join(ROOT, 'resources', 'skills')
const RUN_TIMEOUT_MS = 60000

function runFixture(
  fixture: ReplayFixture,
  tempRoot: string,
  imageBaseUrl?: string
): Promise<{
  toolNames: string[]
  toolResults: Array<{ name: string; ok: boolean; toolData: unknown }>
  finalText: string
  rootDir: string
  /** error 事件的种类（失败基线用；正常基线遇到 error 一律算失败） */
  runError?: { kind: string; message: string }
  /** 终止事件类型（成功基线应为 done，失败基线可为 error） */
  terminalEvent: 'done' | 'error'
}> {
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
    const toolResults: Array<{ name: string; ok: boolean; toolData: unknown }> = []
    let finalText = ''
    let runError: { kind: string; message: string } | undefined
    let terminalEvent: 'done' | 'error' | undefined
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
          permissionMode: fixture.permissionMode ?? 'default',
          ...(imageBaseUrl
            ? {
                imageGenConfig: {
                  enabled: true,
                  baseUrl: imageBaseUrl,
                  apiKey: 'sk-replay-fixture',
                  model: 'replay-image-v1',
                  defaultSize: '1024x1024'
                } satisfies ImageGenConfig
              }
            : {}),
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
      } else if (ev.type === 'tool-result') {
        toolResults.push({ name: ev.name, ok: ev.ok, toolData: ev.toolData })
      } else if (ev.type === 'token') {
        finalText += ev.delta
      } else if (ev.type === 'done') {
        clearTimeout(timer)
        child.kill()
        terminalEvent = 'done'
        resolveRun({ toolNames, toolResults, finalText, rootDir, runError, terminalEvent })
      } else if (ev.type === 'error') {
        runError = { kind: ev.kind, message: ev.message }
        terminalEvent = 'error'
        clearTimeout(timer)
        child.kill()
        resolveRun({ toolNames, toolResults, finalText, rootDir, runError, terminalEvent })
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
    const problems: string[] = []
    let imageServer: Awaited<ReturnType<typeof startMockServer>> | undefined
    try {
      try {
        if (fixture.imageChannel) {
          imageServer = await startMockServer((req, res) => {
            const cfg = fixture.imageChannel
            const isImagesEndpoint = /^\/v1\/images\/(generations|edits)$/.test(req.url ?? '')
            if (req.method === 'POST' && isImagesEndpoint) {
              const status = cfg?.failStatus
              if (status) {
                res.writeHead(status, { 'Content-Type': 'text/plain' })
                res.end(cfg?.failBody ?? 'channel unavailable')
                return
              }
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ data: [{ b64_json: cfg?.b64 ?? '' }] }))
              return
            }
            // chat-first 兜底：失败包返回 503，成功包不提供 chat 生图响应，逼迫走 images 端点
            res.writeHead(503, { 'Content-Type': 'text/plain' })
            res.end('unexpected endpoint')
          })
        }
        const result = await runFixture(fixture, tempRoot, imageServer?.baseUrl)
        const wantTerminal = fixture.expect.runError ? 'error' : 'done'
        if (result.terminalEvent !== wantTerminal) {
          problems.push(`终止事件不一致：期望 ${wantTerminal}，实际 ${result.terminalEvent ?? '超时/无终态'}`)
        }
        if (fixture.expect.runError) {
          const want = fixture.expect.runError
          if (!result.runError) problems.push('期望回合级 error 事件，实际正常完成')
          else {
            if (want.kind && result.runError.kind !== want.kind) {
              problems.push(`error 种类不一致：期望 ${want.kind}，实际 ${result.runError.kind}`)
            }
            if (want.messageContains && !result.runError.message.includes(want.messageContains)) {
              problems.push(`error 消息缺少「${want.messageContains}」：实际 ${JSON.stringify(result.runError.message.slice(0, 200))}`)
            }
          }
        } else if (result.runError) {
          problems.push(`意外的运行时错误：${result.runError.kind} —— ${result.runError.message}`)
        }
        if (fixture.expect.toolNames) {
          const got = JSON.stringify(result.toolNames)
          const want = JSON.stringify(fixture.expect.toolNames)
          if (got !== want) problems.push(`工具序列不一致：期望 ${want}，实际 ${got}`)
        }
        if (fixture.expect.toolResults) {
          const want = fixture.expect.toolResults
          if (result.toolResults.length !== want.length) {
            problems.push(
              `工具结果数不一致：期望 ${want.length}，实际 ${result.toolResults.length}（${JSON.stringify(result.toolResults.map((r) => `${r.name}:${r.ok}`))}）`
            )
          } else {
            want.forEach((expected, i) => {
              const got = result.toolResults[i]
              if (got.name !== expected.name || got.ok !== expected.ok) {
                problems.push(
                  `第 ${i + 1} 个工具结果不一致：期望 ${expected.name}:${expected.ok}，实际 ${got.name}:${got.ok}`
                )
              }
              const data = got.toolData as Record<string, unknown> | null
              if (expected.kind !== undefined && data?.kind !== expected.kind) {
                problems.push(`第 ${i + 1} 个工具结果 kind 不一致：期望 ${expected.kind}，实际 ${String(data?.kind)}`)
              }
              if (expected.channelName !== undefined && data?.channelName !== expected.channelName) {
                problems.push(`第 ${i + 1} 个工具结果渠道不一致：期望 ${expected.channelName}，实际 ${String(data?.channelName)}`)
              }
              if (expected.model !== undefined && data?.model !== expected.model) {
                problems.push(`第 ${i + 1} 个工具结果模型不一致：期望 ${expected.model}，实际 ${String(data?.model)}`)
              }
            })
          }
        }
        if (fixture.expect.finalTextContains && !result.finalText.includes(fixture.expect.finalTextContains)) {
          problems.push(`最终文本缺少「${fixture.expect.finalTextContains}」：实际 ${JSON.stringify(result.finalText.slice(0, 200))}`)
        }
        for (const rel of fixture.expect.files ?? []) {
          const p = resolve(result.rootDir, rel)
          if (!existsSync(p)) problems.push(`缺少产出文件：${rel}`)
        }
        for (const rel of fixture.expect.absentFiles ?? []) {
          const p = resolve(result.rootDir, rel)
          if (existsSync(p)) problems.push(`失败路径不应产出文件：${rel}`)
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
      }
    } catch (err) {
      failed += 1
      console.log(`❌ ${fixture.name} —— ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      await imageServer?.close()
      rmSync(tempRoot, { recursive: true, force: true })
    }
  }
  console.log(`\n=== 回放基线：${failed === 0 ? '✅ PASS' : `❌ FAIL（${failed} 条失败）`} ===`)
  process.exit(failed === 0 ? 0 : 1)
}

void main()
