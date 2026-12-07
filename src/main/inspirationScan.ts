import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import type { Dirent } from 'node:fs'
import type { InspirationIndexRecord } from '@shared/protocol'
import { isPathWithinRoot } from '@shared/workspacePaths'

const BUILDING_TYPE_ZH: Record<string, string[]> = {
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
const STYLE_ZH: Record<string, string[]> = {
  photo: ['照片', '摄影', '写实'],
  render: ['渲染图', '效果图', '三维渲染']
}
const CATEGORY_ZH: Record<string, string[]> = {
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
const PROMPT_KEYWORD_TAGS: [RegExp, string][] = [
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

function cleanPromptLead(prompt: unknown): string {
  const cleaned = String(prompt ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length > 90 ? `${cleaned.slice(0, 90)}…` : cleaned
}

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

/** 贴图通道识别：文件名里的通道词 → 标准通道名（顺序敏感，metalness 先于 metal） */
const CHANNEL_PATTERNS: [RegExp, string][] = [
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
/** 贴图集里常见的泛化目录名，作标题时退回上一级 */
const GENERIC_TEXTURE_DIRS = new Set(['textures', 'texture', 'maps', 'map', 'tex'])
function detectChannel(fileName: string): string | undefined {
  const stem = basename(fileName, extname(fileName))
  for (const [re, name] of CHANNEL_PATTERNS) if (re.test(stem)) return name
  return undefined
}
function parseResolution(text: string): number | undefined {
  const k = RESOLUTION_K_RE.exec(text)
  if (k) return Number(k[1]) * 1024
  const px = RESOLUTION_PX_RE.exec(text)
  if (px) return Number(px[1])
  return undefined
}
function isResolutionDirName(name: string): boolean {
  return RESOLUTION_DIR_RE.test(name.trim())
}
interface TextureSetInfo {
  /** 通道 → 相对 rootAbs 的文件路径（每个通道取分辨率最高的那份） */
  channels: Record<string, string>
  resolutions: number[]
  preview: string | null
  fileCount: number
}
/**
 * 识别一个目录是不是一套 PBR 贴图：直接图片 + 一层分辨率子目录（1K/2K/4K…）。
 * 要求至少两张图且命中两个不同通道，或带分辨率标记，避免把普通参考图目录误判成贴图集。
 */
function inspectTextureSet(rootAbs: string): TextureSetInfo | null {
  interface Item {
    abs: string
    rel: string
    channel?: string
    res?: number
  }
  const items: Item[] = []
  const visit = (dirAbs: string, depth: number): void => {
    let entries: Dirent[]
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
  const bestByChannel = new Map<string, Item>()
  for (const item of channelled) {
    const prev = bestByChannel.get(item.channel!)
    if (!prev || (item.res ?? 0) > (prev.res ?? 0)) bestByChannel.set(item.channel!, item)
  }
  const channels: Record<string, string> = {}
  for (const [name, item] of bestByChannel) channels[name] = item.rel
  const resolutions = [...new Set(items.map((i) => i.res).filter((n): n is number => !!n))].sort(
    (a, b) => a - b
  )
  const preview = bestByChannel.get('diffuse')?.abs ?? items[0]?.abs ?? null
  return { channels, resolutions, preview, fileCount: items.length }
}
interface MergedTexture {
  title: string
  localPath: string
  channels: Record<string, string>
  resolutions: number[]
  preview: string | null
}
/** 把同一材质的多个分辨率目录（如 Oak/1K、Oak/2K）合并成一条记录 */
function mergeTextureCandidates(
  candidates: { dirAbs: string; info: TextureSetInfo }[],
  folder: string
): MergedTexture[] {
  const groups = new Map<string, { dirAbs: string; info: TextureSetInfo }[]>()
  for (const c of candidates) {
    const groupAbs = isResolutionDirName(basename(c.dirAbs)) ? dirname(c.dirAbs) : c.dirAbs
    const list = groups.get(groupAbs) ?? []
    list.push(c)
    groups.set(groupAbs, list)
  }
  const out: MergedTexture[] = []
  for (const [rawGroupAbs, list] of groups) {
    const ordered = [...list].sort(
      (a, b) => Math.max(0, ...a.info.resolutions) - Math.max(0, ...b.info.resolutions)
    )
    // 库根直接放 1K/2K 时 rawGroupAbs 就是库根：按候选独立输出，不合并成 ../2K/ 越界路径
    const groupPaths = relative(folder, rawGroupAbs) === ''
      ? ordered.map((c) => c.dirAbs)
      : [rawGroupAbs]
    for (const groupAbs of groupPaths) {
      const members = groupPaths.length === 1 ? ordered : ordered.filter((c) => c.dirAbs === groupAbs)
      const channels: Record<string, string> = {}
      const resolutions = new Set<number>()
      let preview: string | null = null
      for (const c of members) {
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
  }
  return out
}
interface ScanOutcome {
  records: InspirationIndexRecord[]
  /** 与 records 平行：可算图像向量的图片绝对路径（无则 null） */
  imagePaths: (string | null)[]
  errors: { path: string; error: string }[]
  /** catalog.json 已认领的绝对路径（文件或目录）：散文件扫描时跳过，避免同批素材重复入索引 */
  claimed: Set<string>
  /** 是否消费了配方数据集（消费后其 imgs/ 目录不再按散图重复扫描） */
  datasetConsumed: boolean
}
export function scanFolder(folder: string): ScanOutcome {
  const records: InspirationIndexRecord[] = []
  const imagePaths: (string | null)[] = []
  const errors: { path: string; error: string }[] = []
  const claimed = new Set<string>()
  let datasetConsumed = false
  const rel = (abs: string) => {
    if (!isPathWithinRoot(folder, abs)) return ''
    return relative(folder, abs).split('\\').join('/')
  }
  const normClaim = (abs: string): string => resolve(abs).replace(/[\\/]+$/, '').toLowerCase()
  const claimPath = (abs: string): boolean => {
    if (!isPathWithinRoot(folder, abs)) {
      pushError(abs, '路径越界：索引只允许引用灵感库目录内的文件')
      return false
    }
    claimed.add(normClaim(abs))
    return true
  }
  const isClaimed = (abs: string): boolean => claimed.has(normClaim(abs))
  const pushError = (path: string, err: unknown) => {
    errors.push({ path, error: err instanceof Error ? err.message : String(err) })
  }
  // ① catalog.json → asset（素材库清单，local_path 相对清单所在目录）
  const catalogPath = join(folder, 'catalog.json')
  if (existsSync(catalogPath)) {
    try {
      const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as {
        id?: string
        name?: string
        category?: string
        format?: string
        source?: string
        source_url?: string
        local_path?: string
      }[]
      for (const a of Array.isArray(catalog) ? catalog : []) {
        const tags = new Set([a.category ?? '', a.format ?? '', '素材'])
        for (const t of CATEGORY_ZH[a.category ?? ''] ?? []) tags.add(t)
        for (const w of String(a.name ?? '').split(/[\s_\-]+/)) {
          if (w.trim()) tags.add(w.trim().toLowerCase())
        }
        const rec: InspirationIndexRecord = {
          id: String(a.id ?? `asset-${records.length}`),
          kind: 'asset',
          title: String(a.name ?? a.id ?? '未命名素材'),
          tags: [...tags].filter(Boolean),
          source: String(a.source ?? '本地素材库'),
          ...(a.source_url ? { sourceUrl: a.source_url } : {})
        }
        let imgAbs: string | null = null
        if (a.local_path) {
          const abs = resolve(folder, a.local_path)
          if (isPathWithinRoot(folder, abs) && existsSync(abs) && statSync(abs).isDirectory()) {
            if (claimPath(abs)) {
              rec.localPath = rel(abs)
              if (a.category === 'textures') {
                const info = inspectTextureSet(abs)
                if (info) {
                  rec.channels = info.channels
                  if (info.resolutions.length > 0) rec.resolutions = info.resolutions
                  imgAbs = info.preview
                } else {
                  const files = readdirSync(abs)
                  const preview =
                    files.find(
                      (f) =>
                        /^(diffuse|color|albedo|basecolor)/i.test(f) &&
                        IMAGE_EXTS.has(extname(f).toLowerCase())
                    ) ?? files.find((f) => IMAGE_EXTS.has(extname(f).toLowerCase()))
                  if (preview) imgAbs = join(abs, preview)
                }
              }
            }
          } else if (isPathWithinRoot(folder, abs) && existsSync(abs) && statSync(abs).isFile()) {
            if (claimPath(abs)) {
              rec.localPath = rel(abs)
              imgAbs = IMAGE_EXTS.has(extname(abs).toLowerCase()) ? abs : null
            }
          }
        }
        records.push(rec)
        imagePaths.push(imgAbs)
      }
    } catch (err) {
      pushError(catalogPath, err)
    }
  }

  // ② dataset-photo-render.jsonl → recipe（配方库导出，参考图经 clean 行序 + typed_indices 还原）
  const prPath = join(folder, 'dataset-photo-render.jsonl')
  if (existsSync(prPath)) {
    datasetConsumed = true
    try {
      const cleanPath = join(folder, 'dataset-clean.jsonl')
      const orderPath = join(folder, 'typed_indices.json')
      const cleanPos = new Map<string, number>()
      let order: number[] = []
      if (existsSync(cleanPath) && existsSync(orderPath)) {
        const cleanLines = readFileSync(cleanPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
        order = JSON.parse(readFileSync(orderPath, 'utf8')) as number[]
        cleanLines.forEach((r: { civitai_image_id?: string }, i: number) => {
          if (r.civitai_image_id) cleanPos.set(r.civitai_image_id, i)
        })
      }
      for (const line of readFileSync(prPath, 'utf8').trim().split('\n')) {
        if (!line.trim()) continue
        const r = JSON.parse(line) as {
          civitai_image_id?: string
          style?: string
          building_type?: string
          base_model?: string
          prompt?: string
          image_url?: string
        }
        const tags = new Set(['建筑外观', r.style ?? '', r.building_type ?? ''])
        for (const t of STYLE_ZH[r.style ?? ''] ?? []) tags.add(t)
        for (const t of BUILDING_TYPE_ZH[r.building_type ?? ''] ?? []) tags.add(t)
        if (r.base_model) tags.add(String(r.base_model))
        for (const [re, zh] of PROMPT_KEYWORD_TAGS) {
          if (re.test(String(r.prompt ?? ''))) tags.add(zh)
        }
        const rec: InspirationIndexRecord = {
          id: `civitai-${r.civitai_image_id ?? records.length}`,
          kind: 'recipe',
          title: cleanPromptLead(r.prompt) || `建筑参考图 ${r.civitai_image_id ?? ''}`,
          tags: [...tags].filter(Boolean),
          ...(r.style ? { style: r.style } : {}),
          ...(r.building_type ? { buildingType: r.building_type } : {}),
          prompt: String(r.prompt ?? '').slice(0, 1200),
          ...(r.image_url ? { sourceUrl: r.image_url } : {}),
          source: 'Civitai 配方库（本地整理）'
        }
        let imgAbs: string | null = null
        const pos = r.civitai_image_id ? cleanPos.get(r.civitai_image_id) : undefined
        if (pos !== undefined && order[pos] !== undefined) {
          const p = join(folder, 'imgs', `${order[pos]}.jpg`)
          if (existsSync(p) && claimPath(p)) {
            rec.localPath = rel(p)
            imgAbs = p
          }
        }
        records.push(rec)
        imagePaths.push(imgAbs)
      }
    } catch (err) {
      pushError(prPath, err)
    }
  }
  // ③ 散文件：先识别贴图集（多分辨率归并成一条 asset），其余图片→recipe、模型/HDRI→asset
  const textureCandidates: { dirAbs: string; info: TextureSetInfo }[] = []
  const walk = (dir: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      pushError(dir, err)
      return
    }
    // 整棵子树是一套贴图时直接收下，不再逐文件入索引
    if (dir !== folder && !isClaimed(dir)) {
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
        if (isClaimed(abs)) continue // 已被 catalog.json 认领，避免重复入索引
        if (datasetConsumed && abs === join(folder, 'imgs')) continue // 配方数据集的参考图目录已按数据集入索引
        walk(abs)
        continue
      }
      if (!e.isFile() || SKIP_NAMES.has(e.name)) continue
      if (isClaimed(abs)) continue
      const ext = extname(e.name).toLowerCase()
      const stem = basename(e.name, ext)
      const tags = new Set<string>()
      for (const seg of rel(dirname(abs)).split('/')) if (seg && seg !== '.') tags.add(seg.toLowerCase())
      for (const w of stem.split(/[\s_\-]+/)) if (w.trim()) tags.add(w.trim().toLowerCase())
      if (IMAGE_EXTS.has(ext)) {
        records.push({
          id: `loose-img-${records.length}`,
          kind: 'recipe',
          title: stem,
          tags: [...tags, '参考图'],
          localPath: rel(abs),
          source: '本地素材（文件夹扫描）'
        })
        imagePaths.push(abs)
      } else if (MODEL_EXTS.has(ext)) {
        records.push({
          id: `loose-asset-${records.length}`,
          kind: 'asset',
          title: stem,
          tags: [...tags, '素材'],
          localPath: rel(abs),
          source: '本地素材（文件夹扫描）'
        })
        imagePaths.push(null)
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
    imagePaths.push(merged.preview)
  }
  return { records, imagePaths, errors, claimed, datasetConsumed }
}
// ---------------------------------------------------------------- 重建索引
