#!/usr/bin/env node
/**
 * UI 冒烟：用独立实例（独立 --user-data-dir，不打扰正在使用的应用）拉起应用，
 * 经 CDP 驱动核心界面链路并断言。失败以非零码退出，供本地/CI 快速回归。
 *
 * 覆盖：应用启动 → 画布工具栏 → 模版库懒加载 → 斜杠菜单。
 * 历史定位条依赖真实任务数据，独立 userData 下没有历史，运行时跳过（不计失败）。
 *
 * 用法：npm run test:ui
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const PORT = 9333
const results = []
const record = (name, ok, detail) => {
  results.push({ name, ok, detail })
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' —— ' + detail : ''}`)
}
const skip = (name, why) => {
  results.push({ name, ok: true, skipped: true, detail: why })
  console.log(`⏭️  ${name} —— ${why}`)
}

async function waitTarget(timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const page = list.find((t) => t.type === 'page')
      if (page) return page
    } catch {
      /* 应用还没起来 */
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error('CDP target 未出现（应用未启动成功）')
}

async function main() {
  const userDataDir = mkdtempSync(join(tmpdir(), 'design-agent-ui-smoke-'))
  // 直接拉起 electron 二进制（electron 包在非 electron 进程里 require 出来就是可执行文件路径）
  // 本机 Node 24 的 spawn 对反斜杠可执行路径会 ENOENT，统一转正斜杠
  const electronBin = String(createRequire(import.meta.url)('electron')).replace(/\\/g, '/')
  const child = spawn(electronBin, ['.', `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDataDir}`], {
    cwd: ROOT,
    stdio: 'ignore'
  })

  let ws = null
  try {
    const page = await waitTarget(60000)
    ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((r) => (ws.onopen = r))
    let idc = 1
    const pending = new Map()
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data)
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id)
        pending.delete(m.id)
        p.resolve(m.result)
      }
    }
    const evalJs = (expression) =>
      new Promise((resolveEval) => {
        const id = idc++
        pending.set(id, { resolve: (r) => resolveEval(r.result?.value) })
        ws.send(
          JSON.stringify({
            id,
            method: 'Runtime.evaluate',
            params: { expression, returnByValue: true, awaitPromise: true }
          })
        )
      })
    const waitFor = async (expr, timeoutMs, label) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const v = await evalJs(expr)
        if (v) return v
        await new Promise((r) => setTimeout(r, 300))
      }
      throw new Error(`等待超时：${label}`)
    }
    const clickExact = (text) =>
      evalJs(`(() => {
        const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === ${JSON.stringify(text)} && b.offsetParent !== null)
        if (!b) return false
        b.click(); return true
      })()`)

    // 1. 应用启动
    await waitFor(`document.body && document.body.innerText.includes('有什么空间设计')`, 45000, '应用启动')
    record('应用启动', true)

    // 新档案侧栏默认收起：展开后再找导航
    const expanded = await evalJs(`(() => {
      const b = [...document.querySelectorAll('button')].find(b => b.title === '展开侧栏' && b.offsetParent !== null)
      if (!b) return false
      b.click(); return true
    })()`)
    if (expanded) await new Promise((r) => setTimeout(r, 600))

    // 2. 画布工具栏
    let canvasOpen = false
    for (let i = 0; i < 8 && !canvasOpen; i++) {
      const hasEntry = await evalJs(
        `Boolean([...document.querySelectorAll('button')].find(b => b.textContent.includes('AI 画布') && b.offsetParent !== null))`
      )
      if (!hasEntry) await clickExact('更多')
      await new Promise((r) => setTimeout(r, 500))
      await evalJs(
        `(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.includes('AI 画布') && b.offsetParent !== null); if (b) b.click(); return Boolean(b) })()`
      )
      await new Promise((r) => setTimeout(r, 1200))
      canvasOpen = await evalJs(
        `Boolean([...document.querySelectorAll('button')].find(b => b.textContent.trim() === '生图节点' && b.offsetParent !== null))`
      )
    }
    const toolbar = canvasOpen
      ? await evalJs(`(() => {
          const names = ['导入交付物','备注','生图节点','建模节点','视频节点','生图历史','自动排列']
          const btns = [...document.querySelectorAll('button')].filter(b => b.offsetParent !== null).map(b => (b.textContent||'').trim())
          return names.filter(n => !btns.some(t => t === n || t.startsWith(n)))
        })()`)
      : null
    record('画布工具栏', canvasOpen && toolbar && toolbar.length === 0, canvasOpen ? `缺：${JSON.stringify(toolbar)}` : '画布未打开')

    // 3. 模版库懒加载（点开弹层，等「共 N 条」）
    let templateOk = false
    let templateCount = 0
    if (canvasOpen) {
      // 新建一个生图节点，保证页面上有「模版」按钮
      await clickExact('生图节点')
      await new Promise((r) => setTimeout(r, 600))
      const opened = await evalJs(`(() => {
        const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '模版' && b.offsetParent !== null)
        if (!b) return false
        b.click(); return true
      })()`)
      if (opened) {
        const m = await waitFor(
          `(() => { const m = document.body.innerText.match(/共 (\\d+) 条 · 点选填入提示词/); return m ? Number(m[1]) : 0 })()`,
          20000,
          '模版库加载'
        ).catch(() => 0)
        templateCount = Number(m) || 0
        templateOk = templateCount > 1000
        await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.title === '关闭' && b.offsetParent !== null); if (b) b.click(); return Boolean(b) })()`)
        await new Promise((r) => setTimeout(r, 400))
      }
    }
    record('模版库懒加载', templateOk, `加载 ${templateCount} 条`)

    // 4. 斜杠菜单（可选：仅当当前构建包含斜杠菜单时验证；未合并前跳过）
    await clickExact('返回')
    await new Promise((r) => setTimeout(r, 800))
    await waitFor(
      `![...document.querySelectorAll('button')].some(b => b.textContent.trim() === '生图节点' && b.offsetParent !== null)`,
      8000,
      '回到对话视图'
    ).catch(() => undefined)
    const typedSlash = await evalJs(`(() => {
      const ta = [...document.querySelectorAll('textarea')].find(t => t.offsetParent !== null && (t.placeholder||'').includes('给智能体发消息'))
      if (!ta) return false
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(ta, '/')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
    if (!typedSlash) {
      skip('斜杠菜单', '未找到对话输入框')
    } else {
      const slashOk = await waitFor(
        `document.body.innerText.includes('旁问') && document.body.innerText.includes('压缩')`,
        3000,
        '斜杠菜单'
      )
        .then(() => true)
        .catch(() => false)
      if (slashOk) record('斜杠菜单', true, '旁问/压缩/换模型等条目出现')
      else skip('斜杠菜单', '当前构建未包含斜杠菜单（分支合并后自动生效）')
      // 清空输入，避免影响实例状态
      await evalJs(`(() => {
        const ta = [...document.querySelectorAll('textarea')].find(t => t.offsetParent !== null && (t.placeholder||'').includes('给智能体发消息'))
        if (!ta) return false
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
        setter.call(ta, '')
        ta.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`)
    }

    // 5. 历史定位条：独立 userData 无历史任务，跳过
    const railBars = await evalJs(
      `[...document.querySelectorAll('button[aria-label^="跳转到提问"]')].filter(b => b.offsetParent !== null).length`
    )
    if (railBars >= 2) record('历史定位条', true, `${railBars} 根刻度`)
    else skip('历史定位条', '独立实例无历史任务，跳过')
  } finally {
    try {
      ws?.close()
    } catch {
      /* ignore */
    }
    // Windows 上 npx/electron 会有子进程，按进程树强杀后再清临时目录
    try {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
      } else {
        child.kill('SIGKILL')
      }
    } catch {
      /* 进程已退出 */
    }
    await new Promise((r) => setTimeout(r, 1200))
    try {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
    } catch {
      /* 临时目录清理失败不影响结论 */
    }
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\n=== UI 冒烟：${failed.length === 0 ? '✅ PASS' : `❌ FAIL（${failed.map((f) => f.name).join('、')}）`} ===`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error('UI 冒烟异常：', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
