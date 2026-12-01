#!/usr/bin/env node
// 离线生成灵感/素材库索引（与设置页「重建索引」同口径，但不计算向量）。
// 用法：
//   node scripts/build-inspiration-index-v2.mjs --folder <灵感库目录> [--out <输出文件>] [--pretty]
// 扫描三类来源：
//   ① catalog.json → asset（素材清单，local_path 相对清单所在目录）
//   ② dataset-photo-render.jsonl（+ dataset-clean.jsonl / typed_indices.json / imgs/）→ recipe
//   ③ 散文件：图片→recipe、模型/HDRI→asset、贴图目录合并为一条 asset
// 生成的 inspiration-index.json 只有关键词元数据；在应用里下载向量模型后再点「重建索引」即可补齐向量。
import { existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png'])
const MODEL_EXTS = new Set(['.glb', '.gltf', '.fbx', '.obj', '.hdr', '.exr'])
const SKIP_NAMES = new Set([
  'inspiration-index.json',
  'inspiration-index-v2.json',
  'catalog.json',
  'dataset-photo-render.jsonl',
  'dataset-clean.jsonl',
  'typed_indices.json'
])

const BUILDING_TYPE_ZH = {
  villa_house: ['独栋住宅', '别墅', '住宅'],
  cityscape: ['城市街景', '城市', '街景'],
  highrise: ['高层建筑', '高层'],
  traditional: ['传统古典', '古典建筑', '传统建筑'],
  futuristic: ['未来科幻', '科幻建筑'],
  commercial: ['商业建筑', '商业'],
  public: ['公共建筑'],
  rural: ['乡村建筑', '乡村'],
  other_arch: ['其他建筑']
}
const STYLE_ZH = {
  photo: ['照片', '摄影', '写实'],
  render: ['渲染图', '效果图', '三维渲染']
}
const CATEGORY_ZH = {
  trees: ['树木', '配景树'],
  plants: ['植物', '绿植'],
  cars: ['汽车', '车辆'],
  people: ['人物', '配景人物'],
  street: ['街道家具', '街具'],
  rocks: ['石头', '岩石'],
  furniture: ['家具'],
  textures: ['贴图', '材质', '纹理'],
  hdri: ['环境光', 'HDRI', '天空光']
}
const PROMPT_KEYWORD_TAGS = [
  [/\bmodern\b/i, '现代'],
  [/\bcontemporary\b/i, '当代'],
  [/\bminimal(ist)?\b/i, '极简'],
  [/\bluxury\b/i, '豪华'],
  [/\bnight\b/i, '夜景'],
  [/\b(dusk|sunset)\b/i, '黄昏'],
  [/\b(dawn|sunrise|morning)\b/i, '清晨'],
  [/\baerial\b/i, '鸟瞰'],
  [/\bsnow\b/i, '雪景'],
  [/\bwooden\b/i, '木质'],
  [/\bglass\b/i, '玻璃'],
  [/\bconcrete\b/i, '混凝土'],
  [/\bbrick\b/i, '砖'],
  [/\bwhite\b/i, '白色']
]

function cleanPromptLead(prompt) {
  const cleaned = String(prompt ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length > 90 ? `${cleaned.slice(0, 90)}…` : cleaned
}

// ---------------------------------------------------------------- 贴图集识别

const CHANNEL_PATTERNS = [
  [/(albedo|base.?color|diffuse|diff)\b/i, 'diffuse'],
  [/(normal|nrm)\b/i, 'normal'],
  [/(roughness|rough)\b/i, 'roughness'],
  [/(metalness|metallic|metal)\b/i, 'metalness'],
  [/(ambient.?occlusion|\bao\b)/i, 'ao'],
  [/(displacement|height|disp)\b/i, 'height'],
  [/(opacity|alpha|mask)\b/i, 'opacity'],
  [/(specular|spec)\b/i, 'specular'],
  [/(emissive|emission)\b/i, 'emissive'],
  [/(arm|orm)\b/i, 'arm']
]
const RESOLUTION_DIR_RE = /^(1|2|4|8|16)k$|^(1024|2048|4096|8192)$/i
const RESOLUTION_K_RE = /(?:^|[^a-z0-9])(1|2|4|8|16)k(?:[^a-z0-9]|$)/i
const RESOLUTION_PX_RE = /(?:^|[^0-9])(1024|2048|4096|8192)(?:[^0-9]|$)/
const GENERIC_TEXTURE_DIRS = new Set(['textures', 'texture', 'maps', 'map', 'tex'])

function detectChannel(fileName) {
  const stem = basename(fileName, extname(fileName))
  for (const [re, name] of CHANNEL_PATTERNS) if (re.test(stem)) return name
  return undefined
}

function parseResolution(text) {
  const k = RESOLUTION_K_RE.exec(text)
  if (k) return Number(k[1]) * 1024
  const px = RESOLUTION_PX_RE.exec(text)
  if (px) return Number(px[1])
  return undefined
}

function isResolutionDirName(name) {
  return RESOLUTION_DIR_RE.test(name.trim())
}

/** 识别一个目录是不是一套 PBR 贴图（直接图片 + 一层分辨率子目录） */
function inspectTextureSet(rootAbs) {
  const items = []
  const visit = (dirAbs, depth) => {
    let entries
    try {
      entries = readdirSync(dirAbs, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const abs = join(dirAbs, entry.name)
      if (entry.isDirectory()) {
        if (depth >= 1 || !isResolutionDirName(entry.name)) continue
        visit(abs, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      if (!IMAGE_EXTS.has(extname(entry.name).toLowerCase())) continue
      items.push({
        abs,
        rel: relative(rootAbs, abs).split('\\').join('/'),
        channel: detectChannel(entry.name),
        res: parseResolution(entry.name) ?? parseResolution(relative(rootAbs, dirAbs))
      })
    }
  }
  visit(rootAbs, 0)

  const channelled = items.filter((i) => i.channel)
  const kinds = new Set(channelled.map((i) => i.channel))
  if (items.length < 2 || kinds.size === 0) return null
  if (kinds.size < 2 && !items.some((i) => i.res)) return null

  const bestByChannel = new Map()
  for (const item of channelled) {
    const prev = bestByChannel.get(item.channel)
    if (!prev || (item.res ?? 0) > (prev.res ?? 0)) bestByChannel.set(item.channel, item)
  }
  const channels = {}
  for (const [name, item] of bestByChannel) channels[name] = item.rel
  const resolutions = [...new Set(items.map((i) => i.res).filter(Boolean))].sort((a, b) => a - b)
  const preview = bestByChannel.get('diffuse')?.abs ?? items[0]?.abs ?? null
  return { channels, resolutions, preview }
}

/** 同一材质的多个分辨率目录合并成一条 */
function mergeTextureCandidates(candidates, folder) {
  const groups = new Map()
  for (const c of candidates) {
    const groupAbs = isResolutionDirName(basename(c.dirAbs)) ? dirname(c.dirAbs) : c.dirAbs
    const list = groups.get(groupAbs) ?? []
    list.push(c)
    groups.set(groupAbs, list)
  }
  const out = []
  for (const [rawGroupAbs, list] of groups) {
    const groupAbs = relative(folder, rawGroupAbs) === '' ? list[0].dirAbs : rawGroupAbs
    const ordered = [...list].sort(
      (a, b) => Math.max(0, ...a.info.resolutions) - Math.max(0, ...b.info.resolutions)
    )
    const channels = {}
    const resolutions = new Set()
    let preview = null
    for (const c of ordered) {
      const prefix = relative(groupAbs, c.dirAbs).split('\\').join('/')
      for (const r of c.info.resolutions) resolutions.add(r)
      for (const [ch, relPath] of Object.entries(c.info.channels)) {
        channels[ch] = prefix ? `${prefix}/${relPath}` : relPath
      }
      if (c.info.preview) preview = c.info.preview
    }
    let title = basename(groupAbs)
    if (GENERIC_TEXTURE_DIRS.has(title.toLowerCase())) title = basename(dirname(groupAbs)) || title
    out.push({
      title,
      localPath: relative(folder, groupAbs).split('\\').join('/'),
      channels,
      resolutions: [...resolutions].sort((a, b) => a - b),
      preview
    })
  }
  return out
}

function parseArgs(argv) {
  const args = { folder: '', out: '', pretty: false }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--folder' || a === '-f') args.folder = argv[++i] ?? ''
    else if (a === '--out' || a === '-o') args.out = argv[++i] ?? ''
    else if (a === '--pretty') args.pretty = true
    else if (a === '--help' || a === '-h') args.help = true
  }
  return args
}

function scanFolder(folder) {
  const records = []
  const errors = []
  const claimed = new Set()
  let datasetConsumed = false
  const rel = (abs) => relative(folder, abs).split('\\').join('/')
  const pushError = (path, err) => {
    errors.push({ path, error: err instanceof Error ? err.message : String(err) })
  }

  // ① catalog.json → asset
  const catalogPath = join(folder, 'catalog.json')
  if (existsSync(catalogPath)) {
    try {
      const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
      for (const a of Array.isArray(catalog) ? catalog : []) {
        const tags = new Set([a.category ?? '', a.format ?? '', '素材'])
        for (const t of CATEGORY_ZH[a.category ?? ''] ?? []) tags.add(t)
        for (const w of String(a.name ?? '').split(/[\s_-]+/)) {
          if (w.trim()) tags.add(w.trim().toLowerCase())
        }
        const rec = {
          id: String(a.id ?? `asset-${records.length}`),
          kind: 'asset',
          title: String(a.name ?? a.id ?? '未命名素材'),
          tags: [...tags].filter(Boolean),
          source: String(a.source ?? '本地素材库')
        }
        if (a.source_url) rec.sourceUrl = a.source_url
        if (a.local_path) {
          const abs = join(folder, a.local_path)
          if (existsSync(abs)) {
            claimed.add(abs)
            rec.localPath = rel(abs)
            if (a.category === 'textures' && statSync(abs).isDirectory()) {
              const info = inspectTextureSet(abs)
              if (info) {
                rec.channels = info.channels
                if (info.resolutions.length > 0) rec.resolutions = info.resolutions
              }
            }
          }
        }
        records.push(rec)
      }
    } catch (err) {
      pushError(catalogPath, err)
    }
  }

  // ② dataset-photo-render.jsonl → recipe
  const prPath = join(folder, 'dataset-photo-render.jsonl')
  if (existsSync(prPath)) {
    datasetConsumed = true
    try {
      const cleanPath = join(folder, 'dataset-clean.jsonl')
      const orderPath = join(folder, 'typed_indices.json')
      const cleanPos = new Map()
      let order = []
      if (existsSync(cleanPath) && existsSync(orderPath)) {
        const cleanLines = readFileSync(cleanPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
        order = JSON.parse(readFileSync(orderPath, 'utf8'))
        cleanLines.forEach((r, i) => {
          if (r.civitai_image_id) cleanPos.set(r.civitai_image_id, i)
        })
      }
      for (const line of readFileSync(prPath, 'utf8').trim().split('\n')) {
        if (!line.trim()) continue
        const r = JSON.parse(line)
        const tags = new Set(['建筑外观', r.style ?? '', r.building_type ?? ''])
        for (const t of STYLE_ZH[r.style ?? ''] ?? []) tags.add(t)
        for (const t of BUILDING_TYPE_ZH[r.building_type ?? ''] ?? []) tags.add(t)
        if (r.base_model) tags.add(String(r.base_model))
        for (const [re, zh] of PROMPT_KEYWORD_TAGS) {
          if (re.test(String(r.prompt ?? ''))) tags.add(zh)
        }
        const rec = {
          id: `civitai-${r.civitai_image_id ?? records.length}`,
          kind: 'recipe',
          title: cleanPromptLead(r.prompt) || `建筑参考图 ${r.civitai_image_id ?? ''}`,
          tags: [...tags].filter(Boolean),
          prompt: String(r.prompt ?? '').slice(0, 1200),
          source: 'Civitai 配方库（本地整理）'
        }
        if (r.style) rec.style = r.style
        if (r.building_type) rec.buildingType = r.building_type
        if (r.image_url) rec.sourceUrl = r.image_url
        const pos = r.civitai_image_id ? cleanPos.get(r.civitai_image_id) : undefined
        if (pos !== undefined && order[pos] !== undefined) {
          const p = join(folder, 'imgs', `${order[pos]}.jpg`)
          if (existsSync(p)) rec.localPath = rel(p)
        }
        records.push(rec)
      }
    } catch (err) {
      pushError(prPath, err)
    }
  }

  // ③ 散文件：先识别贴图集（多分辨率归并成一条 asset），其余图片→recipe、模型/HDRI→asset
  const textureCandidates = []
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      pushError(dir, err)
      return
    }
    if (dir !== folder && !claimed.has(dir)) {
      const info = inspectTextureSet(dir)
      if (info) {
        textureCandidates.push({ dirAbs: dir, info })
        return
      }
    }
    for (const e of entries) {
      const abs = join(dir, e.name)
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue
        if (claimed.has(abs)) continue
        if (datasetConsumed && abs === join(folder, 'imgs')) continue
        walk(abs)
        continue
      }
      if (!e.isFile() || SKIP_NAMES.has(e.name)) continue
      if (claimed.has(abs)) continue
      const ext = extname(e.name).toLowerCase()
      const stem = basename(e.name, ext)
      const tags = new Set()
      for (const seg of rel(dirname(abs)).split('/')) if (seg && seg !== '.') tags.add(seg.toLowerCase())
      for (const w of stem.split(/[\s_-]+/)) if (w.trim()) tags.add(w.trim().toLowerCase())
      if (IMAGE_EXTS.has(ext)) {
        records.push({
          id: `loose-img-${records.length}`,
          kind: 'recipe',
          title: stem,
          tags: [...tags, '参考图'],
          localPath: rel(abs),
          source: '本地素材（文件夹扫描）'
        })
      } else if (MODEL_EXTS.has(ext)) {
        records.push({
          id: `loose-asset-${records.length}`,
          kind: 'asset',
          title: stem,
          tags: [...tags, '素材'],
          localPath: rel(abs),
          source: '本地素材（文件夹扫描）'
        })
      }
    }
  }
  walk(folder)

  for (const merged of mergeTextureCandidates(textureCandidates, folder)) {
    const tags = new Set(['贴图', '材质', '纹理', '素材'])
    for (const seg of merged.localPath.split('/')) if (seg) tags.add(seg.toLowerCase())
    for (const channel of Object.keys(merged.channels)) tags.add(channel)
    for (const res of merged.resolutions) tags.add(res % 1024 === 0 ? `${res / 1024}k` : String(res))
    records.push({
      id: `loose-tex-${records.length}`,
      kind: 'asset',
      title: merged.title,
      tags: [...tags],
      localPath: merged.localPath,
      channels: merged.channels,
      ...(merged.resolutions.length > 0 ? { resolutions: merged.resolutions } : {}),
      source: '本地素材（文件夹扫描）'
    })
  }

  return { records, errors }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || !args.folder) {
    console.log(
      '用法：node scripts/build-inspiration-index-v2.mjs --folder <灵感库目录> [--out <输出文件>] [--pretty]'
    )
    process.exit(args.help ? 0 : 1)
  }
  const folder = resolve(args.folder)
  if (!existsSync(folder) || !statSync(folder).isDirectory()) {
    console.error(`目录不存在：${folder}`)
    process.exit(1)
  }
  const { records, errors } = scanFolder(folder)
  const index = {
    version: 2,
    generatedAt: new Date().toISOString(),
    recordCount: records.length,
    records
  }
  const outPath = resolve(args.out || join(folder, 'inspiration-index.json'))
  const tmpPath = `${outPath}.tmp`
  writeFileSync(tmpPath, JSON.stringify(index, args.pretty ? 2 : undefined), 'utf8')
  renameSync(tmpPath, outPath)

  const recipeCount = records.filter((r) => r.kind === 'recipe').length
  const assetCount = records.filter((r) => r.kind === 'asset').length
  console.log(`索引已写入：${outPath}`)
  console.log(`共 ${records.length} 条（配方 ${recipeCount} / 素材 ${assetCount}）`)
  if (errors.length > 0) {
    console.log(`\n${errors.length} 个文件读取失败（前 10 条）：`)
    for (const e of errors.slice(0, 10)) console.log(`  ${e.path}: ${e.error}`)
  }
  console.log('\n本次不含向量；在应用里下载向量模型后点「重建索引」可补齐语义检索。')
}

main()
