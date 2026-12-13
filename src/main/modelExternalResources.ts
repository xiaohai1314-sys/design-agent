import { lstatSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { isPathWithinRoot } from '@shared/workspacePaths'

const MAX_EXTERNAL_BYTES = 180 * 1024 * 1024

/** 按 MTL 语义跳过 map_* 的选项与参数，返回真正的贴图文件名（可含空格）。 */
function textureNameFromMtlArgs(args: string): string {
  const parts = args.trim().split(/\s+/).filter(Boolean)
  let i = 0
  while (i < parts.length && parts[i].startsWith('-')) {
    const opt = parts[i++].toLowerCase()
    if (['-s', '-o', '-t'].includes(opt)) {
      i += Math.min(parts.length - i, 3)
    } else if (['-bm', '-mm', '-blendu', '-blendv'].includes(opt)) {
      i += 1
    } else if (['-clamp', '-cc'].includes(opt)) {
      i += 1
    }
  }
  return parts.slice(i).join(' ')
}

/**
 * 把模型引用的外部资源按原 URI 名注册到 assimp FileList，保持 OBJ/MTL 相对路径语义。
 * add 只返回「已通过路径边界 + 文件类型校验」的字节，调用方不得再次直接读原路径。
 */
export function addExternalResources(
  fileList: { AddFile: (name: string, bytes: Uint8Array) => void },
  params: {
    mainPath: string
    ext: string
    mainBytes: Uint8Array
  }
): void {
  const root = dirname(params.mainPath)
  let total = params.mainBytes.byteLength
  const seen = new Set<string>([basename(params.mainPath).toLowerCase()])
  const add = (filePath: string, registerName: string): Uint8Array | null => {
    if (!registerName) return null
    let st
    try {
      st = lstatSync(filePath)
      if (!st.isFile()) return null
      if (!isPathWithinRoot(root, filePath)) return null
    } catch {
      return null
    }
    if (seen.has(registerName.toLowerCase())) return null
    total += st.size
    if (total > MAX_EXTERNAL_BYTES) throw new Error('模型引用的外部资源总量超过 180MB，已拒绝加载以防内存溢出')
    seen.add(registerName.toLowerCase())
    const bytes = new Uint8Array(readFileSync(filePath))
    fileList.AddFile(registerName, bytes)
    return bytes
  }
  /** 去查询串并解码 URI（贴图名可能带 %20 或 ?v=1） */
  const decodeRef = (raw: string): string => {
    const trimmed = raw.trim().replace(/\\/g, '/')
    if (!trimmed || trimmed.startsWith('data:')) return ''
    try {
      return decodeURIComponent(trimmed.split(/[?#]/)[0])
    } catch {
      return trimmed.split(/[?#]/)[0]
    }
  }
  const resolveRef = (baseDir: string, raw: string): string =>
    isAbsolute(raw) ? resolve(raw) : resolve(baseDir, raw)
  const registerNameFor = (filePath: string): string =>
    relative(root, filePath).split('\\').join('/') || basename(filePath)

  if (params.ext === 'obj') {
    const txt = new TextDecoder().decode(params.mainBytes)
    const mtlPattern = /^\s*mtllib\s+(.+?)\s*$/gim
    for (const m of txt.matchAll(mtlPattern)) {
      const mtlPath = resolveRef(root, m[1].trim())
      const mtlBytes = add(mtlPath, registerNameFor(mtlPath))
      if (!mtlBytes) continue
      const mtlBase = dirname(mtlPath)
      const mtlTxt = new TextDecoder().decode(mtlBytes)
      const mapPattern = /^\s*(?:map_Kd|map_Ka|map_Ke|map_Ks|map_d|map_bump|bump|norm|disp|map_Pr|map_Pm|map_Ns)\s+(.+?)\s*$/gim
      for (const mm of mtlTxt.matchAll(mapPattern)) {
        const rawName = textureNameFromMtlArgs(mm[1].replace(/^\s*map_\S+\s+/, ''))
        if (!rawName) continue
        const texPath = resolveRef(mtlBase, rawName)
        add(texPath, registerNameFor(texPath))
      }
    }
  }

  if (params.ext === 'dae') {
    // COLLADA：<library_images><image><init_from>贴图相对路径</init_from>
    const txt = new TextDecoder().decode(params.mainBytes)
    for (const m of txt.matchAll(/<init_from>\s*([^<]+?)\s*<\/init_from>/gi)) {
      const raw = decodeRef(m[1])
      if (!raw) continue
      add(resolveRef(root, raw), registerNameFor(resolveRef(root, raw)))
    }
  }

  if (params.ext === 'fbx') {
    // FBX 没有统一的文本清单：ASCII 版读 FileName，二进制版按扩展名扫描内嵌字符串。
    // 外部贴图按相对路径解析；找不到的文件由 add() 静默跳过（不阻断模型加载）。
    const latin = Buffer.from(params.mainBytes).toString('latin1')
    const names = new Set<string>()
    for (const m of latin.matchAll(/FileName\s*:\s*"([^"]+)"/g)) names.add(m[1])
    for (const m of latin.matchAll(/[\w\-./\\ ()]+\.(?:png|jpe?g|tga|bmp|dds|tiff?|webp)/gi)) {
      names.add(m[0])
    }
    for (const raw of names) {
      const cleaned = decodeRef(raw)
      if (!cleaned) continue
      const refPath = resolveRef(root, cleaned)
      add(refPath, registerNameFor(refPath))
    }
  }

  if (params.ext === 'gltf') {
    const json = JSON.parse(new TextDecoder().decode(params.mainBytes)) as {
      buffers?: Array<{ uri?: string }>
      images?: Array<{ uri?: string }>
    }
    const refs = [
      ...(Array.isArray(json.buffers) ? json.buffers.map((b) => b.uri) : []),
      ...(Array.isArray(json.images) ? json.images.map((i) => i.uri) : [])
    ]
    for (const ref of refs) {
      if (!ref || ref.startsWith('data:')) continue
      let decoded = ref
      try {
        decoded = decodeURIComponent(ref.split(/[?#]/)[0])
      } catch {
        decoded = ref
      }
      const refPath = resolveRef(root, decoded)
      add(refPath, ref)
    }
  }
}

const TEXTURE_SUBDIRS = ['textures', 'texture', 'maps', 'map', 'images', 'image', 'materials', 'tex']

/**
 * .3dm 贴图候选路径：Rhino 只存原机器上的路径，文件搬家后原路径多半失效。
 * 依次尝试：原路径 → 模型同目录按相对尾段 → 同目录同名 → 常见贴图子目录同名。
 * 只在模型所在目录树内找（原路径除外，那是文件自己声明的位置），不向上越界。
 */
export function textureCandidatePaths(modelPath: string, fileName: string): string[] {
  const root = dirname(modelPath)
  const normalized = fileName.trim().replace(/\\/g, '/')
  const segments = normalized.split('/').filter((segment) => segment && segment !== '.')
  const base = segments[segments.length - 1] ?? ''
  if (!base || base === '..') return []
  const candidates: string[] = []
  const push = (candidate: string): void => {
    if (candidate && !candidates.includes(candidate)) candidates.push(candidate)
  }
  if (isAbsolute(normalized) || /^[a-zA-Z]:\//.test(normalized)) push(normalized)
  // 相对尾段：去掉盘符/根与 ..，保留最后两段（如 textures/wood.png）
  const tail = segments.filter((segment) => segment !== '..' && !/^[a-zA-Z]:$/.test(segment))
  if (tail.length > 1) push(join(root, ...tail.slice(-2)))
  push(join(root, base))
  for (const subdir of TEXTURE_SUBDIRS) push(join(root, subdir, base))
  return candidates
}
