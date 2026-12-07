import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import type { ModelPreviewResult } from '@shared/ipc'
import { isPathWithinRoot } from '@shared/workspacePaths'
import {
  applyXformAndYUp as applyXformAndYUpPure,
  det3 as det3Of,
  flattenXformRowMajor,
  mul4
} from './rhinoTransform'
/**
 * 三维模型 → GLB 转换（纯函数，无 Electron 依赖）。
 *
 * 运行在 compute worker 里：assimp / rhino3dm / openskp 的网格提取与 GLB 打包都是
 * 秒级 CPU 工作，放在主进程会让窗口事件与 IPC 一起卡住。
 */
const GL_ARRAY_BUFFER = 34962
const GL_ELEMENT_ARRAY_BUFFER = 34963
const GL_FLOAT = 5126
const GL_UNSIGNED_INT = 5125

const pad4 = (n: number): number => (4 - (n % 4)) % 4
function srgbToLinear(v: number): number {
  const x = Math.min(Math.max(v, 0), 255) / 255
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
}
function computeBounds(pos: Float32Array): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < pos.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const val = pos[i + k]
      if (val < min[k]) min[k] = val
      if (val > max[k]) max[k] = val
    }
  }
  return { min, max }
}
interface RawMeshInput {
  positions: Float32Array
  normals?: Float32Array
  indices: Uint32Array
  material: number
  name?: string
  extras?: Record<string, unknown>
}
interface RawMatInput {
  name?: string
  baseColor: [number, number, number, number]
  metallic?: number
  roughness?: number
}
function packGlb(jsonObj: Record<string, unknown>, binBuf: Uint8Array): Uint8Array {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(jsonObj))
  const jsonLen = jsonBytes.byteLength + pad4(jsonBytes.byteLength)
  const binLen = binBuf.byteLength + pad4(binBuf.byteLength)
  const totalLen = 20 + jsonLen + (binLen ? 8 + binLen : 0)

  const out = new Uint8Array(totalLen)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x46546c67, true) // 'glTF'
  dv.setUint32(4, 2, true)
  dv.setUint32(8, totalLen, true)
  dv.setUint32(12, jsonLen, true)
  dv.setUint32(16, 0x4e4f534a, true) // 'JSON'
  out.set(jsonBytes, 20)
  out.fill(0x20, 20 + jsonBytes.byteLength, 20 + jsonLen)

  if (binLen > 0) {
    dv.setUint32(20 + jsonLen, binLen, true)
    dv.setUint32(24 + jsonLen, 0x004e4942, true) // 'BIN\0'
    out.set(binBuf, 28 + jsonLen)
  }
  return out
}
function unpackGlb(glb: Uint8Array): { json: Record<string, any>; bin: Uint8Array } {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
  if (glb.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) {
    throw new Error('不是有效的 GLB 文件')
  }
  const jsonLen = dv.getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLen)))
  const binOffset = 20 + jsonLen
  const bin =
    binOffset + 8 <= glb.byteLength && dv.getUint32(binOffset + 4, true) === 0x004e4942
      ? glb.subarray(binOffset + 8, binOffset + 8 + dv.getUint32(binOffset, true))
      : new Uint8Array()
  return { json, bin }
}
function buildGlbFromMeshes(meshesIn: RawMeshInput[], materialsIn: RawMatInput[]): Uint8Array {
  const chunks: Uint8Array[] = []
  const bufferViews: Array<Record<string, unknown>> = []
  const accessors: Array<Record<string, unknown>> = []
  let byteOffset = 0

  const pushView = (arr: Float32Array | Uint32Array, target: number): number => {
    const pad = pad4(byteOffset)
    if (pad) {
      chunks.push(new Uint8Array(pad))
      byteOffset += pad
    }
    const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength)
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: bytes.byteLength,
      target
    })
    chunks.push(bytes)
    byteOffset += bytes.byteLength
    return bufferViews.length - 1
  }

  const gltfMeshes: Array<Record<string, unknown>> = []
  const gltfNodes: Array<Record<string, unknown>> = []

  for (const item of meshesIn) {
    if (item.positions.length < 9 || item.indices.length < 3) continue
    const { min, max } = computeBounds(item.positions)
    accessors.push({
      bufferView: pushView(item.positions, GL_ARRAY_BUFFER),
      componentType: GL_FLOAT,
      count: item.positions.length / 3,
      type: 'VEC3',
      min,
      max
    })
    const attributes: Record<string, number> = { POSITION: accessors.length - 1 }

    if (item.normals && item.normals.length === item.positions.length) {
      accessors.push({
        bufferView: pushView(item.normals, GL_ARRAY_BUFFER),
        componentType: GL_FLOAT,
        count: item.normals.length / 3,
        type: 'VEC3'
      })
      attributes.NORMAL = accessors.length - 1
    }

    accessors.push({
      bufferView: pushView(item.indices, GL_ELEMENT_ARRAY_BUFFER),
      componentType: GL_UNSIGNED_INT,
      count: item.indices.length,
      type: 'SCALAR'
    })

    gltfMeshes.push({
      primitives: [
        {
          attributes,
          indices: accessors.length - 1,
          material: item.material
        }
      ]
    })

    gltfNodes.push({
      mesh: gltfMeshes.length - 1,
      ...(item.name ? { name: item.name } : {}),
      ...(item.extras && Object.keys(item.extras).length ? { extras: item.extras } : {})
    })
  }

  const binCombined = new Uint8Array(byteOffset)
  let ptr = 0
  for (const c of chunks) {
    binCombined.set(c, ptr)
    ptr += c.byteLength
  }

  const gltfJson = {
    asset: { version: '2.0', generator: 'design-agent model preview' },
    scene: 0,
    scenes: [{ nodes: gltfNodes.map((_, idx) => idx) }],
    nodes: gltfNodes,
    meshes: gltfMeshes,
    materials: materialsIn.map((m) => ({
      ...(m.name ? { name: m.name } : {}),
      pbrMetallicRoughness: {
        baseColorFactor: m.baseColor,
        metallicFactor: m.metallic ?? 0,
        roughnessFactor: m.roughness ?? 0.8
      },
      ...(m.baseColor[3] < 1 ? { alphaMode: 'BLEND' } : {})
    })),
    accessors,
    bufferViews,
    buffers: [{ byteLength: byteOffset }]
  }

  return packGlb(gltfJson, binCombined)
}

/** 对齐原版 modelPreviewWorker.js：修复 openskp 导出的 UV V 轴翻转 */
function flipGlbTexcoordV(rawGlb: Uint8Array): Uint8Array {
  const { json, bin } = unpackGlb(rawGlb.slice())
  const texAccessors = new Set<number>()
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      for (const [attrName, accIdx] of Object.entries(prim.attributes ?? {})) {
        if (attrName.startsWith('TEXCOORD_') && typeof accIdx === 'number') {
          texAccessors.add(accIdx)
        }
      }
    }
  }
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  for (const accIdx of texAccessors) {
    const acc = json.accessors?.[accIdx]
    if (!acc || acc.componentType !== GL_FLOAT || acc.type !== 'VEC2' || acc.bufferView === undefined) continue
    const bv = json.bufferViews?.[acc.bufferView]
    if (!bv || (bv.buffer ?? 0) !== 0) continue
    const stride = bv.byteStride || 8
    const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0) + 4
    for (let k = 0; k < acc.count; k++) {
      const off = base + k * stride
      dv.setFloat32(off, 1 - dv.getFloat32(off, true), true)
    }
    if (acc.min && acc.max) {
      const [minV, maxV] = [acc.min[1], acc.max[1]]
      acc.min[1] = 1 - maxV
      acc.max[1] = 1 - minV
    }
  }
  return packGlb(json, bin)
}

function findLocalBlenderExe(): string | null {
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
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmpPath, data)
    renameSync(tmpPath, targetPath)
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

      const resolveMat = (attrs: any): number => {
        const fromObj =
          attrs.materialSource === rhino.ObjectMaterialSource.MaterialFromObject && attrs.materialIndex >= 0
        const mKey = fromObj ? `m${attrs.materialIndex}` : `l${attrs.layerIndex}`
        if (matCache.has(mKey)) return matCache.get(mKey)!
        let mItem: RawMatInput
        // 删过材质的文档索引稀疏：findIndex 取不到时回退图层颜色，不能直接 .get
        const m = fromObj ? materialAt(attrs.materialIndex) : null
        if (m) {
          const pbr = track(m.physicallyBased())
          mItem = pbr.supported
            ? {
                name: m.name,
                baseColor: [pbr.baseColor.r, pbr.baseColor.g, pbr.baseColor.b, pbr.opacity ?? 1],
                metallic: pbr.metallic,
                roughness: pbr.roughness
              }
            : {
                name: m.name,
                baseColor: [
                  srgbToLinear(m.diffuseColor.r),
                  srgbToLinear(m.diffuseColor.g),
                  srgbToLinear(m.diffuseColor.b),
                  1 - (m.transparency || 0)
                ]
              }
        } else {
          const lyr = layerAt(attrs.layerIndex)
          // 图层可以挂渲染材质（lyr.renderMaterialIndex）：优先于图层颜色
          const lyrMat =
            lyr && typeof lyr.renderMaterialIndex === 'number' && lyr.renderMaterialIndex >= 0
              ? materialAt(lyr.renderMaterialIndex)
              : null
          if (lyrMat) {
            const pbr = track(lyrMat.physicallyBased())
            mItem = pbr.supported
              ? {
                  name: lyrMat.name,
                  baseColor: [pbr.baseColor.r, pbr.baseColor.g, pbr.baseColor.b, pbr.opacity ?? 1],
                  metallic: pbr.metallic,
                  roughness: pbr.roughness
                }
              : {
                  name: lyrMat.name,
                  baseColor: [
                    srgbToLinear(lyrMat.diffuseColor.r),
                    srgbToLinear(lyrMat.diffuseColor.g),
                    srgbToLinear(lyrMat.diffuseColor.b),
                    1 - (lyrMat.transparency || 0)
                  ]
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
          items.push({
            kind: 'mesh',
            positions: Float32Array.from(b.position),
            normals,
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
                  const cand = objects.get(i)
                  if (cand.attributes().id === oid) return cand
                  track(cand)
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
                xf: flattenXformRowMajor((g as any).xform),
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
            expandDef(String(iref.parentIdefId), flattenXform(iref.xform), new Set())
            continue
          }

          for (const item of bufferMeshesFromGeometry(geom, attrs, attrs.name || `Object_${idx + 1}`)) {
            pushBuffered(item, null, false)
          }
        }

        if (outMeshes.length === 0) {
          return { ok: false, error: '该 .3dm 文件未包含渲染网格缓存（请在 Rhino 中切换着色模式保存后再试）' }
        }
        const glb = buildGlbFromMeshes(outMeshes, outMats)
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
      const dir = dirname(filePath)
      const mainBytes = new Uint8Array(readFileSync(filePath))
      const fileList = new ajs.FileList()
      fileList.AddFile(basename(filePath), mainBytes)

      if (ext === 'obj') {
        const txt = new TextDecoder().decode(mainBytes)
        const mtlSeen = new Set<string>()
        for (const line of txt.split(/\r?\n/)) {
          const m = /^\s*mtllib\s+(.+?)\s*$/.exec(line)
          if (m) {
            const mtlPath = isAbsolute(m[1]) ? m[1] : resolve(dir, m[1].trim())
            // 只读模型所在目录内的 mtl：OBJ 里的 mtllib 是外部输入，不能借它读任意路径
            if (existsSync(mtlPath) && isPathWithinRoot(dir, mtlPath)) {
              const mtlName = m[1].trim()
              if (!mtlSeen.has(mtlName.toLowerCase())) {
                mtlSeen.add(mtlName.toLowerCase())
                fileList.AddFile(mtlName, new Uint8Array(readFileSync(mtlPath)))
              }
              // .mtl 内 map_Kd/map_Ka 等引用的贴图也要进 FileList，否则 .obj 变纯白模。
              // 行内可能带选项（map_Kd -s 2 2 1 tex.png）：文件名取最后一个 token
              const mtlTxt = readFileSync(mtlPath, 'utf8')
              for (const mm of mtlTxt.matchAll(/^\s*map_(?:Kd|Ka|Ke|Ks|d|bump)\s+(.+?)\s*$/gim)) {
                const tokens = mm[1].trim().split(/\s+/)
                const rawName = tokens[tokens.length - 1] ?? ''
                if (!rawName) continue
                const texPath = isAbsolute(rawName) ? rawName : resolve(dir, rawName)
                if (existsSync(texPath) && isPathWithinRoot(dir, texPath)) {
                  const texName = rawName.replace(/\\/g, '/')
                  if (!mtlSeen.has(texName.toLowerCase())) {
                    mtlSeen.add(texName.toLowerCase())
                    fileList.AddFile(texName, new Uint8Array(readFileSync(texPath)))
                  }
                }
              }
            }
          }
        }
      }

      if (ext === 'gltf') {
        // 非内嵌 .gltf 引用外部 .bin 与贴图：不加入 FileList assimp 必然解析失败
        const txt = new TextDecoder().decode(mainBytes)
        const seen = new Set<string>()
        for (const m of txt.matchAll(/"(?:uri|buffer)"\s*:\s*"([^"]+)"/g)) {
          const ref = m[1]
          if (!ref || ref.startsWith('data:')) continue
          // URI 里的 %20 等编码要解码后才能落到真实文件名；FileList 仍按原 URI 注册
          let decoded = ref
          try {
            decoded = decodeURIComponent(ref.split(/[?#]/)[0])
          } catch {
            decoded = ref
          }
          const refPath = isAbsolute(decoded) ? decoded : resolve(dir, decoded)
          if (existsSync(refPath) && isPathWithinRoot(dir, refPath) && !seen.has(ref.toLowerCase())) {
            seen.add(ref.toLowerCase())
            fileList.AddFile(ref, new Uint8Array(readFileSync(refPath)))
          }
        }
      }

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
      const glbPath = join(dirname(cachedGlbPath), `${basename(cachedGlbPath, '.glb')}.${process.pid}.blend.tmp.glb`)
      let glbContent: Buffer
      try {
        await new Promise<void>((resB, rejB) => {
          execFile(blenderExe, ['-b', '--factory-startup', '-Y', filePath, '--python-expr', expr, '--', glbPath], { timeout: 60000, windowsHide: true }, (err) => (err ? rejB(err) : resB()))
        })
        glbContent = readFileSync(glbPath)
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
