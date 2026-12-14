#!/usr/bin/env node
// 结构约束检查（ADR #13 的机器落地）：文件体积预算 + 类型单一来源 + 提取即删除防线。
// 用法：npm run check:structure
// 冻结线表只能收紧不能放松——想改预算必须改本文件并在提交说明里给出理由。
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// ---------------- 1. 冻结线：点名文件 + 通用兜底 ----------------
const EXACT_BUDGETS = [
  // fn: 'executeTurn' 表示测的是该函数体行数（ADR #13 冻结的是函数不是文件）
  { path: 'src/runtime/index.ts', maxLines: 500, fn: 'executeTurn', fileMaxLines: 664, note: 'executeTurn 与整文件双冻结：只减不增，新逻辑进 turn* / agentLoop 等模块' },
  { path: 'src/main/index.ts', maxLines: 600, note: '新 IPC handler 进 src/main/ipc/ 域模块' },
  { path: 'src/renderer/src/store/useWorkspaceStore.ts', maxLines: 450, note: '新方法进 slices/ 对应切片' },
  { path: 'src/renderer/src/components/PlanReviewModal.tsx', maxLines: 1200, note: '新 UI 进 PlanCanvas / PlanSidePanel / planReviewWidgets' },
  { path: 'src/renderer/src/components/canvas/CanvasBoard.tsx', maxLines: 1700, note: '新交互进 useCanvasDrag / canvasModel，新渲染进 CanvasNodeView / CanvasParts' },
  { path: 'src/renderer/src/components/CalibrationWorkbench.tsx', maxLines: 750, note: '存量巨石已按向导步骤拆入 calibration/（2026-12-04）；新视图进 calibration/ 对应步骤组件' }
]
const DEFAULT_MAX_LINES = 800
// 历史超限文件冻结表（整改前遗留，只减不增）：value 是冻结上限（登记时的实际行数）。
// 新文件不得进入此表；超限即报错；降到 800 行以下后必须从此表移除（不能再退回豁免）。
const LEGACY_FROZEN = new Map([
  ['src/main/ccSwitchService.ts', 951],
  ['src/main/mcpManager.ts', 997],
  ['src/renderer/src/components/AssistantTurnView.tsx', 1743],
  ['src/renderer/src/components/CadViewerPanel.tsx', 1261],
  ['src/renderer/src/components/chat/ComposerCard.tsx', 952],
  ['src/renderer/src/components/layout/WorkspaceSidebar.tsx', 889],
  ['src/renderer/src/components/ModelViewerPanel.tsx', 1042],
  ['src/renderer/src/components/PlanSidePanel.tsx', 941],
  ['src/renderer/src/components/PptWorkbenchPanel.tsx', 1140],
  ['src/renderer/src/components/RightWorkbench.tsx', 1382]
])
const SCAN_DIRS = ['src/runtime', 'src/main', 'src/renderer/src', 'src/preload', 'src/shared']
const EXTS = new Set(['.ts', '.tsx'])

const lineCount = (p) => readFileSync(p, 'utf8').split('\n').filter((l, i, arr) => i < arr.length - 1 || l !== '').length

let violations = 0
const report = (ok, label, detail) => {
  console.log(`${ok ? '✅' : '❌'} ${label}${detail ? ` ${detail}` : ''}`)
  if (!ok) violations++
}

console.log('结构约束检查（ADR #13）\n')
console.log('—— 冻结线（点名文件）——')
function fnLineCount(abs, fnName) {
  // 统一换行：Windows CRLF 下 '}\r' 不等于 '}'，会导致匹配失败却假绿
  const lines = readFileSync(abs, 'utf8').replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((l) => new RegExp(`^(export )?(async )?function ${fnName}\\b`).test(l))
  if (start < 0) return -1
  // 函数体以首个行首为 '}' 的行结束（本项目 prettier 风格保证顶层闭合一律顶格）
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i] === '}') return i - start + 1
  }
  return -1
}

for (const b of EXACT_BUDGETS) {
  const abs = join(root, b.path)
  if (!existsSync(abs)) {
    // 点名文件被删除/改名：预算表需要同步更新，不算违规但提示
    report(true, b.path, '（文件不存在，请同步更新预算表）')
    continue
  }
  const n = b.fn ? fnLineCount(abs, b.fn) : lineCount(abs)
  const label = b.fn ? `${b.path} 的 ${b.fn}()` : b.path
  if (n < 0) {
    // 点名函数找不到定义：预算表与实际代码已脱节，必须报错，不能静默放行
    report(false, label, '（未找到定义，请同步更新预算表）')
    continue
  }
  const ok = n <= b.maxLines
  report(ok, label, `${n} / ${b.maxLines} 行${ok ? '' : ` —— ${b.note}`}`)
  if (b.fn && b.fileMaxLines !== undefined) {
    const fileLines = lineCount(abs)
    const fileOk = fileLines <= b.fileMaxLines
    report(fileOk, `${b.path} 整文件`, `${fileLines} / ${b.fileMaxLines} 行${fileOk ? '' : ' —— 新逻辑进 turn* / agentLoop 等模块'}`)
  }
}

console.log(`\n—— 通用兜底（所有源文件 ≤ ${DEFAULT_MAX_LINES} 行）——`)
const oversized = []
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'out') continue
      walk(full)
    } else if (EXTS.has(entry.name.slice(entry.name.lastIndexOf('.')))) {
      const n = lineCount(full)
      if (n > DEFAULT_MAX_LINES) {
        const rel = relative(root, full).replace(/\\/g, '/')
        // 点名文件已在上面按自己的预算检查过，这里跳过
        if (!EXACT_BUDGETS.some((b) => b.path === rel) && !LEGACY_FROZEN.has(rel)) oversized.push({ rel, n })
      }
    }
  }
}
for (const d of SCAN_DIRS) walk(join(root, d))
console.log(`（历史超限文件冻结上限 ${LEGACY_FROZEN.size} 个，只减不增；降到 ${DEFAULT_MAX_LINES} 行以下须从表中移除）`)
if (oversized.length === 0) {
  report(true, `新文件全部 ≤ ${DEFAULT_MAX_LINES} 行`)
} else {
  report(false, `${oversized.length} 个文件超出 ${DEFAULT_MAX_LINES} 行：`)
  for (const f of oversized) console.log(`    ${f.rel}（${f.n} 行）—— 请拆分或在此登记点名预算并说明理由`)
}
const frozenProblems = []
for (const [rel, cap] of LEGACY_FROZEN) {
  const abs = join(root, rel)
  if (!existsSync(abs)) {
    frozenProblems.push(`${rel}（文件不存在，请从冻结表移除）`)
    continue
  }
  const n = lineCount(abs)
  if (n > cap) frozenProblems.push(`${rel}（${n} 行，超出冻结上限 ${cap} —— 新逻辑请进新模块）`)
  else if (n <= DEFAULT_MAX_LINES) frozenProblems.push(`${rel}（已降至 ${n} 行，请从冻结表移除）`)
}
if (frozenProblems.length === 0) {
  report(true, '历史超限文件均未超过冻结上限')
} else {
  report(false, `${frozenProblems.length} 个历史文件冻结状态需处理：`)
  for (const p of frozenProblems) console.log(`    ${p}`)
}

// ---------------- 2. 类型单一来源（防 WorkspaceState 副本类残留） ----------------
console.log('\n—— 类型单一来源 ——')
// owner：该类型必须真实定义在 owner 文件（校验存在，否则守卫指向空处=假守卫）；
// absent：该类型应已被删除，任何文件（包括原定义处）都不得再定义。
const UNIQUE_TYPES = [
  { name: 'WorkspaceState', owner: 'src/renderer/src/store/workspaceState.ts' },
  { name: 'ThreadSlice', owner: 'src/renderer/src/store/workspaceState.ts' },
  { name: 'DragState', owner: 'src/renderer/src/components/canvas/canvasModel.ts', scope: 'src/renderer/src/components/canvas' },
  { name: 'RoofDraw', owner: 'src/renderer/src/components/planReviewShared.ts' },
  { name: 'SiteDraw', owner: 'src/renderer/src/components/planReviewShared.ts' },
  { name: 'SideTab', owner: 'src/renderer/src/components/planReviewShared.ts' },
  { name: 'CanvasPendingAiJob', owner: 'src/renderer/src/components/canvas/CanvasActionNodes.tsx' },
  // 以下类型已抽取合并、源码中不应再出现；任何文件定义即违规（含原名与改名副本）
  { name: 'PendingAiJob', absent: true },
  { name: 'LocalEditPendingJob', absent: true }
]
const typeDefRe = (name) => new RegExp(`^(?:export )?(?:interface|type) ${name}[ =<{]`, 'm')
/** 在指定目录里找类型定义，返回命中文件列表（skipFile 用于 owner 自身豁免） */
const findTypeDefs = (name, scanDirs, skipFile) => {
  const re = typeDefRe(name)
  const hits = []
  const walkTypes = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walkTypes(full)
      else if (EXTS.has(entry.name.slice(entry.name.lastIndexOf('.')))) {
        const rel = relative(root, full).replace(/\\/g, '/')
        if (rel === skipFile) continue
        if (re.test(readFileSync(full, 'utf8'))) hits.push(rel)
      }
    }
  }
  for (const d of scanDirs) walkTypes(join(root, d))
  return hits
}
for (const t of UNIQUE_TYPES) {
  if (t.absent) {
    const hits = findTypeDefs(t.name, SCAN_DIRS, null)
    if (hits.length === 0) report(true, t.name, '已删除（任何文件均未定义）')
    else {
      report(false, `${t.name} 应已删除，但存在 ${hits.length} 份定义：`)
      for (const h of hits) console.log(`    ${h}`)
    }
    continue
  }
  // owner 必须真实定义该类型，否则这条守卫是假的
  const ownerHasType = typeDefRe(t.name).test(readFileSync(join(root, t.owner), 'utf8'))
  if (!ownerHasType) {
    report(false, `${t.name} 守卫失效`, `owner 文件 ${t.owner} 里没有该类型定义（守卫指向空处，请修正清单）`)
    continue
  }
  const dups = findTypeDefs(t.name, t.scope ? [t.scope] : SCAN_DIRS, t.owner)
  if (dups.length === 0) report(true, `${t.name}`, `唯一定义 ${t.owner}`)
  else {
    report(false, `${t.name} 存在 ${dups.length} 份额外定义（唯一来源应为 ${t.owner}）：`)
    for (const d of dups) console.log(`    ${d}`)
  }
}

// ---------------- 3. 提取即删除防线：跨文件重复的顶层函数体 ----------------
// 粗粒度：同一顶层函数名在两个文件都有 function 定义 → 报错（WorkspaceState 案例的函数版）。
console.log('\n—— 函数重复定义（提取即删除）——')
const fnMap = new Map()
for (const d of SCAN_DIRS) {
  const walkFns = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walkFns(full)
      else if (EXTS.has(entry.name.slice(entry.name.lastIndexOf('.')))) {
        const rel = relative(root, full).replace(/\\/g, '/')
        const src = readFileSync(full, 'utf8')
        // 允许行首块注释（如 `/** ... */function`）与 async，避免同线注释或异步函数漏检
        for (const m of src.matchAll(/^(?:\/\*[\s\S]*?\*\/\s*)?(?:export )?(?:async )?function (\w+)/gm)) {
          if (!fnMap.has(m[1])) fnMap.set(m[1], [])
          fnMap.get(m[1]).push(rel)
        }
      }
    }
  }
  walkFns(join(root, d))
}
// 既有小工具重复登记（语义各不相同的小函数，归并属独立工作项；新出现的重复不在清单即报错）
const FN_ALLOWLIST = new Set([
  'withTimeout',        // ark/comfy 两个图片通道各自的超时包装
  'tokenizeQuery',      // 灵感检索与全文检索各自的分词实现
  'sha256Buffer',       // 规范语料与技能同步各自的哈希
  'formatBytes',        // 画布模型与三处列表视图的字节数展示
  'decodeBase64ToUint8', // office / ppt 两个预览器的解码
  'normPath'            // ppt 面板与文件快照的路径归一
])
const dupFns = [...fnMap.entries()].filter(([name, files]) => files.length > 1 && !/^(S|_|min|max)$/.test(name) && !FN_ALLOWLIST.has(name))
if (dupFns.length === 0) {
  report(true, '无跨文件重复的顶层 function 定义')
} else {
  report(false, `${dupFns.length} 个函数名在多个文件重复定义（提取后忘了删旧份）：`)
  for (const [name, files] of dupFns) console.log(`    ${name}: ${files.join(', ')}`)
}

console.log(violations === 0 ? '\n结构约束全部通过。' : `\n共 ${violations} 项违规，详见 ADR #13。`)
process.exitCode = violations === 0 ? 0 : 1
