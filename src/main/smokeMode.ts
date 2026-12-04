import { app } from 'electron'

/**
 * 打包冒烟模式（发版前验证安装产物，ADR 可观测性/发布链自动化的一部分）：
 * 安装包解包目录下执行 `DesignAgentDesktop.exe --design-agent-smoke`，
 * 主进程在完整启动链路（store + runtimeHost + IPC + 主窗口）就绪后，
 * 走一轮真实的首轮 agent 对话（用 DESIGN_AGENT_SMOKE_KEY 注入的测试 Key，失败也记入结果），
 * 输出 JSON 摘要到 stdout 后自动退出。外部脚本 scripts/smoke-packaged.mjs 解析该 JSON 判定 PASS/FAIL。
 *
 * 验证内容：
 * 1. 打包后 resources 解析正确（skills/regulations/runtime/python 均在位）
 * 2. store 可正常初始化并落盘
 * 3. runtime worker（UtilityProcess fork runtime.js + 内嵌 Python）可启动并回复 ready
 * 4. 首轮消息经完整 IPC→runtime→LangChain 链路（模型调用允许失败，但链路事件必须到达）
 */

interface SmokeResult {
  smoke: true
  ok: boolean
  checks: Array<{ name: string; ok: boolean; detail?: string }>
  durationMs: number
}

const SMOKE_FLAG = '--design-agent-smoke'

export function isSmokeMode(argv: string[] = process.argv): boolean {
  return argv.includes(SMOKE_FLAG)
}

function emit(result: SmokeResult): void {
  process.stdout.write(`\n${JSON.stringify(result)}\n`)
}

export async function runSmokeMode(
  hooks: {
    resourcesDir: string
    /** 启动体检报告（resourceProvision）：与日志同源；缺省时退回逐项 existsSync */
    resourceReport?: import('./resourceProvision').ResourceProvisionReport
    ensureRuntime: () => Promise<boolean>
    sendFirstMessage: () => Promise<{ ok: boolean; gotStreamEvents: boolean; error?: string }>
    mainWindowReady: () => boolean
  }
): Promise<void> {
  const started = Date.now()
  const checks: SmokeResult['checks'] = []
  const check = (name: string, ok: boolean, detail?: string): void => {
    checks.push({ name, ok, detail })
  }

  // 1. 资源包完整性：优先用启动体检报告（含降级去向），无报告则退回 existsSync 逐项
  const { existsSync } = await import('node:fs')
  const { join } = await import('node:path')
  const res = hooks.resourcesDir
  if (hooks.resourceReport) {
    for (const c of hooks.resourceReport.checks) {
      check(`resource:${c.rel}`, c.ok, c.fallback)
    }
  } else {
    const required = [
      join(res, 'skills'),
      join(res, 'presets'),
      join(res, 'runtime', 'python', 'python.exe'),
      join(res, 'runtime', 'reg-indexer.exe')
    ]
    for (const p of required) {
      check(`resource:${p.slice(res.length + 1)}`, existsSync(p))
    }
  }

  // 2. 主窗口
  check('main-window-created', hooks.mainWindowReady())

  // 3. runtime worker 就绪（fork + ready 握手）
  let runtimeReady = false
  try {
    runtimeReady = await withTimeout(hooks.ensureRuntime(), 60000, 'runtime fork/ready 超时')
  } catch (err) {
    check('runtime-ready', false, err instanceof Error ? err.message : String(err))
  }
  if (runtimeReady) check('runtime-ready', true)

  // 4. 首轮对话链路（模型 Key 允许无效，但 runtime 必须产生事件）
  try {
    const send = await withTimeout(hooks.sendFirstMessage(), 120000, '首轮对话超时')
    check(
      'first-turn-pipeline',
      send.gotStreamEvents,
      send.ok
        ? '模型调用成功（真实响应）'
        : send.gotStreamEvents
          ? `链路事件到达；模型侧：${send.error ?? '无终态'}`
          : send.error
    )
  } catch (err) {
    check('first-turn-pipeline', false, err instanceof Error ? err.message : String(err))
  }

  emit({
    smoke: true,
    ok: checks.every((c) => c.ok),
    checks,
    durationMs: Date.now() - started
  })
  app.exit(checks.every((c) => c.ok) ? 0 : 1)
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(msg)), ms))
  ])
}
