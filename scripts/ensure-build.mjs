#!/usr/bin/env node
/**
 * 构建产物新鲜度守卫：源码/配置比 out/ 新（或产物缺失）时自动重新构建。
 * 让 test:replay / test:ui 永远针对最新产物跑，避免拿过期 out/ 回放时
 * 出现误导性的「回放超时 / 应用未启动成功」。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outputs = [
  'out/main/index.js',
  'out/main/runtime.js',
  'out/preload/index.js',
  'out/renderer/index.html'
]
const inputs = [
  'package.json',
  'electron.vite.config.ts',
  'electron.vite.config.mts',
  'electron.vite.config.js',
  'tsconfig.json',
  'tsconfig.node.json',
  'tsconfig.web.json'
]

let newest = 0
let newestFile = ''
const consider = (p) => {
  try {
    const m = statSync(p).mtimeMs
    if (m > newest) {
      newest = m
      newestFile = relative(root, p)
    }
  } catch {
    /* 配置不存在则跳过 */
  }
}
for (const f of inputs) consider(join(root, f))
const walk = (dir) => {
  let entries = []
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (e.name !== 'node_modules') walk(join(dir, e.name))
    } else {
      consider(join(dir, e.name))
    }
  }
}
walk(join(root, 'src'))

const missing = outputs.filter((o) => !existsSync(join(root, o)))
let oldestOutput = Infinity
let oldestOutputPath = ''
for (const o of outputs) {
  if (missing.includes(o)) continue
  const m = statSync(join(root, o)).mtimeMs
  if (m < oldestOutput) {
    oldestOutput = m
    oldestOutputPath = o
  }
}

if (missing.length === 0 && newest <= oldestOutput) {
  console.log('[ensure-build] 构建产物已是最新，跳过重建')
  process.exit(0)
}

console.log(
  `[ensure-build] ${missing.length ? `缺少产物：${missing.join(', ')}` : `源码 ${newestFile} 比产物 ${oldestOutputPath} 新`}，先执行构建…`
)
const r = spawnSync('npm run build', {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32'
})
if (r.status !== 0) {
  console.error('[ensure-build] 构建失败，无法保证测试针对最新产物')
  process.exit(r.status ?? 1)
}
