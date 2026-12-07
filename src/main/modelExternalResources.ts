import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { isPathWithinRoot } from '@shared/workspacePaths'

const MAX_EXTERNAL_BYTES = 180 * 1024 * 1024

/** 把模型引用的外部资源按原 URI 名注册到 assimp FileList，保持 OBJ/MTL 相对路径语义。 */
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
  const add = (filePath: string, registerName: string): void => {
    if (!registerName || seen.has(registerName.toLowerCase())) return
    if (!isPathWithinRoot(root, filePath)) return
    let st
    try {
      st = lstatSync(filePath)
      if (!st.isFile()) return
    } catch {
      return
    }
    total += st.size
    if (total > MAX_EXTERNAL_BYTES) throw new Error('模型引用的外部资源总量超过 180MB，已拒绝加载以防内存溢出')
    seen.add(registerName.toLowerCase())
    fileList.AddFile(registerName, new Uint8Array(readFileSync(filePath)))
  }
  const resolveRef = (baseDir: string, raw: string): string =>
    isAbsolute(raw) ? resolve(raw) : resolve(baseDir, raw)
  const registerNameFor = (filePath: string): string =>
    relative(root, filePath).split('\\').join('/') || basename(filePath)

  if (params.ext === 'obj') {
    const txt = new TextDecoder().decode(params.mainBytes)
    for (const line of txt.split(/\r?\n/)) {
      const m = /^\s*mtllib\s+(.+?)\s*$/.exec(line)
      if (!m) continue
      const mtlPath = resolveRef(root, m[1].trim())
      add(mtlPath, registerNameFor(mtlPath))
      if (!existsSync(mtlPath) || !statSync(mtlPath).isFile()) continue
      const mtlBase = dirname(mtlPath)
      const mtlTxt = readFileSync(mtlPath, 'utf8')
      for (const mm of mtlTxt.matchAll(/^\s*map_(?:Kd|Ka|Ke|Ks|d|bump)\s+(.+?)\s*$/gim)) {
        const args = mm[1].trim()
        const options = /^-/.test(args)
        const rawName = options ? args.replace(/^(?:-\S+\s+)+/, '').trim() : args
        if (!rawName) continue
        const texPath = resolveRef(mtlBase, rawName)
        add(texPath, registerNameFor(texPath))
      }
    }
  }

  if (params.ext === 'gltf') {
    const txt = new TextDecoder().decode(params.mainBytes)
    for (const m of txt.matchAll(/"(?:uri|buffer)"\s*:\s*"([^"]+)"/g)) {
      const ref = m[1]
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
