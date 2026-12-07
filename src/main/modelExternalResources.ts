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
      i += Math.min(parts.length - i, Number(opt.slice(1)) || 1)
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
