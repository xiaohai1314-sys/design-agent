#!/usr/bin/env node
// 把建筑学长官方提示词模版（agent-prompts/manifest.json 中 source==="official" 的记录）
// 抽成纯文本 JSON 内置资源 src/renderer/src/config/promptTemplates.json。
// 只保留文本字段（id/name/model/category/catalogs/prompt），不含任何图片字段——
// LI 定：按学长方式只嵌入提示词文本，不要图片。
//
// 用法：
//   node scripts/build-template-index.mjs [--manifest <manifest.json 路径>] [--out <输出路径>]
// 默认 manifest = ~/workspace/agent-prompts/manifest.json，默认 out = 本仓 config 目录。
// 在 LI 机器上对自己的 agent-prompts 目录重跑即可刷新内置模版。
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
function argValue(flag) {
  const i = args.indexOf(flag)
  return i >= 0 && args[i + 1] ? args[i + 1] : null
}

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifestPath = resolve(
  argValue('--manifest') ?? join(homedir(), 'workspace/agent-prompts/manifest.json')
)
const outPath = resolve(
  argValue('--out') ?? join(repoRoot, 'src/renderer/src/config/promptTemplates.json')
)

const raw = JSON.parse(readFileSync(manifestPath, 'utf8'))
if (!Array.isArray(raw)) {
  console.error(`manifest 不是数组：${manifestPath}`)
  process.exit(1)
}

const seen = new Set()
const templates = []
for (const rec of raw) {
  if (!rec || rec.source !== 'official') continue
  if (typeof rec.id !== 'string' || !rec.id || seen.has(rec.id)) continue
  const prompt = typeof rec.prompt === 'string' ? rec.prompt.trim() : ''
  if (!prompt) continue
  seen.add(rec.id)
  templates.push({
    id: rec.id,
    name: typeof rec.name === 'string' ? rec.name : '',
    model: typeof rec.model === 'string' ? rec.model : '',
    category: typeof rec.category === 'string' ? rec.category : '',
    catalogs: Array.isArray(rec.catalogs)
      ? rec.catalogs
          .filter((c) => Array.isArray(c))
          .map((c) => c.filter((s) => typeof s === 'string'))
      : [],
    prompt
  })
}

writeFileSync(outPath, JSON.stringify(templates) + '\n', 'utf8')
console.log(
  `official 模版 ${templates.length} 条 → ${outPath}（${(JSON.stringify(templates).length / 1024).toFixed(0)} KB 紧凑计）`
)
