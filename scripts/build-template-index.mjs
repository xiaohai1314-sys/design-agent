#!/usr/bin/env node
// 把建筑学长官方提示词模版（agent-prompts/manifest.json 中 source==="official" 的记录）
// 抽成纯文本资源，两处产出：
//   1) 内置 JSON：src/renderer/src/config/promptTemplates.json（画布 generate 节点填词抽屉用）
//   2) 技能词源：resources/skills/image-prompt-rewrite/references/templates/*.md
//      ——按 catalogs 一级分类拆 Markdown 分片 + index.md，供 image-prompt-rewrite 技能
//      在 Step 3.5 按场景/领域查官方成品词作改写底稿（模版库降级为卡片体系词源）。
// 只保留文本字段（id/name/model/category/catalogs/prompt），不含任何图片字段——
// LI 定：按学长方式只嵌入提示词文本，不要图片。
//
// 用法：
//   node scripts/build-template-index.mjs [--manifest <manifest.json 路径>]
//                                         [--out <renderer JSON 输出路径>]
//                                         [--skill-out <技能分片输出目录>]
// 默认 manifest = ~/workspace/agent-prompts/manifest.json。
// 在 LI 机器上对自己的 agent-prompts 目录重跑即可同时刷新两处产出。
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** 一级分类条数超过此阈值时，技能分片再按二级分类细拆，控制单文件体积 */
export const SKILL_SPLIT_THRESHOLD = 80

function topSegment(rec, idx) {
  const fromCatalogs = rec?.catalogs?.[0]?.[idx]
  if (typeof fromCatalogs === 'string' && fromCatalogs.trim()) return fromCatalogs.trim()
  const seg = typeof rec?.category === 'string' ? rec.category.split('/')[idx] : ''
  return typeof seg === 'string' ? seg.trim() : ''
}

/** 模版的一级分类（catalogs 首路径首段，回退 category 首段，再回退「未分类」） */
export function templateTopCategoryOf(rec) {
  return topSegment(rec, 0) || '未分类'
}

/** 模版的二级分类（可能为空串） */
export function templateSecondCategoryOf(rec) {
  return topSegment(rec, 1)
}

function sanitizeFileStem(s) {
  return (
    String(s)
      .replace(/[\\/:*?"<>|]/g, '-')
      .replace(/\s+/g, '-')
      .replace(/^-+|-+$/g, '') || '未分类'
  )
}

function byNameThenId(a, b) {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1
  if (a.id !== b.id) return a.id < b.id ? -1 : 1
  return 0
}

/**
 * 把模版列表拆成技能分片分组：按一级分类成组；组内条数超过 SKILL_SPLIT_THRESHOLD
 * 时再按二级分类细拆（无二级分类的归「其他」）。返回按 fileName 排序的
 * [{ title, fileName, entries }]，组内条目按名称/ id 排序，确定性输出。
 */
export function groupTemplatesForSkill(templates) {
  const byTop = new Map()
  for (const t of templates) {
    const top = templateTopCategoryOf(t)
    if (!byTop.has(top)) byTop.set(top, [])
    byTop.get(top).push(t)
  }
  const groups = []
  for (const [top, list] of byTop) {
    if (list.length > SKILL_SPLIT_THRESHOLD) {
      const bySecond = new Map()
      for (const t of list) {
        const second = templateSecondCategoryOf(t) || '其他'
        if (!bySecond.has(second)) bySecond.set(second, [])
        bySecond.get(second).push(t)
      }
      for (const [second, entries] of bySecond) {
        groups.push({
          title: `${top} / ${second}`,
          fileName: `${sanitizeFileStem(top)}-${sanitizeFileStem(second)}.md`,
          entries: [...entries].sort(byNameThenId)
        })
      }
    } else {
      groups.push({
        title: top,
        fileName: `${sanitizeFileStem(top)}.md`,
        entries: [...list].sort(byNameThenId)
      })
    }
  }
  groups.sort((a, b) => (a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0))
  return groups
}

function promptBlock(prompt) {
  // 模版正文若含 ``` 则退回引用块，避免围栏被正文打断（当前数据无此情况）
  if (!prompt.includes('```')) return ['```text', prompt, '```'].join('\n')
  return prompt
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n')
}

/** 渲染一个分类分片的 Markdown 全文 */
export function renderSkillTemplateFile(group) {
  const lines = [
    `# 官方提示词模版 · ${group.title}`,
    '',
    '> 建筑学长官方模版库成品词分片，由 scripts/build-template-index.mjs 生成，请勿手改（刷新方式：重跑该脚本）。',
    '> 用法见 SKILL.md「Step 3.5：查模版库」：命中后以成品词为底稿，按图角色映射校正「图1/图2」指代、叠加用户要求后使用。',
    '',
    `共 ${group.entries.length} 条。`,
    ''
  ]
  for (const t of group.entries) {
    lines.push(
      `## ${t.name}`,
      '',
      `- 绑定模型：${t.model || '（未标注）'}`,
      `- 分类：${t.category || group.title.replace(' / ', '/')}`,
      '',
      promptBlock(t.prompt),
      ''
    )
  }
  return lines.join('\n')
}

/** 渲染分片目录的索引 Markdown 全文 */
export function renderSkillTemplateIndex(groups) {
  const total = groups.reduce((s, g) => s + g.entries.length, 0)
  const lines = [
    '# 官方提示词模版索引（references/templates）',
    '',
    `> 由 scripts/build-template-index.mjs 生成，请勿手改。共 ${total} 条官方模版、${groups.length} 个分片文件。`,
    '> 拆分规则：按模版一级分类成文件；一级分类条数超过 ' +
      `${SKILL_SPLIT_THRESHOLD} 条时再按二级分类细拆。`,
    '> 查词方法见 SKILL.md「Step 3.5：查模版库」：先按场景→分类对照定位文件，再在文件内按名称/用途匹配。',
    '',
    '| 分类 | 文件 | 条数 |',
    '| --- | --- | ---: |'
  ]
  for (const g of groups) lines.push(`| ${g.title} | \`${g.fileName}\` | ${g.entries.length} |`)
  lines.push('')
  return lines.join('\n')
}

/** 从 manifest 原始数组抽 official 模版（去重、去空提示词），renderer 与技能共用 */
export function extractOfficialTemplates(raw) {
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
  return templates
}

function main() {
  const args = process.argv.slice(2)
  const argValue = (flag) => {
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
  const skillOutDir = resolve(
    argValue('--skill-out') ??
      join(repoRoot, 'resources/skills/image-prompt-rewrite/references/templates')
  )

  const raw = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (!Array.isArray(raw)) {
    console.error(`manifest 不是数组：${manifestPath}`)
    process.exit(1)
  }
  const templates = extractOfficialTemplates(raw)

  writeFileSync(outPath, JSON.stringify(templates) + '\n', 'utf8')
  console.log(
    `official 模版 ${templates.length} 条 → ${outPath}（${(JSON.stringify(templates).length / 1024).toFixed(0)} KB 紧凑计）`
  )

  // 技能分片：目录为纯生成物，先清掉旧的 .md 再全量重写，避免分类改名后残留陈旧分片
  mkdirSync(skillOutDir, { recursive: true })
  for (const f of readdirSync(skillOutDir)) {
    if (f.endsWith('.md')) rmSync(join(skillOutDir, f))
  }
  const groups = groupTemplatesForSkill(templates)
  let bytes = 0
  for (const g of groups) {
    const content = renderSkillTemplateFile(g)
    bytes += Buffer.byteLength(content, 'utf8')
    writeFileSync(join(skillOutDir, g.fileName), content, 'utf8')
  }
  const indexContent = renderSkillTemplateIndex(groups)
  bytes += Buffer.byteLength(indexContent, 'utf8')
  writeFileSync(join(skillOutDir, 'index.md'), indexContent, 'utf8')
  console.log(
    `技能分片 ${groups.length} 个文件 + index.md → ${skillOutDir}（合计 ${(bytes / 1024).toFixed(0)} KB）`
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
