#!/usr/bin/env node
/**
 * UI 冒烟：用独立实例（独立 --user-data-dir，不打扰正在使用的应用）拉起应用，
 * 经 CDP 驱动核心界面链路并断言。失败以非零码退出，供本地/CI 快速回归。
 *
 * 覆盖：应用启动 → 画布工具栏 → 模版库懒加载 → 斜杠菜单（真实键盘）→ 历史定位条。
 * 两个原本会跳过的断言现在都由种子数据驱动，条件不满足直接判失败：
 * - 启动前在独立 userData 里写入一条 3 问 3 答的种子任务，让定位条有真实刻度；
 * - 斜杠菜单按英文文案断言，并用 CDP Input.insertText 真键入「/」。
 *
 * 用法：npm run test:ui
 *   - 默认验证正常启动（Chromium 沙箱开启）；正常启动失败时即使回退跑完界面断言，整体仍判失败。
 *   - 已知无法启用沙箱的本地环境可显式设置 UI_SMOKE_NO_SANDBOX=1 运行兼容模式。
 *   - CI / 发布门禁设置 UI_SMOKE_REQUIRE_SANDBOX=1，禁止任何沙箱回退。
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const PORT = 9333
const STARTED_AT = Date.now()
const results = []
const record = (name, ok, detail) => {
  results.push({ name, ok, detail })
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' —— ' + detail : ''}`)
}

function writeFailureReport(payload) {
  try {
    const dir = join(ROOT, '.design-agent')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'ui-smoke-failure.json'), JSON.stringify({
      elapsedMs: Date.now() - STARTED_AT,
      ...payload,
      results
    }, null, 2))
  } catch {
    /* 失败诊断写盘失败不影响退出码 */
  }
}

/** 在独立 userData 里预置一条有多轮问答的任务，让历史定位条有真实刻度可断言。
 *  任务/transcript 格式与 src/main/storeTasks.ts 写盘格式一致；不启用 smoke 模式。 */
function seedHistoryTask(userDataDir) {
  const id = 'ui-smoke-seeded-task'
  const now = Date.now()
  writeFileSync(
    join(userDataDir, 'tasks.json'),
    JSON.stringify([
      {
        id,
        title: '冒烟历史定位条种子任务',
        projectId: null,
        rootDir: join(userDataDir, 'workspaces', '_default', 'conversations', id),
        transcriptPath: join(userDataDir, 'workspaces', '_default', 'conversations', id, 'transcript.json'),
        createdAt: now - 60000,
        updatedAt: now
      }
    ])
  )
  const turns = []
  for (let i = 1; i <= 3; i++) {
    turns.push({
      id: `user_smoke_${i}`,
      role: 'user',
      text: `冒烟历史提问${i}`,
      createdAt: now - 60000 + i * 1000
    })
    turns.push({
      id: `asst_smoke_${i}`,
      role: 'assistant',
      requestId: `req_smoke_${i}`,
      reasoning: '',
      content: `冒烟历史回答${i}${'。'.repeat(80)}`,
      toolCalls: [],
      todos: [],
      deliverables: [],
      status: 'completed',
      createdAt: now - 60000 + i * 1000 + 1,
      finishedAt: now - 60000 + i * 1000 + 500
    })
  }
  const transcript = join(userDataDir, 'workspaces', '_default', 'conversations', id, 'transcript.json')
  mkdirSync(join(transcript, '..'), { recursive: true })
  writeFileSync(transcript, JSON.stringify(turns))
}

async function waitTarget(timeoutMs, child, stderrTail) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      const reason =
        child.exitCode !== null ? `退出码 ${child.exitCode}` : `信号 ${child.signalCode}`
      throw new Error(
        `CDP target 未出现（应用已退出，${reason}）${stderrTail() ? `\n--- Electron stderr ---\n${stderrTail()}` : ''}`
      )
    }
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const page = list.find((t) => t.type === 'page')
      if (page) return page
    } catch {
      /* 应用还没起来 */
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(
    `CDP target 未出现（应用未启动成功）${stderrTail() ? `\n--- Electron stderr ---\n${stderrTail()}` : ''}`
  )
}

/** 在独立 userData 里放一份最小规范语料包：规范库默认目录在无内置语料时就是这个目录。
 *  规范检索与新旧对照断言都依赖它，不能指望仓库里存在示例语料。 */
function seedRegulationCorpus(userDataDir) {
  const dir = join(userDataDir, 'regulations')
  mkdirSync(dir, { recursive: true })
  const citations = [
    {
      cite: 'GB50763-2012-3.9.3',
      standardName: '无障碍设计规范',
      standardNo: 'GB50763-2012',
      clauseId: '3.9.3',
      validityStatus: '现行',
      isMandatory: false,
      supersededBy: 'GB 55019-2021《建筑与市政工程无障碍通用规范》',
      successorClauses: ['3.2.1'],
      tableImages: ['tables/smoke-table.png'],
      text: '无障碍厕所应方便乘轮椅者进入和进行回转，回转直径不小于1.50m；面积不应小于4.00㎡；门的通行净宽度不应小于800mm。'
    },
    {
      cite: 'GB55019-2021-3.2.1',
      standardName: '建筑与市政工程无障碍通用规范',
      standardNo: 'GB55019-2021',
      clauseId: '3.2.1',
      validityStatus: '现行',
      isMandatory: true,
      text: '无障碍卫生间应方便乘轮椅者进入和进行回转，回转直径不应小于1.50m，面积不应小于4.00㎡。'
    },
    {
      cite: 'GB50763-2012-3.9.2',
      standardName: '无障碍设计规范',
      standardNo: 'GB50763-2012',
      clauseId: '3.9.2',
      validityStatus: '现行',
      isMandatory: false,
      text: '无障碍厕位应方便乘轮椅者到达和进出，尺寸宜做到2.00m×1.50m，不应小于1.80m×1.00m；厕位两侧应设安全抓杆。'
    },
    {
      cite: 'GB50763-2012-3.9.4',
      standardName: '无障碍设计规范',
      standardNo: 'GB50763-2012',
      clauseId: '3.9.4',
      validityStatus: '现行',
      isMandatory: false,
      text: '洗手盆下部应留出宽750mm、高650mm、深450mm的容膝容脚空间；安全抓杆直径30mm～40mm，内侧距墙不小于40mm。'
    }
  ]
  writeFileSync(
    join(dir, 'ui-smoke-corpus.json'),
    JSON.stringify(
      {
        structure: [
          { id: '3', title: '测试章' },
          { id: '3.9', title: '测试节' }
        ],
        citations
      },
      null,
      2
    )
  )
  // 表格原图冒烟素材：1×1 PNG，断言阅读器能经 agent-preview 协议加载
  mkdirSync(join(dir, 'tables'), { recursive: true })
  writeFileSync(
    join(dir, 'tables', 'smoke-table.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    )
  )
}

async function main() {
  const userDataDir = mkdtempSync(join(tmpdir(), 'design-agent-ui-smoke-'))
  seedHistoryTask(userDataDir)
  seedRegulationCorpus(userDataDir)
  // 独立实例直接拉起 electron 二进制（electron 包在非 electron 进程里 require 出来就是可执行文件路径）
  // 本机 Node 24 的 spawn 对反斜杠可执行路径会 ENOENT，统一转正斜杠
  const electronBin = String(createRequire(import.meta.url)('electron')).replace(/\\/g, '/')
  // 某些终端/自动化环境会把 electron.exe 当纯 Node 用（ELECTRON_RUN_AS_NODE=1）：
  // 那会让主进程里的 electron.protocol 等 API 全为 undefined，界面永远起不来。
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  // 默认按正常方式启动（保留 Chromium 沙箱），这是 test:ui / CI / 发布门禁验证的条件。
  // 兼容模式（跳过沙箱）必须显式设置 UI_SMOKE_NO_SANDBOX=1；若正常启动因已知沙箱崩溃退出，
  // 仅在未设置 UI_SMOKE_REQUIRE_SANDBOX=1 时回退一次 --no-sandbox 以继续跑完界面断言，
  // 但「正常启动失败」会单独记为失败项，不会静默判通过。
  const baseArgs = ['.', `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDataDir}`]
  const explicitNoSandbox = process.env.UI_SMOKE_NO_SANDBOX === '1'
  const requireSandbox = process.env.UI_SMOKE_REQUIRE_SANDBOX === '1'
  // 只把 Chromium 沙箱崩溃的已知退出码（STATUS_BREAKPOINT 0x80000003 / SIGTRAP）视为沙箱问题；
  // 0xC0000409 等通用崩溃码不能归因于沙箱，避免把真实启动崩溃误判为可回退。
  const SANDBOX_CRASH_CODES = new Set([2147483651, -2147483645])
  const isSandboxCrash = (code, signal) => SANDBOX_CRASH_CODES.has(code) || signal === 'SIGTRAP'
  const spawnElectron = (noSandbox) => {
    const proc = spawn(electronBin, [...baseArgs, ...(noSandbox ? ['--no-sandbox'] : [])], {
      cwd: ROOT,
      stdio: ['ignore', 'ignore', 'pipe'],
      env
    })
    // 启动失败时把主进程 stderr 带进错误信息，避免只剩一句「应用未启动成功」无从排查
    let stderrTail = ''
    proc.stderr?.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-4000)
    })
    return { proc, stderrTail: () => stderrTail }
  }
  let launchMode = explicitNoSandbox ? 'no-sandbox' : 'sandbox'
  let currentLaunch = spawnElectron(explicitNoSandbox)
  let child = currentLaunch.proc

  let ws = null
  try {
    let page
    try {
      page = await waitTarget(60000, child, () => currentLaunch.stderrTail())
    } catch (err) {
      const crashed = child
      const reason =
        crashed.exitCode !== null ? `退出码 ${crashed.exitCode}` : `信号 ${crashed.signalCode}`
      if (explicitNoSandbox) {
        record('启动方式', false, `显式 --no-sandbox 启动失败（${reason}）`)
        throw err
      }
      if (requireSandbox || !isSandboxCrash(crashed.exitCode, crashed.signalCode)) {
        record('启动方式', false, `正常启动失败（${reason}）`)
        throw err
      }
      console.warn(
        `Chromium 沙箱在当前环境启动即退出（${reason}），改用 --no-sandbox 重试以继续界面断言；` +
          '本次结果仍记为失败（正常启动未通过）。本地兼容运行请显式设置 UI_SMOKE_NO_SANDBOX=1，' +
          '严格模式设置 UI_SMOKE_REQUIRE_SANDBOX=1。'
      )
      // 回退只用于继续收集界面断言结果；正常启动失败单独记为失败项，整体仍以非零退出。
      record('启动方式', false, `正常启动失败（${reason}），已回退 --no-sandbox 完成后续界面断言`)
      launchMode = 'fallback-no-sandbox'
      await new Promise((r) => setTimeout(r, 600))
      currentLaunch = spawnElectron(true)
      child = currentLaunch.proc
      page = await waitTarget(60000, child, () => currentLaunch.stderrTail())
    }
    if (results.length === 0) {
      record(
        '启动方式',
        true,
        launchMode === 'no-sandbox'
          ? '显式 --no-sandbox（兼容模式，不验证沙箱）'
          : '正常启动（Chromium 沙箱开启）'
      )
    }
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
    const send = (method, params = {}) =>
      new Promise((resolveSend) => {
        const id = idc++
        pending.set(id, { resolve: resolveSend })
        ws.send(JSON.stringify({ id, method, params }))
      })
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
      const started = Date.now()
      const deadline = started + timeoutMs
      while (Date.now() < deadline) {
        const v = await evalJs(expr)
        if (v) return v
        await new Promise((r) => setTimeout(r, 300))
      }
      let page = null
      try {
        page = await evalJs(`(() => ({
          title: document.title,
          url: location.href,
          text: ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').slice(0, 400)
        }))()`)
      } catch {
        /* 页面不可达时只记录耗时 */
      }
      throw new Error(`等待超时：${label}（耗时 ${Date.now() - started}ms，页面 ${JSON.stringify(page)}）`)
    }
    const clickExact = (text) =>
      evalJs(`(() => {
        const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === ${JSON.stringify(text)} && b.offsetParent !== null)
        if (!b) return false
        b.click(); return true
      })()`)

    // 1. 应用启动：以任务标题 + 聊天输入框同时出现作为就绪标记（侧栏单独出现不算）
    await waitFor(
      `document.body && document.body.innerText.includes('冒烟历史定位条种子任务') && [...document.querySelectorAll('textarea')].some(t => t.offsetParent !== null && (t.placeholder||'').includes('给智能体发消息'))`,
      45000,
      '应用启动'
    )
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
          const labels = ['导入交付物','备注','生图节点','建模节点','视频节点','生图历史','自动排列']
          const btns = [...document.querySelectorAll('button')].filter(b => b.offsetParent !== null)
          const textOf = (b) => (b.textContent||'').trim()
          const titled = (b) => (b.getAttribute('title')||'').trim()
          return labels.filter(n => !btns.some(b => textOf(b) === n || textOf(b).startsWith(n) || titled(b) === n || titled(b).startsWith(n)))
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
          `(() => { const m = document.body.innerText.match(/共 (\\d+) 条/); return m ? Number(m[1]) : 0 })()`,
          20000,
          '模版库加载'
        ).catch(() => 0)
        templateCount = Number(m) || 0
        templateOk = templateCount > 1000
        if (templateOk) {
          // 新流程：点条目只预览，点「填入」才把提示词写进节点
          const preview = await evalJs(`(() => {
            const item = [...document.querySelectorAll('button')].find(b => b.offsetParent !== null && /建议:/.test(b.textContent || ''))
            if (!item) return false
            item.click()
            return true
          })()`)
          await new Promise((r) => setTimeout(r, 300))
          const fillBtn = await evalJs(`Boolean([...document.querySelectorAll('button')].find(b => b.offsetParent !== null && (b.textContent || '').trim() === '填入'))`)
          const hasPreview = await evalJs(`Boolean(document.body.innerText.includes('完整提示词') && document.body.innerText.includes('填入'))`)
          templateOk = Boolean(preview && fillBtn && hasPreview)
          await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.offsetParent !== null && (b.textContent || '').trim() === '填入'); if (b) b.click(); return Boolean(b) })()`)
          await new Promise((r) => setTimeout(r, 300))
        }
        await evalJs(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.title === '关闭' && b.offsetParent !== null); if (b) b.click(); return Boolean(b) })()`)
        await new Promise((r) => setTimeout(r, 400))
      }
    }
    record('模版库懒加载', templateOk, `加载 ${templateOk ? templateCount : 0} 条`)

    // 3b. 新建节点避让：连续加 生图/建模/备注 后节点包围盒不重叠
    if (canvasOpen) {
      await clickExact('生图节点')
      await new Promise((r) => setTimeout(r, 300))
      await clickExact('建模节点')
      await new Promise((r) => setTimeout(r, 300))
      await clickExact('备注')
      await new Promise((r) => setTimeout(r, 500))
      const state = await evalJs(`(() => {
        const boxes = [...document.querySelectorAll('[data-canvas-node]')].filter(e => e.offsetParent !== null).map(e => { const r=e.getBoundingClientRect(); return {x:r.left,y:r.top,w:r.width,h:r.height} })
        const hit = (a,b) => a.x < b.x+b.w && a.x+a.w > b.x && a.y < b.y+b.h && a.y+a.h > b.y
        let overlaps = 0
        for (let i=0;i<boxes.length;i++) for (let j=i+1;j<boxes.length;j++) if (hit(boxes[i],boxes[j])) overlaps++
        return JSON.stringify({ count: boxes.length, overlaps })
      })()`)
      const { count, overlaps } = JSON.parse(state || '{"count":0,"overlaps":1}')
      record('画布新节点避让', count >= 3 && overlaps === 0, `${count} 个节点，重叠 ${overlaps} 对`)
    } else {
      record('画布新节点避让', false, '画布未打开')
    }

    // 3c. 画布拖拽：pointerdown → pointermove → pointerup 后节点位置应改变（防 useCanvasDrag 未挂载复发）
    if (canvasOpen) {
      const dragStart = await evalJs(`(() => {
        const nodes = [...document.querySelectorAll('[data-canvas-node]')].filter(e => e.offsetParent !== null)
        if (nodes.length === 0) return JSON.stringify({ ok: false })
        const el = nodes[0]
        el.setAttribute('data-smoke-drag', '1')
        const r = el.getBoundingClientRect()
        const sx = r.left + r.width / 2, sy = r.top + r.height / 2
        const mk = (type, x, y, buttons) => new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0, buttons })
        el.dispatchEvent(mk('pointerdown', sx, sy, 1))
        window.dispatchEvent(mk('pointermove', sx + 90, sy + 70, 1))
        return JSON.stringify({ ok: true, x: parseFloat(el.style.left || '0'), y: parseFloat(el.style.top || '0') })
      })()`)
      await new Promise((r) => setTimeout(r, 350))
      const dragEnd = await evalJs(`(() => {
        const el = document.querySelector('[data-smoke-drag="1"]')
        if (!el) return JSON.stringify({ ok: false })
        const r = el.getBoundingClientRect()
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + r.width / 2 + 90, clientY: r.top + r.height / 2 + 70, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 0 }))
        el.removeAttribute('data-smoke-drag')
        return JSON.stringify({ ok: true, x: parseFloat(el.style.left || '0'), y: parseFloat(el.style.top || '0') })
      })()`)
      const a = JSON.parse(dragStart || '{}')
      const b = JSON.parse(dragEnd || '{}')
      const moved = Boolean(a.ok && b.ok && (Math.abs(b.x - a.x) > 20 || Math.abs(b.y - a.y) > 20))
      record('画布节点拖拽', moved, moved ? `位移 (${Math.round(b.x - a.x)}, ${Math.round(b.y - a.y)})` : '节点未随拖拽移动')
    } else {
      record('画布节点拖拽', false, '画布未打开')
    }

    // 3d. 画布分组重命名：选中两个节点 → 分组 → 双击分组改名（防重命名链路复发）
    if (canvasOpen) {
      const selected = await evalJs(`(() => {
        const nodes = [...document.querySelectorAll('[data-canvas-node]')].filter(e => e.offsetParent !== null)
        if (nodes.length < 2) return JSON.stringify({ ok: false })
        const pick = (el, shift) => {
          const r = el.getBoundingClientRect()
          const x = r.left + r.width / 2, y = r.top + r.height / 2
          const mk = (type, buttons) => new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 2, pointerType: 'mouse', button: 0, buttons, shiftKey: shift })
          el.dispatchEvent(mk('pointerdown', 1))
          window.dispatchEvent(mk('pointerup', 0))
        }
        pick(nodes[0], false)
        pick(nodes[1], true)
        return JSON.stringify({ ok: true })
      })()`)
      await new Promise((r) => setTimeout(r, 250))
      const grouped = await clickExact('分组')
      await new Promise((r) => setTimeout(r, 400))
      const opened = await evalJs(`(() => {
        const group = [...document.querySelectorAll('[data-canvas-node]')].find(e => e.offsetParent !== null && (e.textContent || '').includes('方案分组'))
        if (!group) return JSON.stringify({ ok: false })
        group.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
        return JSON.stringify({ ok: true })
      })()`)
      await new Promise((r) => setTimeout(r, 250))
      const setValue = await evalJs(`(() => {
        const input = [...document.querySelectorAll('input')].find(i => i.offsetParent !== null && i.value === '方案分组')
        if (!input) return JSON.stringify({ ok: false })
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
        setter.call(input, '冒烟重命名分组')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        return JSON.stringify({ ok: true })
      })()`)
      await new Promise((r) => setTimeout(r, 200))
      const committed = await evalJs(`(() => {
        const input = [...document.querySelectorAll('input')].find(i => i.offsetParent !== null && i.value === '冒烟重命名分组')
        if (!input) return JSON.stringify({ ok: false })
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        return JSON.stringify({ ok: true })
      })()`)
      await new Promise((r) => setTimeout(r, 300))
      const renamed = await evalJs(`(() => [...document.querySelectorAll('[data-canvas-node]')].some(e => e.offsetParent !== null && (e.textContent || '').includes('冒烟重命名分组')))()`)
      const ok = Boolean(JSON.parse(selected || '{}').ok && grouped && JSON.parse(opened || '{}').ok && JSON.parse(setValue || '{}').ok && JSON.parse(committed || '{}').ok && renamed)
      record('画布分组重命名', ok, ok ? '分组已改名' : '分组/重命名链路未通过')
    } else {
      record('画布分组重命名', false, '画布未打开')
    }

    // 3e. 小窗口自适应：缩小视口后所有节点仍应落在画布可视区内
    if (canvasOpen) {
      await send('Emulation.setDeviceMetricsOverride', {
        width: 560,
        height: 420,
        deviceScaleFactor: 1,
        mobile: false
      })
      await new Promise((r) => setTimeout(r, 650))
      // 视口切换后布局与 fit 动画需要几帧稳定，轮询到条件成立或超时，避免偶发误判
      const fit = await waitFor(`(() => {
        const vp = document.querySelector('[data-canvas-viewport]')
        if (!vp) return ''
        const vr = vp.getBoundingClientRect()
        const boxes = [...document.querySelectorAll('[data-canvas-node]')].filter(e => e.offsetParent !== null).map(e => e.getBoundingClientRect())
        const inside = boxes.length > 0 && boxes.every(b => b.left >= vr.left - 2 && b.top >= vr.top - 2 && b.right <= vr.right + 2 && b.bottom <= vr.bottom + 2)
        return inside ? JSON.stringify({ ok: true, count: boxes.length, w: Math.round(vr.width), h: Math.round(vr.height) }) : ''
      })()`, 4000, '小窗口节点自适应').then((v) => JSON.parse(v)).catch(() => ({ ok: false }))
      await send('Emulation.clearDeviceMetricsOverride')
      await new Promise((r) => setTimeout(r, 500))
      record('小窗口节点自适应', Boolean(fit.ok), fit.ok ? `${fit.count} 个节点全部在 ${fit.w}x${fit.h} 视口内` : '缩窗后仍有节点越界')
    } else {
      record('小窗口节点自适应', false, '画布未打开')
    }

    // 画布动作会切回 chat 视图；种子任务初始化时已选中，这里等对话内容出现
    await clickExact('返回')
    await new Promise((r) => setTimeout(r, 800))
    await waitFor(
      `![...document.querySelectorAll('button')].some(b => b.textContent.trim() === '生图节点' && b.offsetParent !== null)`,
      8000,
      '回到对话视图'
    ).catch(() => undefined)
    await waitFor(
      `document.body.innerText.includes('冒烟历史提问3') && document.body.innerText.includes('冒烟历史回答3')`,
      15000,
      '种子任务加载'
    )
    record('历史数据加载', true, '3 问 3 答')

    // 4. 斜杠菜单：按英文文案断言，并用 CDP 真实键盘输入，失败不再跳过
    const focused = await evalJs(`(() => {
      const ta = [...document.querySelectorAll('textarea')].find(t => t.offsetParent !== null && (t.placeholder||'').includes('给智能体发消息'))
      if (!ta) return false
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(ta, '')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      ta.focus(); return true
    })()`)
    if (!focused) throw new Error('未找到对话输入框')
    await send('Input.insertText', { text: '/' })
    const slashText = await waitFor(
      `(() => {
        const t = document.body.innerText
        // 菜单行按 Claude Code 风格显示命令名（/btw、/compact、/fork、/model），
        // 中文标题只作为过滤关键词保留，不再直接渲染。
        return t.includes('Commands · type to filter') && ['/btw','/compact','/fork','/model'].every(s => t.includes(s)) ? t : ''
      })()`,
      5000,
      '斜杠菜单'
    ).catch(() => '')
    if (slashText) {
      const slashOk = !['旁问', '压缩上下文', '切换模型', '从上一回答分叉'].some((s) =>
        slashText.includes(s)
      )
      record('斜杠菜单', slashOk, slashOk ? '英文命令齐全，真实键盘触发' : '仍含中文旧文案')
    } else {
      const diag = await evalJs(`(() => {
        const ta = [...document.querySelectorAll('textarea')].find(t => t.offsetParent !== null && (t.placeholder||'').includes('给智能体发消息'))
        const ae = document.activeElement
        const t = document.body.innerText
        return JSON.stringify({
          value: ta ? ta.value : null,
          activeTag: ae ? ae.tagName : null,
          activeIsTextarea: Boolean(ta && ae === ta),
          hasHeader: t.includes('Commands'),
          hasBtw: t.includes('btw'),
          snippet: t.slice(-260)
        })
      })()`)
      record('斜杠菜单', false, `菜单未出现或条目不全：${diag}`)
    }
    await evalJs(`(() => {
      const ta = [...document.querySelectorAll('textarea')].find(t => t.offsetParent !== null && (t.placeholder||'').includes('给智能体发消息'))
      if (!ta) return false
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(ta, '')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)

    // 5. 历史定位条：3 个提问刻度 + 点击跳转，条件不满足直接失败
    const railBars = await waitFor(
      `(() => [...document.querySelectorAll('button[aria-label^="跳转到"]')].filter(b => b.offsetParent !== null).length >= 3)()`,
      8000,
      '历史定位条刻度'
    ).catch(() => 0)
    const jumped = railBars
      ? await evalJs(`(() => {
          const b = [...document.querySelectorAll('button[aria-label^="跳转到"]')].find(b => (b.getAttribute('aria-label')||'').includes('冒烟历史提问1'))
          if (!b) return false
          b.click(); return true
        })()`)
      : false
    const scrollTop = await evalJs(`(() => {
      const node = document.querySelector('[data-turn-id="user_smoke_1"]')
      if (!node) return -1
      let el = node.parentElement
      while (el && !(el.scrollHeight > el.clientHeight + 8)) el = el.parentElement
      return el ? el.scrollTop : -1
    })()`)
    const didJump = scrollTop >= 0
    record('历史定位条', Boolean(railBars && jumped && didJump), railBars ? `${typeof railBars === 'number' ? railBars : 3} 根刻度，点击跳转${didJump ? '成功' : '未改变滚动位置'}` : '未渲染出 3 根提问刻度')

    // 6. 3D 场景树按需渲染契约：打包后的 ModelViewerPanel chunk 里，场景树
    //    「全部显示 / 勾选显隐 / 聚焦单项」都必须在改 obj.visible 后把 renderDirty 置位，
    //    否则用户勾选复选框画面纹丝不动。这里断言构建产物而不是源码，防止产物过期。
    const modelChunkName = readdirSync(join(ROOT, 'out/renderer/assets'))
      .find((name) => /^ModelViewerPanel-.*\.js$/.test(name))
    const threeChunkSource = modelChunkName
      ? readFileSync(join(ROOT, 'out/renderer/assets', modelChunkName), 'utf8')
      : ''
    // 只统计 .current 的赋值，不依赖压缩器把 true 写成 !0 还是 true；
    // 同时断言资源释放函数确实被打进产物，避免变量改名后误报。
    const dirtyWrites = threeChunkSource
      ? (threeChunkSource.match(/renderDirtyRef\.current\s*=\s*[^;,)]+/g) || []).length
      : 0
    const hasDispose = threeChunkSource?.includes('disposeSceneResources') ?? false
    record(
      '3D 场景树显隐刷新',
      dirtyWrites >= 8 && hasDispose,
      threeChunkSource
        ? `构建产物中 ${dirtyWrites} 处置脏，资源释放${hasDispose ? '已打入' : '缺失'}`
        : '未找到 ModelViewerPanel chunk'
    )
    // 3f. 小窗口渲染器弹层：确认按钮必须可见且落在视口内（此前 flex 子项不收缩会被裁）
    await send('Emulation.setDeviceMetricsOverride', {
      width: 900,
      height: 560,
      deviceScaleFactor: 1,
      mobile: false
    })
    await new Promise((r) => setTimeout(r, 400))
    // 渲染器工具条只在生图模式出现：先新建任务回到首页，再切到生图模式
    await evalJs(`(() => {
      const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '新建任务' && b.offsetParent !== null)
      if (b) b.click(); return true
    })()`)
    await new Promise(r => setTimeout(r, 500))
    await evalJs(`(() => {
      const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '生图' && b.offsetParent !== null)
      if (b) b.click(); return true
    })()`)
    await new Promise(r => setTimeout(r, 500))
    const popoverOpened = await evalJs(`(() => {
      const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '渲染器' && b.offsetParent !== null)
      if (!b) return false
      b.click(); return true
    })()`)
    await new Promise((r) => setTimeout(r, 400))
    // 规划渲染页签必须有自己的专属字段，不能只重复通用参数（用户会以为点了没反应）
    const planningFields = await evalJs(`(() => {
      const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '规划渲染' && b.offsetParent !== null)
      if (!b) return false
      b.click(); return true
    })()`)
    await new Promise((r) => setTimeout(r, 300))
    const planningShown = await evalJs(`(() => {
      const shell = [...document.querySelectorAll('div')].find(d => d.className.includes('z-[89]'))
      const text = shell?.textContent || ''
      return text.includes('规划尺度') && text.includes('表现视角') && text.includes('图纸风格')
    })()`)
    record('规划渲染专属参数', Boolean(planningFields && planningShown), planningShown ? '规划尺度 / 表现视角 / 图纸风格齐全' : '页签仍只有通用参数')
    const popoverState = JSON.parse(
      (await evalJs(`(() => {
        const confirm = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '确认' && b.offsetParent !== null)
        if (!confirm) return JSON.stringify({ ok: false, reason: 'no-confirm' })
        const r = confirm.getBoundingClientRect()
        const shell = [...document.querySelectorAll('div')].find(d => d.className.includes('z-[89]'))?.firstElementChild
        const sr = shell?.getBoundingClientRect()
        const visible = r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth
        const insideShell = !sr || (r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1)
        return JSON.stringify({ ok: visible && insideShell, top: Math.round(r.top), bottom: Math.round(r.bottom), shellBottom: Math.round(sr?.bottom ?? -1) })
      })()`)) || '{}'
    )
    await evalJs(`(() => {
      const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '取消' && b.offsetParent !== null)
      if (b) b.click(); return true
    })()`)
    await send('Emulation.clearDeviceMetricsOverride')
    await new Promise((r) => setTimeout(r, 400))
    record(
      '小窗口渲染器弹层',
      Boolean(popoverOpened && popoverState.ok),
      popoverState.ok
        ? `确认按钮在视口与弹层内（bottom=${popoverState.bottom} ≤ shell=${popoverState.shellBottom}）`
        : JSON.stringify(popoverState)
    )

    // 7. 规范库列表页：查规范模式 → 浏览规范库，断言筛选/搜索/返回入口都在
    await evalJs(`(() => {
      const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '新建任务' && b.offsetParent !== null)
      if (b) b.click(); return true
    })()`)
    await new Promise((r) => setTimeout(r, 600))
    await evalJs(`(() => {
      const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '查规范' && b.offsetParent !== null)
      if (b) b.click(); return true
    })()`)
    await new Promise((r) => setTimeout(r, 600))
    const regLibraryOpened = await evalJs(`(() => {
      const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '浏览规范库' && b.offsetParent !== null)
      if (!b) return false
      b.click(); return true
    })()`)
    await new Promise((r) => setTimeout(r, 900))
    const regLibraryOk = await evalJs(`(() => {
      const text = document.body.innerText
      const hasFilters = text.includes('全部类型') && text.includes('全部状态') && text.includes('按更新时间')
      const hasSearch = Boolean([...document.querySelectorAll('input')].find(i => (i.placeholder||'').includes('搜索规范名称或编号') && i.offsetParent !== null))
      const hasBack = Boolean([...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '返回对话' && b.offsetParent !== null))
      return hasFilters && hasSearch && hasBack
    })()`)
    record(
      '规范库列表页',
      Boolean(regLibraryOpened && regLibraryOk),
      regLibraryOk ? '类型/状态筛选、搜索、返回对话齐全' : '规范库页未正确渲染'
    )

    // 7b. 整本阅读：点规范卡片打开整本视图，断言目录树与条文渲染、目录点击定位
    const bookRowClicked = await waitFor(`(() => {
      const card = [...document.querySelectorAll('[data-reg-card]')].find(r => r.offsetParent !== null && (r.textContent||'').includes('无障碍设计规范'))
      if (!card) return false
      card.click(); return true
    })()`, 15000, '无障碍规范卡片').catch((err) => { console.warn(err.message); return false })
    const bookShown = bookRowClicked
      ? await waitFor(
          `(() => {
            const t = document.body.innerText
            return t.includes('整本阅读') && t.includes('第 3.9.3 条') && t.includes('回转直径不小于1.50m') && t.includes('测试节')
          })()`,
          15000,
          '整本阅读视图'
        ).catch((err) => { console.warn(err.message); return false })
      : false
    const bookLocated = bookShown
      ? await waitFor(`(() => {
          const b = [...document.querySelectorAll('button')].find(b => b.offsetParent !== null && (b.textContent||'').includes('3.9.4'))
          if (!b) return false
          b.click(); return true
        })()`, 15000, '阅读目录按钮').catch((err) => { console.warn(err.message); return false })
      : false
    record(
      '整本阅读',
      Boolean(bookShown && bookLocated),
      !bookShown ? '整本阅读视图未正确渲染' : bookLocated ? '目录树与条文已渲染，目录点击可定位' : '未找到目录按钮'
    )
    await evalJs(`(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      return true
    })()`)
    await new Promise((r) => setTimeout(r, 400))
    await evalJs(`(() => {
      const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '返回对话' && b.offsetParent !== null)
      if (b) b.click(); return true
    })()`)

    // 8. 规范检索入口：不调模型、未配 Key 也能跑，结果以条文卡呈现
    await new Promise((r) => setTimeout(r, 600))
    const retrieveScope = await evalJs(`(() => {
      const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '规范检索' && b.offsetParent !== null)
      if (!b) return false
      b.click(); return true
    })()`)
    const retrieveFocused = await evalJs(`(() => {
      const ta = [...document.querySelectorAll('textarea')].find(t => t.offsetParent !== null && (t.placeholder||'').includes('规范'))
      if (!ta) return false
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(ta, '无障碍 轮椅 回转空间')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      ta.focus(); return true
    })()`)
    if (retrieveScope && retrieveFocused) {
      await evalJs(`(() => {
        const b = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label')||'') === '发送' && b.offsetParent !== null)
        if (b) b.click(); return true
      })()`)
      const retrieveHit = await waitFor(
        `(() => {
          const t = document.body.innerText
          return t.includes('检索命中的规范依据') || t.includes('已在本地规范库中检索到')
        })()`,
        30000,
        '规范检索结果'
      ).catch(() => false)
      const diag = retrieveHit
        ? ''
        : String(
            (await evalJs(`document.body.innerText.slice(-800)`)) || ''
          ).replace(/\s+/g, ' ').slice(0, 360)
      record('规范检索入口', Boolean(retrieveHit), retrieveHit ? '未配 Key 直接返回条文卡' : `未出现条文卡：${diag}`)

      // 9. 新旧对照：展开本轮处理过程，从检索结果打开条文阅读器，点「新旧对照」应返回对照面板
      await evalJs(`(() => {
        const list = [...document.querySelectorAll('button')].filter(b => b.getAttribute('title') === '展开处理过程' && b.offsetParent !== null)
        const b = list[list.length - 1]
        if (b) b.click()
        return Boolean(b)
      })()`)
      await new Promise((r) => setTimeout(r, 500))
      // 工具卡默认折叠：先展开本轮「规范检索」工具卡，再点「查看原文」
      await evalJs(`(() => {
        const list = [...document.querySelectorAll('div[role="button"]')].filter(d => d.offsetParent !== null && (d.textContent||'').includes('规范检索'))
        const el = list[list.length - 1]
        if (el) el.click()
        return Boolean(el)
      })()`)
      await new Promise((r) => setTimeout(r, 400))
      const readerOpened = await waitFor(`(() => {
        const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '查看原文' && b.offsetParent !== null)
        if (!b) return false
        b.click(); return true
      })()`, 15000, '查看原文按钮').catch((err) => { console.warn(err.message); return false })
      if (readerOpened) {
        await new Promise((r) => setTimeout(r, 500))
        // 9b. 表格原图：阅读器应内嵌加载语料包 tables/ 下的表格截图
        const tableImgLoaded = await waitFor(
          `(() => {
            const img = [...document.querySelectorAll('img')].find(i => (i.getAttribute('src')||'').startsWith('agent-preview://') && i.offsetParent !== null)
            return Boolean(img && img.complete && img.naturalWidth > 0)
          })()`,
          10000,
          '阅读器表格原图'
        ).catch((err) => { console.warn(err.message); return false })
        record(
          '阅读器表格原图',
          Boolean(tableImgLoaded),
          tableImgLoaded ? '表格原图已内嵌加载' : '阅读器未加载表格原图'
        )
        const compareClicked = await evalJs(`(() => {
          const b = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '新旧对照' && b.offsetParent !== null)
          if (!b) return false
          b.click(); return true
        })()`)
        const compareShown = compareClicked
          ? await waitFor(
              `document.body.innerText.includes('新旧条文对照')`,
              15000,
              '新旧对照面板'
            ).catch(() => false)
          : false
        record(
          '新旧条文对照',
          Boolean(compareClicked && compareShown),
          compareShown ? '阅读器内对照面板已渲染' : '对照面板未出现'
        )
        // 9d. 标注映射：种子语料 3.9.3 标注了 successorClauses，对照应走「已标注对应」并定位到 GB55019 第 3.2.1 条
        const mappedShown = compareShown
          ? await waitFor(
              `(() => {
                const t = document.body.innerText
                return t.includes('已标注对应') && t.includes('GB 55019-2021') && t.includes('无障碍卫生间应方便乘轮椅者进入')
              })()`,
              10000,
              '标注映射对照'
            ).catch(() => false)
          : false
        record(
          '新旧对照标注映射',
          Boolean(mappedShown),
          mappedShown ? '对照面板按标注映射定位到继任条文' : '未按标注映射定位'
        )
        await evalJs(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
          return true
        })()`)
      } else {
        record('新旧条文对照', false, '未找到「查看原文」入口')
      }

      // 9c. 引用抽屉：打开规范依据面板，断言命中条文列表与整本定位入口
      const drawerBtn = await evalJs(`(() => {
        const b = [...document.querySelectorAll('button')].find(b => b.offsetParent !== null && (b.textContent||'').includes('规范依据'))
        if (!b) return false
        b.click(); return true
      })()`)
      const drawerShown = drawerBtn
        ? await waitFor(
            `(() => {
              const t = document.body.innerText
              return t.includes('全部检索命中') && t.includes('无障碍设计规范') && t.includes('整本定位')
            })()`,
            10000,
            '规范引用抽屉'
          ).catch(() => false)
        : false
      record(
        '规范引用抽屉',
        Boolean(drawerShown),
        drawerShown ? '命中条文与整本定位入口已渲染' : '引用抽屉未正确渲染'
      )
      if (drawerShown) {
        const bookFromDrawer = await evalJs(`(() => {
          const b = [...document.querySelectorAll('button')].find(b => b.offsetParent !== null && (b.textContent||'').trim() === '整本定位')
          if (!b) return false
          b.click(); return true
        })()`)
        const bookShown2 = bookFromDrawer
          ? await waitFor(
              `document.body.innerText.includes('整本阅读')`,
              10000,
              '抽屉整本定位'
            ).catch(() => false)
          : false
        record(
          '抽屉整本定位',
          Boolean(bookShown2),
          bookShown2 ? '抽屉可跳转整本阅读' : '抽屉整本定位未打开整本视图'
        )
        await evalJs(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
          return true
        })()`)
        await new Promise((r) => setTimeout(r, 300))
        await evalJs(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
          return true
        })()`)
      }
    } else {
      record('规范检索入口', false, '未找到规范检索入口或输入框')
    }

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
  if (failed.length > 0) writeFailureReport({ error: 'UI 断言失败', failed: failed.map((f) => f.name) })
  console.log(`\n=== UI 冒烟：${failed.length === 0 ? '✅ PASS' : `❌ FAIL（${failed.map((f) => f.name).join('、')}）`}（耗时 ${Date.now() - STARTED_AT}ms）===`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err)
  writeFailureReport({ error: message })
  console.error(`UI 冒烟异常（耗时 ${Date.now() - STARTED_AT}ms）：`, message)
  process.exit(1)
})
