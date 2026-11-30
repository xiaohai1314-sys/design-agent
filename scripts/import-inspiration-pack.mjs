#!/usr/bin/env node
// 把下载好的素材包整理进灵感库目录，并写入/合并 catalog.json（标题、分类、来源）。
// 用法：
//   node scripts/import-inspiration-pack.mjs --src <素材包目录> --lib <灵感库目录>
//        [--name <库内子目录名>] [--category furniture|textures|hdri|trees|plants|cars|people|street|rocks]
//        [--source <来源说明>] [--source-url <链接>] [--move] [--force] [--dry-run]
// 行为：
//   - 默认复制（--move 移动）；保留包内目录结构，目标为 <lib>/<name>/
//   - 模型 / HDRI / 贴图目录写入 catalog.json；纯图片包不写（重建索引时会按散图算配方）
//   - 已有 catalog.json 会按 local_path 去重合并
// 导入后运行：npm run inspiration:index -- --folder <灵感库目录>
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png'])
const MODEL_EXTS = new Set(['.glb', '.gltf', '.fbx', '.obj'])
const HDRI_EXTS = new Set(['.hdr', '.exr'])
const CATEGORIES = new Set([
  'trees',
  'plants',
  'cars',
  'people',
  'street',
  'rocks',
  'furniture',
  'textures',
  'hdri'
])
const JUNK_DIRS = new Set(['.git', 'node_modules', '__MACOSX'])
const JUNK_FILES = new Set([
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  'catalog.json',
  'inspiration-index.json',
  'inspiration-index-v2.json'
])
const CHANNEL_RE =
  /(diffuse|color|albedo|basecolor|normal|roughness|metalness|ao|height|displacement)/i

function parseArgs(argv) {
  const args = {
    src: '',
    lib: '',
    name: '',
    category: '',
    source: '本地导入',
    sourceUrl: '',
    move: false,
    force: false,
    dryRun: false
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--src' || a === '-s') args.src = argv[++i] ?? ''
    else if (a === '--lib' || a === '-l') args.lib = argv[++i] ?? ''
    else if (a === '--name' || a === '-n') args.name = argv[++i] ?? ''
    else if (a === '--category' || a === '-c') args.category = argv[++i] ?? ''
    else if (a === '--source') args.source = argv[++i] ?? ''
    else if (a === '--source-url') args.sourceUrl = argv[++i] ?? ''
    else if (a === '--move') args.move = true
    else if (a === '--force') args.force = true
    else if (a === '--dry-run') args.dryRun = true
    else if (a === '--help' || a === '-h') args.help = true
  }
  return args
}

function slugify(text) {
  return String(text || '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function toPosix(p) {
  return p.split('\\').join('/')
}

function listFiles(root, acc = []) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (JUNK_DIRS.has(entry.name)) continue
      listFiles(join(root, entry.name), acc)
    } else if (entry.isFile()) {
      if (JUNK_FILES.has(entry.name)) continue
      acc.push(join(root, entry.name))
    }
  }
  return acc
}

/** 目录本身是不是一套贴图（≥2 张图且至少一张是通道图） */
function isTextureDir(dir) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return false
  }
  const names = entries.filter((e) => e.isFile()).map((e) => e.name)
  if (names.some((n) => MODEL_EXTS.has(extname(n).toLowerCase()) || HDRI_EXTS.has(extname(n).toLowerCase()))) {
    return false
  }
  const images = names.filter((n) => IMAGE_EXTS.has(extname(n).toLowerCase()))
  return images.length >= 2 && images.some((n) => CHANNEL_RE.test(n))
}

function listTextureDirs(root) {
  const dirs = []
  const walk = (dir, isRoot) => {
    if (!isRoot && isTextureDir(dir)) {
      dirs.push(dir)
      return
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || JUNK_DIRS.has(entry.name)) continue
      walk(join(dir, entry.name), false)
    }
  }
  walk(root, true)
  // 根目录本身是贴图集（包就是一套材质）也算一条
  if (isTextureDir(root)) dirs.push(root)
  return [...new Set(dirs)]
}

function insideAny(target, dirs) {
  return dirs.some((d) => target === d || target.startsWith(d + (process.platform === 'win32' ? '\\' : '/')))
}

function inferEntries(destRoot, name, category) {
  const entries = []
  const textureDirs = listTextureDirs(destRoot)
  const textureRel = new Set(textureDirs.map((d) => toPosix(relative(destRoot, d))))
  for (const dir of textureDirs) {
    const rel = toPosix(relative(destRoot, dir))
    entries.push({
      name: basename(dir),
      category: 'textures',
      format: 'folder',
      local_path: rel ? `${name}/${rel}` : name
    })
  }
  for (const file of listFiles(destRoot)) {
    if (insideAny(file, textureDirs)) continue
    const ext = extname(file).toLowerCase()
    const isModel = MODEL_EXTS.has(ext)
    const isHdri = HDRI_EXTS.has(ext)
    if (!isModel && !isHdri) continue
    const stem = basename(file, ext)
    entries.push({
      name: stem,
      category: category || (isHdri ? 'hdri' : 'furniture'),
      format: ext.replace('.', ''),
      local_path: `${name}/${toPosix(relative(destRoot, file))}`
    })
  }
  return entries
}

function readPackCatalog(srcRoot, name) {
  const p = join(srcRoot, 'catalog.json')
  if (!existsSync(p)) return null
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8'))
    if (!Array.isArray(parsed)) return null
    return parsed
      .filter((e) => e && e.local_path)
      .map((e, i) => ({
        id: String(e.id ?? `import-${i}`),
        name: String(e.name ?? e.id ?? `素材 ${i + 1}`),
        category: String(e.category ?? 'furniture'),
        format: String(
          e.format ?? (extname(String(e.local_path)).replace('.', '') || 'folder')
        ),
        source: String(e.source ?? ''),
        ...(e.source_url ? { source_url: String(e.source_url) } : {}),
        local_path: `${name}/${toPosix(String(e.local_path)).replace(/^\.?\//, '')}`
      }))
  } catch {
    return null
  }
}

function mergeCatalog(libRoot, newEntries, source, sourceUrl) {
  const catalogPath = join(libRoot, 'catalog.json')
  let existing = []
  if (existsSync(catalogPath)) {
    try {
      const parsed = JSON.parse(readFileSync(catalogPath, 'utf8'))
      if (Array.isArray(parsed)) existing = parsed
    } catch {
      // 旧清单损坏时不覆盖，直接报错让用户处理
      throw new Error(`现有 catalog.json 无法解析：${catalogPath}`)
    }
  }
  const byPath = new Map(existing.map((e) => [String(e.local_path ?? ''), e]))
  for (const entry of newEntries) {
    byPath.set(entry.local_path, {
      id: entry.id ?? `import-${slugify(entry.local_path)}`,
      name: entry.name,
      category: entry.category,
      format: entry.format,
      source: entry.source || source,
      ...(entry.source_url || sourceUrl ? { source_url: entry.source_url || sourceUrl } : {}),
      local_path: entry.local_path
    })
  }
  return { catalogPath, entries: [...byPath.values()] }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || !args.src || !args.lib) {
    console.log(
      '用法：node scripts/import-inspiration-pack.mjs --src <素材包目录> --lib <灵感库目录> [--name 子目录] [--category 分类] [--source 来源] [--source-url 链接] [--move] [--force] [--dry-run]'
    )
    process.exit(args.help ? 0 : 1)
  }
  if (args.category && !CATEGORIES.has(args.category)) {
    console.error(`--category 只能是：${[...CATEGORIES].join(' / ')}`)
    process.exit(1)
  }
  const src = resolve(args.src)
  const lib = resolve(args.lib)
  if (!existsSync(src) || !statSync(src).isDirectory()) {
    console.error(`素材包目录不存在：${src}`)
    process.exit(1)
  }
  const name = slugify(args.name || basename(src))
  if (!name) {
    console.error('无法确定库内子目录名，请用 --name 指定')
    process.exit(1)
  }
  const dest = join(lib, name)
  if (existsSync(dest) && readdirSync(dest).length > 0 && !args.force) {
    console.error(`目标目录已存在且不为空：${dest}（加 --force 覆盖）`)
    process.exit(1)
  }

  const files = listFiles(src)
  const packCatalog = readPackCatalog(src, name)
  const inferred = packCatalog ?? inferEntries(src, name, args.category)

  if (args.dryRun) {
    console.log(`[dry-run] ${files.length} 个文件 → ${dest}`)
    console.log(`[dry-run] catalog 条目 ${inferred.length} 条：`)
    for (const e of inferred) console.log(`  ${e.category.padEnd(10)} ${e.local_path}`)
    return
  }

  mkdirSync(dest, { recursive: true })
  if (args.force && existsSync(dest)) {
    // 覆盖时先清空，避免旧文件残留
    for (const entry of readdirSync(dest)) rmSync(join(dest, entry), { recursive: true, force: true })
  }
  for (const file of files) {
    const rel = relative(src, file)
    const target = join(dest, rel)
    mkdirSync(dirname(target), { recursive: true })
    if (args.move) {
      try {
        renameSync(file, target)
      } catch {
        copyFileSync(file, target)
        rmSync(file, { force: true })
      }
    } else {
      copyFileSync(file, target)
    }
  }

  const { catalogPath, entries } = mergeCatalog(lib, inferred, args.source, args.sourceUrl)
  const tmp = `${catalogPath}.tmp`
  writeFileSync(tmp, JSON.stringify(entries, null, 2), 'utf8')
  renameSync(tmp, catalogPath)

  const imageCount = files.filter((f) => IMAGE_EXTS.has(extname(f).toLowerCase())).length
  console.log(`已导入 ${files.length} 个文件 → ${dest}`)
  console.log(`catalog.json：新增/更新 ${inferred.length} 条，当前共 ${entries.length} 条`)
  if (inferred.length === 0 && imageCount > 0) {
    console.log('这个包只有图片，没有写 catalog（重建索引时会按散图算配方）。')
  }
  console.log(`\n下一步：npm run inspiration:index -- --folder "${lib}"`)
}

main()
