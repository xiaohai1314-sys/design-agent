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

  // ③ 散文件
  const textureDirs = new Set()
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      pushError(dir, err)
      return
    }
    const files = entries.filter((e) => e.isFile())
    const imgFiles = files.filter((f) => IMAGE_EXTS.has(extname(f.name).toLowerCase()))
    const channelLike = imgFiles.filter((f) =>
      /(diffuse|color|albedo|basecolor|normal|roughness|metalness|ao|height|displacement)/i.test(
        f.name
      )
    )
    if (dir !== folder && imgFiles.length >= 2 && channelLike.length >= 1 && !claimed.has(dir)) {
      textureDirs.add(dir)
      const tags = new Set(['贴图', '材质', '纹理', '素材'])
      for (const seg of rel(dir).split('/')) if (seg) tags.add(seg.toLowerCase())
      records.push({
        id: `loose-tex-${records.length}`,
        kind: 'asset',
        title: basename(dir),
        tags: [...tags],
        localPath: rel(dir),
        source: '本地素材（文件夹扫描）'
      })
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
      if (textureDirs.has(dir)) continue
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
