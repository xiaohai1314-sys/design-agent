import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import type { ModelPreviewResult } from '@shared/ipc'
import { addExternalResources } from './modelExternalResources'
import {
  applyXformAndYUp as applyXformAndYUpPure,
  det3 as det3Of,
  flattenXformRowMajor,
  mul4
} from './rhinoTransform'
import {
  buildGlbFromMeshes,
  flipGlbTexcoordV,
  type RawMatInput,
  type RawMeshInput
} from './glbWriter'
/**
 * 三维模型 → GLB 转换（纯函数，无 Electron 依赖）。
 *
 * 运行在 compute worker 里：assimp / rhino3dm / openskp 的网格提取与 GLB 打包都是
 * 秒级 CPU 工作，放在主进程会让窗口事件与 IPC 一起卡住。
 */
function srgbToLinear(v: number): number {
  const x = Math.min(Math.max(v, 0), 255) / 255
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
}

function findLocalBlenderExe(): string | null {
  // 1) 显式自定义路径
  const custom = process.env.BLENDER_PATH?.trim()
  if (custom && existsSync(custom)) return custom
  // 2) PATH（用户把 Blender 加进 PATH 或便携版目录加入 PATH 的常见做法）
  const exeName = process.platform === 'win32' ? 'blender.exe' : 'blender'
  const sep = process.platform === 'win32' ? ';' : ':'
  for (const dir of (process.env.PATH ?? '').split(sep)) {
    const trimmed = dir.trim().replace(/^"|"$/g, '')
    if (!trimmed) continue
    const candidate = join(trimmed, exeName)
    if (existsSync(candidate)) return candidate
  }
  // 3) 默认安装位置
  if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean) as string[]
    for (const r of roots) {
      const bf = join(r, 'Blender Foundation')
      if (!existsSync(bf)) continue
      try {
        for (const sub of readdirSync(bf).reverse()) {
          const exe = join(bf, sub, 'blender.exe')
          if (existsSync(exe)) return exe
        }
      } catch {
        // ignore
      }
    }
    return null
  }
  if (process.platform === 'darwin') {
    const app = '/Applications/Blender.app/Contents/MacOS/Blender'
    if (existsSync(app)) return app
  }
  for (const p of ['/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender']) {
    if (existsSync(p)) return p
  }
  return null
}

const ASSIMP_EXTS = new Set(['fbx', 'obj', 'dae', '3ds', 'stl', 'ply'])
const MODEL_CACHE_MAX_BYTES = 1024 * 1024 * 1024
const MODEL_CACHE_TARGET_BYTES = 800 * 1024 * 1024

export function planModelCacheEviction(
  files: Array<{ name: string; size: number; mtimeMs: number }>,
  maxBytes = MODEL_CACHE_MAX_BYTES,
  targetBytes = MODEL_CACHE_TARGET_BYTES,
  keepName?: string
): string[] {
  let total = files.reduce((s, f) => s + f.size, 0)
  if (total <= maxBytes) return []
  const doomed: string[] = []
  for (const f of [...files].sort((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (total <= targetBytes) break
    if (f.name === keepName) continue
    doomed.push(f.name)
    total -= f.size
  }
  return doomed
}

const writeModelCacheAndEvict = createCacheWriteHelper()

function createCacheWriteHelper(): (
  cacheDir: string,
  targetPath: string,
  data: Uint8Array
) => void {
  return (cacheDir, targetPath, data) => {
    const tmpPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`
    try {
      writeFileSync(tmpPath, data)
      renameSync(tmpPath, targetPath)
    } catch (err) {
      rmSync(tmpPath, { force: true })
      throw err
    }
    try {
        const files = readdirSync(cacheDir)
          .filter((n) => n.endsWith('.glb'))
          .map((name) => {
            try {
              const st = statSync(join(cacheDir, name))
              return { name, size: st.size, mtimeMs: st.mtimeMs }
            } catch {
              return null
            }
          })
          .filter((x): x is { name: string; size: number; mtimeMs: number } => x !== null)
        for (const name of planModelCacheEviction(
          files,
          MODEL_CACHE_MAX_BYTES,
          MODEL_CACHE_TARGET_BYTES,
          basename(targetPath)
        )) {
          try {
            rmSync(join(cacheDir, name), { force: true })
          } catch {
            // 文件被占用时跳过，下次清理再试
          }
        }
      } catch {
        // 清理失败不影响主转换结果
      }
  }
}

export async function convertModelToGlb(
  filePath: string,
  cacheDir: string,
  opts?: { includeBase64?: boolean }
): Promise<ModelPreviewResult> {
  const withBase64 = (buf?: Buffer | Uint8Array): { glbBase64?: string } =>
    opts?.includeBase64 && buf ? { glbBase64: Buffer.from(buf).toString('base64') } : {}
  try {
    mkdirSync(cacheDir, { recursive: true })
    if (!existsSync(filePath)) return { ok: false, error: '模型文件不存在' }
    const st = statSync(filePath)
    if (st.size > 180 * 1024 * 1024) {
      return { ok: false, error: '模型体积较大（>180MB），建议使用本机三维软件直接打开' }
    }

    const ext = extname(filePath).toLowerCase().replace(/^\./, '')
    if (ext === 'max') {
      return { ok: false, error: '.max 为 3ds Max 专有格式，不支持离线网格提取，请点击右上角用本机 3ds Max 打开' }
    }

    if (ext === 'glb') {
      return {
        ok: true,
        glbPath: filePath,
        ...(opts?.includeBase64 ? { glbBase64: readFileSync(filePath).toString('base64') } : {}),
        detail: 'native-glb'
      }
    }

    const key = createHash('sha256')
      .update(`${filePath}:${st.size}:${Math.floor(st.mtimeMs)}`)
      .digest('hex')
      .slice(0, 20)
    const cachedGlbPath = join(cacheDir, `${key}.glb`)

    if (existsSync(cachedGlbPath) && statSync(cachedGlbPath).size > 32) {
      try { const now = new Date(); utimesSync(cachedGlbPath, now, now) } catch { /* ignore */ }
      return {
        ok: true,
        glbPath: cachedGlbPath,
        ...(opts?.includeBase64 ? { glbBase64: readFileSync(cachedGlbPath).toString('base64') } : {}),
        detail: 'cached'
      }
    }

    if (ext === 'skp') {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const openskp = require('openskp') as {
        SkpFile: { open: (p: string) => { buildInstancedScene: () => unknown } }
        toInstancedGLB: (scene: unknown, opts: { textures: boolean }) => Uint8Array
      }
      const raw = openskp.toInstancedGLB(openskp.SkpFile.open(filePath).buildInstancedScene(), {
        textures: true
      })
      const fixed = flipGlbTexcoordV(raw)
      writeModelCacheAndEvict(cacheDir, cachedGlbPath, fixed)
      return { ok: true, glbPath: cachedGlbPath, ...withBase64(fixed), detail: 'openskp' }
    }

    if (ext === '3dm') {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rhino3dmInit = require('rhino3dm')
      const initFn = typeof rhino3dmInit === 'function' ? rhino3dmInit : rhino3dmInit.default
      const rhino = await initFn()
      const doc = rhino.File3dm.fromByteArray(new Uint8Array(readFileSync(filePath)))
      if (!doc) throw new Error('无法解析 .3dm 文件')

      // 所有临时 Embind 句柄（objects.get / geometry / attributes / layers.get /
      // materials.get / 临时 getMesh / 定义句柄）都必须在 finally 里逐个 delete：
      // 残留任一句柄都会把整份 ONX_Model 钉死在 WASM 堆里。
      // try 从获取表之前就开始：预处理阶段抛异常同样要释放 doc
      const garbage: any[] = []
      const track = <T>(h: T): T => {
        if (h) garbage.push(h)
        return h
      }
      let layers: any = null
      let materials: any = null
      let objects: any = null
      let defs: any = null
      try {
      layers = doc.layers()
      materials = doc.materials()
      objects = doc.objects()
      defs = doc.instanceDefinitions()
      const outMats: RawMatInput[] = []
      const matCache = new Map<string, number>()

      const layerAt = (idx: number): any => {
        if (idx < 0) return null
        // 删过索引后 count 不等于最大索引（稀疏表）：有 findIndex 就不看 count
        if (typeof layers.findIndex === 'function') return track(layers.findIndex(idx))
        return idx < layers.count ? track(layers.get(idx)) : null
      }
      const materialAt = (idx: number): any => {
        if (idx < 0) return null
        if (typeof materials.findIndex === 'function') return track(materials.findIndex(idx))
        return idx < materials.count ? track(materials.get(idx)) : null
      }

      const resolveBitmapTexture = (mat: any): RawMatInput['baseColorTexture'] => {
        try {
          const tex = mat?.getBitmapTexture?.()
          const fileName = typeof tex?.fileName === 'string' ? tex.fileName.trim() : ''
          if (!fileName || tex.enabled === false) return undefined
          // Rhino 只存原机器上的路径：先按原路径，再按 .3dm 同目录找同名文件
          const candidates = isAbsolute(fileName)
            ? [fileName, join(dirname(filePath), basename(fileName))]
            : [join(dirname(filePath), fileName), join(dirname(filePath), basename(fileName))]
          for (const candidate of candidates) {
            if (!existsSync(candidate)) continue
            const st = statSync(candidate)
            if (!st.isFile() || st.size === 0 || st.size > 20 * 1024 * 1024) continue
            const ext = extname(candidate).toLowerCase()
            const mime =
              ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : undefined
            if (!mime) continue
            return { bytes: new Uint8Array(readFileSync(candidate)), mime }
          }
        } catch {
          // 贴图缺失不影响几何导出
        }
        return undefined
      }

      const resolveMat = (attrs: any): number => {
        const fromObj =
          attrs.materialSource === rhino.ObjectMaterialSource.MaterialFromObject && attrs.materialIndex >= 0
        const mKey = fromObj ? `m${attrs.materialIndex}` : `l${attrs.layerIndex}`
        if (matCache.has(mKey)) return matCache.get(mKey)!
        let mItem: RawMatInput
        // 删过材质的文档索引稀疏：findIndex 取不到时回退图层颜色，不能直接 .get
        const m = fromObj ? materialAt(attrs.materialIndex) : null
        if (m) {
          const texture = resolveBitmapTexture(m)
          const pbr = track(m.physicallyBased())
          mItem = pbr.supported
            ? {
                name: m.name,
                baseColor: [pbr.baseColor.r, pbr.baseColor.g, pbr.baseColor.b, pbr.opacity ?? 1],
                metallic: pbr.metallic,
                roughness: pbr.roughness,
                ...(texture ? { baseColorTexture: texture } : {})
              }
            : {
                name: m.name,
                baseColor: [
                  srgbToLinear(m.diffuseColor.r),
                  srgbToLinear(m.diffuseColor.g),
                  srgbToLinear(m.diffuseColor.b),
                  1 - (m.transparency || 0)
                ],
                ...(texture ? { baseColorTexture: texture } : {})
              }
        } else {
          const lyr = layerAt(attrs.layerIndex)
          // 图层可以挂渲染材质（lyr.renderMaterialIndex）：优先于图层颜色
          const lyrMat =
            lyr && typeof lyr.renderMaterialIndex === 'number' && lyr.renderMaterialIndex >= 0
              ? materialAt(lyr.renderMaterialIndex)
              : null
          if (lyrMat) {
            const texture = resolveBitmapTexture(lyrMat)
            const pbr = track(lyrMat.physicallyBased())
            mItem = pbr.supported
              ? {
                  name: lyrMat.name,
                  baseColor: [pbr.baseColor.r, pbr.baseColor.g, pbr.baseColor.b, pbr.opacity ?? 1],
                  metallic: pbr.metallic,
                  roughness: pbr.roughness,
                  ...(texture ? { baseColorTexture: texture } : {})
                }
              : {
                  name: lyrMat.name,
                  baseColor: [
                    srgbToLinear(lyrMat.diffuseColor.r),
                    srgbToLinear(lyrMat.diffuseColor.g),
                    srgbToLinear(lyrMat.diffuseColor.b),
                    1 - (lyrMat.transparency || 0)
                  ],
                  ...(texture ? { baseColorTexture: texture } : {})
                }
          } else {
            const col = lyr?.color ?? { r: 200, g: 200, b: 200, a: 255 }
            mItem = {
              name: lyr?.fullPath,
              baseColor: [srgbToLinear(col.r), srgbToLinear(col.g), srgbToLinear(col.b), 1]
            }
          }
        }
        outMats.push(mItem)
        matCache.set(mKey, outMats.length - 1)
        return outMats.length - 1
      }

      const outMeshes: RawMeshInput[] = []

      interface MeshBufferItem {
        kind: 'mesh'
        positions: Float32Array
        normals?: Float32Array
        uvs?: Float32Array
        indices: Uint32Array
        material: number
        layer?: string
        name: string
      }
      interface RefBufferItem {
        kind: 'ref'
        parentId: string
        xf: number[] | null
        name: string
      }
      type DefItem = MeshBufferItem | RefBufferItem

      // 几何 → 原始缓冲（Rhino Z-up 原坐标，实例化时再套矩阵 + 一次 Y-up）
      const bufferMeshesFromGeometry = (geom: any, attrs: any, name: string): MeshBufferItem[] => {
        const meshes: any[] = []
        if (geom.objectType === rhino.ObjectType.Mesh) meshes.push(geom)
        else if (geom.objectType === rhino.ObjectType.Brep && geom.faces) {
          const faces = track(geom.faces())
          for (let f = 0; f < faces.count; f++) {
            const face = track(faces.get(f))
            const fm = face?.getMesh(rhino.MeshType.Any)
            if (fm) {
              meshes.push(fm)
              garbage.push(fm)
            }
          }
        } else if (
          (geom.objectType === rhino.ObjectType.Extrusion || geom.objectType === rhino.ObjectType.SubD) &&
          geom.getMesh
        ) {
          const gm = geom.getMesh(rhino.MeshType.Any)
          if (gm) {
            meshes.push(gm)
            garbage.push(gm)
          }
        }
        const items: MeshBufferItem[] = []
        if (meshes.length === 0) return items
        const material = resolveMat(attrs)
        const lyr = layerAt(attrs.layerIndex)
        for (const rm of meshes) {
          const b = rm.toThreejsBuffers(false)
          if (!b.position?.length) continue
          const indices = b.index
            ? Uint32Array.from(b.index as ArrayLike<number>)
            : Uint32Array.from({ length: b.position.length / 3 }, (_, q) => q)
          if (indices.length === 0) continue
          const normals =
            b.normal?.length === b.position.length ? Float32Array.from(b.normal) : undefined
          // Rhino 的 m_T 与顶点一一对应；数量对不上就不写 UV，避免错位贴图
          let uvs: Float32Array | undefined
          try {
            const tc = rm.textureCoordinates?.()
            if (tc && tc.count === b.position.length / 3) {
              const arr = new Float32Array(tc.count * 2)
              for (let i = 0; i < tc.count; i++) {
                const uv = tc.get(i)
                arr[i * 2] = Number(uv?.[0] ?? 0)
                arr[i * 2 + 1] = Number(uv?.[1] ?? 0)
              }
              uvs = arr
            }
          } catch {
            uvs = undefined
          }
          items.push({
            kind: 'mesh',
            positions: Float32Array.from(b.position),
            normals,
            uvs,
            indices,
            material,
            layer: lyr?.fullPath,
            name
          })
        }
        return items
      }

      // 块定义预处理：每个定义记录网格缓冲与「子块引用」（嵌套块在 Rhino 里
      // 很常见：楼层 → 户型 → 家具块），展开时递归组合矩阵
      const defItems = new Map<string, DefItem[]>()
      if (defs) {
        for (let d = 0; d < defs.count; d++) {
          const def = track(defs.get(d))
          if (!def) continue
          const rawIds: unknown = def.getObjectIds?.() ?? []
          const idList: string[] = Array.isArray(rawIds) ? rawIds.map(String) : []
          const items: DefItem[] = []
          for (const oid of idList) {
            const ref =
              objects.findId?.(oid) ??
              (() => {
                for (let i = 0; i < objects.count; i++) {
                  const cand = track(objects.get(i))
                  if (track(cand.attributes()).id === oid) return cand
                }
                return null
              })()
            if (!ref) continue
            track(ref)
            const attrs = track(ref.attributes())
            const g = track(ref.geometry())
            if (!g) continue
            if (g.objectType === rhino.ObjectType.InstanceReference) {
              items.push({
                kind: 'ref',
                parentId: String((g as any).parentIdefId),
                xf: flattenXformRowMajor(track((g as any).xform)),
                name: attrs.name || 'Instance'
              })
              continue
            }
            items.push(...bufferMeshesFromGeometry(g, attrs, attrs.name || 'Object'))
          }
          defItems.set(String(def.id), items)
        }
      }

      // Transform.toFloatArray(true) = 行主序 16 元组；按行主序乘（列主序读会把旋转
      // 转置、平移丢掉）。纯逻辑抽到 rhinoTransform.ts 便于单测。
      const flattenXform = flattenXformRowMajor

      // 3x3 行列式：镜像块（det<0）展开后必须翻绕序；旋转/平移（det>0）不能翻
      const det3 = det3Of

      // 行主序 4x4 + Z-up→Y-up，见 rhinoTransform.applyXformAndYUp
      const applyXformAndYUp = applyXformAndYUpPure

      // 索引按三角形翻转绕序（仅镜像块需要；Y-up 旋转 det=+1 不需要）
      const flipWinding = (indices: Uint32Array): Uint32Array => {
        const out = new Uint32Array(indices)
        for (let i = 0; i < out.length; i += 3) {
          const tmp = out[i + 1]
          out[i + 1] = out[i + 2]
          out[i + 2] = tmp
        }
        return out
      }

      const pushBuffered = (item: MeshBufferItem, xform: number[] | null, flip: boolean): void => {
        outMeshes.push({
          positions: applyXformAndYUp(item.positions, xform, false),
          normals: item.normals ? applyXformAndYUp(item.normals, xform, true) : undefined,
          uvs: item.uvs,
          indices: flip ? flipWinding(item.indices) : item.indices,
          material: item.material,
          name: item.name,
          extras: item.layer ? { layer: item.layer } : undefined
        })
      }

      let instanceExpanded = 0
      // 嵌套块递归展开：combined = parentXform · childXform；visited 按路径防环
      const expandDef = (defId: string, parentXf: number[] | null, visited: Set<string>): void => {
        if (visited.has(defId)) return
        const items = defItems.get(defId)
        if (!items) return
        visited.add(defId)
        for (const item of items) {
          if (item.kind === 'mesh') {
            const mirrored = parentXf ? det3(parentXf) < 0 : false
            pushBuffered(item, parentXf, mirrored)
            instanceExpanded += 1
          } else {
            const combined = parentXf && item.xf ? mul4(parentXf, item.xf) : (parentXf ?? item.xf)
            expandDef(item.parentId, combined, visited)
          }
        }
        visited.delete(defId)
      }

        for (let idx = 0; idx < objects.count; idx++) {
          const obj = track(objects.get(idx))
          if (!obj) continue
          const attrs = track(obj.attributes())
          // 块定义原型：只在展开实例时使用，跳过避免在 (0,0,0) 冒出幽灵几何
          if (attrs.isInstanceDefinitionObject) continue
          const geom = track(obj.geometry())
          if (!geom) continue

          if (geom.objectType === rhino.ObjectType.InstanceReference) {
            const iref = geom as any
            expandDef(String(iref.parentIdefId), flattenXform(track(iref.xform)), new Set())
            continue
          }

          for (const item of bufferMeshesFromGeometry(geom, attrs, attrs.name || `Object_${idx + 1}`)) {
            pushBuffered(item, null, false)
          }
        }

        if (outMeshes.length === 0) {
          return { ok: false, error: '该 .3dm 文件未包含渲染网格缓存（请在 Rhino 中切换着色模式保存后再试）' }
        }
        // Rhino 的 UV 是 OpenGL 约定（V 轴朝上），glTF 是朝下，需翻转；无 UV 时跳过
        const rawGlb = buildGlbFromMeshes(outMeshes, outMats)
        const glb = outMeshes.some((m) => m.uvs?.length) ? flipGlbTexcoordV(rawGlb) : rawGlb
        const detail = instanceExpanded > 0 ? `rhino3dm (${outMeshes.length} nodes, ${instanceExpanded} instance meshes)` : `rhino3dm (${outMeshes.length} nodes)`
        writeModelCacheAndEvict(cacheDir, cachedGlbPath, glb)
        return { ok: true, glbPath: cachedGlbPath, ...withBase64(glb), detail }
      } finally {
        // 释放全部内层句柄：残留任一 obj.geometry()/layers.get() 等句柄都会把整份
        // ONX_Model 钉在 WASM 堆里；最后经原型链释放表句柄（表上的 delete(index)
        // 遮蔽了 Embind 析构），再 doc.delete()
        for (const h of garbage) {
          try {
            h.delete?.()
          } catch {
            // 已释放或表方法签名不符时忽略
          }
        }
        for (const t of [objects, layers, materials, defs]) {
          if (!t) continue
          try {
            const base = Object.getPrototypeOf(Object.getPrototypeOf(t)) as { delete?: () => void }
            base?.delete?.call(t)
          } catch {
            // ignore
          }
        }
        try {
          doc.delete()
        } catch {
          // ignore double free
        }
      }
    }
    if (ASSIMP_EXTS.has(ext) || ext === 'gltf') {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const assimpInit = require('assimpjs')
      const initFn = typeof assimpInit === 'function' ? assimpInit : assimpInit.default
      const ajs = await initFn()
      const mainBytes = new Uint8Array(readFileSync(filePath))
      const fileList = new ajs.FileList()
      fileList.AddFile(basename(filePath), mainBytes)
      addExternalResources(fileList, { mainPath: filePath, ext, mainBytes })

      const res = ajs.ConvertFileList(fileList, 'glb2')
      if (!res.IsSuccess() || res.FileCount() === 0) {
        throw new Error(`Assimp 转换失败：${res.GetErrorCode() || '不支持的子格式'}`)
      }
      const glbContent: Uint8Array = res.GetFile(0).GetContent()
      writeModelCacheAndEvict(cacheDir, cachedGlbPath, glbContent)
      return { ok: true, glbPath: cachedGlbPath, ...withBase64(glbContent), detail: 'assimpjs' }
    }
    if (ext === 'blend') {
      const blenderExe = findLocalBlenderExe()
      if (!blenderExe) {
        return { ok: false, error: '预览 .blend 需要本机已安装 Blender' }
      }
      const expr = ['import bpy, sys', "out = sys.argv[sys.argv.index('--') + 1]", "bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_apply=True, export_cameras=False, export_lights=False)"].join('\n')
      const glbPath = join(dirname(cachedGlbPath), `${basename(cachedGlbPath, '.glb')}.${process.pid}.${randomUUID()}.blend.tmp`)
      let glbContent: Buffer
      try {
        await new Promise<void>((resB, rejB) => {
          execFile(blenderExe, ['-b', '--factory-startup', '-Y', filePath, '--python-expr', expr, '--', glbPath], { timeout: 60000, windowsHide: true }, (err) => (err ? rejB(err) : resB()))
        })
        glbContent = readFileSync(glbPath)
        if (glbContent.subarray(0, 4).toString('ascii') !== 'glTF') throw new Error('Blender 导出结果不是有效的 GLB 文件')
      } finally {
        rmSync(glbPath, { force: true })
      }
      writeModelCacheAndEvict(cacheDir, cachedGlbPath, glbContent)
      return {
        ok: true,
        glbPath: cachedGlbPath,
        ...(opts?.includeBase64 ? { glbBase64: glbContent.toString('base64') } : {}),
        detail: 'blender-cli'
      }
    }
    return { ok: false, error: `暂不支持直接三维预览 .${ext} 格式` }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
