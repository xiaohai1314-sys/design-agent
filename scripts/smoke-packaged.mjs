#!/usr/bin/env node
/**
 * 打包冒烟测试编排（发版前人工触发，ADR 发布链自动化）：
 *
 *   node scripts/smoke-packaged.mjs [--skip-build]
 *
 * 流程：
 * 1. electron-vite build + electron-builder --dir（免安装器目录形态，内容与安装结果一致）
 * 2. 断言解包目录结构（out/、resources/skills、runtime/python.exe、reg-indexer.exe）
 * 3. 以 --design-agent-smoke 启动打包产物，主进程跑完整启动链路 + 首轮对话，输出 JSON 摘要退出
 * 4. 解析 stdout 中的 smoke JSON，判定 PASS/FAIL 并以退出码表达
 *
 * 可选环境变量：
 *   DESIGN_AGENT_SMOKE_KEY       测试用模型 API Key（不设则首轮对话验「链路事件到达」而非「模型成功」）
 *   DESIGN_AGENT_SMOKE_BASE_URL  模型 baseUrl（默认 OpenAI 兼容）
 *   DESIGN_AGENT_SMOKE_MODEL     模型名（默认 gpt-4o-mini）
 */
import { spawnSync, spawn } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const distDir = process.env.DESIGN_AGENT_DIST_DIR
  ? resolve(process.env.DESIGN_AGENT_DIST_DIR)
  : join(root, 'dist')
const winUnpacked = join(distDir, 'win-unpacked')
const skipBuild = process.argv.includes('--skip-build')

const step = (msg) => console.log(`\n== ${msg}`)
const fail = (msg) => {
  console.error(`\n❌ 冒烟失败：${msg}`)
  process.exit(1)
}

// ── 1. 构建 ──
if (!skipBuild) {
  step('electron-vite build')
  let r = spawnSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit', shell: true })
  if (r.status !== 0) fail('electron-vite build 失败')

  step('electron-builder --dir（打包目录形态）')
  r = spawnSync('npx', ['electron-builder', '--win', '--dir', '--config', 'electron-builder.yml', '--publish', 'never'], {
    cwd: root, stdio: 'inherit', shell: true
  })
  if (r.status !== 0) fail('electron-builder --dir 失败')
}

// ── 2. 目录断言 ──
step('断言打包产物结构')
const exe = join(winUnpacked, 'DesignAgentDesktop.exe')
if (!existsSync(exe)) fail(`未找到主程序：${exe}`)
const resourcesDir = join(winUnpacked, 'resources')
// out/ 在 asar 内（electron-builder 默认 files 打包），断言 asar 存在且包含 out/main 入口
const asarPath = join(resourcesDir, 'app.asar')
let asarHasMain = false
try {
  const { execFileSync } = await import('node:child_process')
  const listing = execFileSync('npx', ['asar', 'list', asarPath], { cwd: root, encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024 })
  asarHasMain = /\\out\\main\\index\.js(\r|\n|$)/.test(listing)
} catch (err) {
  fail(`无法读取 app.asar 清单：${err.message}`)
}
if (!asarHasMain) fail(`app.asar 内缺少 out/main/index.js（主进程入口）：${asarPath}`)
const required = [
  asarPath,
  join(resourcesDir, 'presets'),
  join(resourcesDir, 'regulations'),
  join(resourcesDir, 'runtime', 'python', 'python.exe'),
  join(resourcesDir, 'runtime', 'reg-indexer.exe')
]
for (const p of required) {
  if (!existsSync(p)) fail(`打包产物缺少：${p}`)
}
const skillsCount = readdirSync(join(resourcesDir, 'skills')).length
console.log(`  主程序 ✓  asar(out/main) ✓  skills(${skillsCount}) ✓  presets ✓  regulations ✓  runtime(python + reg-indexer) ✓`)

// ── 3. 启动冒烟 ──
step('启动打包产物（--design-agent-smoke）')
const child = spawn(exe, ['--design-agent-smoke'], {
  cwd: winUnpacked,
  env: { ...process.env },
  stdio: ['ignore', 'pipe', 'pipe']
})

let stdout = ''
let stderr = ''
child.stdout.on('data', (d) => {
  stdout += d.toString()
  process.stdout.write(d)
})
child.stderr.on('data', (d) => {
  stderr += d.toString()
  process.stderr.write(d)
})

// 兜底超时：主进程内部各检查自带超时（60s runtime + 120s 对话 + 缓冲）
const hardTimeout = setTimeout(() => {
  console.error('\n❌ 冒烟硬超时（5 分钟），强制终止')
  child.kill()
  process.exit(1)
}, 5 * 60 * 1000)

child.on('exit', (code) => {
  clearTimeout(hardTimeout)
  // 主进程输出最后一行 JSON 摘要
  const lines = stdout.split('\n').filter((l) => l.trim().startsWith('{'))
  let summary = null
  for (const l of [...lines].reverse()) {
    try {
      const parsed = JSON.parse(l.trim())
      if (parsed && parsed.smoke === true) {
        summary = parsed
        break
      }
    } catch {
      // not the summary line
    }
  }
  if (!summary) {
    fail(`未捕获冒烟 JSON 摘要（exit code ${code}）。stderr 尾部：${stderr.slice(-800)}`)
  }
  console.log(`\n== 冒烟结果：${summary.ok ? '✅ PASS' : '❌ FAIL'}（${summary.durationMs}ms）`)
  for (const c of summary.checks) {
    console.log(`  ${c.ok ? '✅' : '❌'} ${c.name}${c.detail ? ` —— ${c.detail}` : ''}`)
  }
  process.exit(summary.ok && code === 0 ? 0 : 1)
})
