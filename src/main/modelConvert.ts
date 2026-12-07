import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import type { ModelPreviewResult } from '@shared/ipc'
import { isPathWithinRoot } from '@shared/workspacePaths'
import {
  applyXformAndYUp as applyXformAndYUpPure,
  det3 as det3Of,
  flattenXformRowMajor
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

export async function convertModelToGlb(
  filePath: string,
  cacheDir: string
): Promise<ModelPreviewResult> {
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
      const bytes = readFileSync(filePath)
      return { ok: true, glbBase64: bytes.toString('base64'), detail: 'native-glb' }
    }

    const key = createHash('sha256')
      .update(`${filePath}:${st.size}:${Math.floor(st.mtimeMs)}`)
      .digest('hex')
      .slice(0, 20)
    const cachedGlbPath = join(cacheDir, `${key}.glb`)

    if (existsSync(cachedGlbPath) && statSync(cachedGlbPath).size > 32) {
      return {
        ok: true,
        glbBase64: readFileSync(cachedGlbPath).toString('base64'),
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
      writeFileSync(cachedGlbPath, fixed)
      return { ok: true, glbBase64: Buffer.from(fixed).toString('base64'), detail: 'openskp' }
    }

    if (ext === '3dm') {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rhino3dmInit = require('rhino3dm')
      const initFn = typeof rhino3dmInit === 'function' ? rhino3dmInit : rhino3dmInit.default
      const rhino = await initFn()
      const doc = rhino.File3dm.fromByteArray(new Uint8Array(readFileSync(filePath)))
      if (!doc) throw new Error('无法解析 .3dm 文件')

      const layers = doc.layers()
      const materials = doc.materials()
      const outMats: RawMatInput[] = []
      const matCache = new Map<string, number>()

      const resolveMat = (attrs: any): number => {
        const fromObj =
          attrs.materialSource === rhino.ObjectMaterialSource.MaterialFromObject &&
          attrs.materialIndex >= 0 &&
          attrs.materialIndex < materials.count
        const mKey = fromObj ? `m${attrs.materialIndex}` : `l${attrs.layerIndex}`
        if (matCache.has(mKey)) return matCache.get(mKey)!
        let mItem: RawMatInput
        if (fromObj) {
          const m = materials.get(attrs.materialIndex)
          const pbr = m.physicallyBased()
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
          const lyr = attrs.layerIndex >= 0 && attrs.layerIndex < layers.count ? layers.get(attrs.layerIndex) : null
          const col = lyr?.color ?? { r: 200, g: 200, b: 200, a: 255 }
          mItem = {
            name: lyr?.fullPath,
            baseColor: [srgbToLinear(col.r), srgbToLinear(col.g), srgbToLinear(col.b), 1]
          }
        }
        outMats.push(mItem)
        matCache.set(mKey, outMats.length - 1)
        return outMats.length - 1
      }

      const outMeshes: RawMeshInput[] = []
      const objects = doc.objects()

      // 块实例（门窗/家具/柱网在 Rhino 里基本都是块引用）：InstanceReference 通过
      // parentIdefId（字符串 UUID，不是序号）指向 InstanceDefinition；定义里对象 id
      // 在 attributes().id 上，实例变换在 iref.xform 上。按定义 id → 网格列表建映射，
      // 主循环里遇到块引用就按实例矩阵展开；跳过定义原型对象，避免原点冒出幽灵几何。
      const defs = doc.instanceDefinitions()
      const defIdToGeom = new Map<string, any[]>()
      const tempMeshes: any[] = [] // getMesh 产生的临时句柄，最后统一释放
      if (defs) {
        for (let d = 0; d < defs.count; d++) {
          const def = defs.get(d)
          const rawIds: unknown = def?.getObjectIds?.() ?? []
          const idList: string[] = Array.isArray(rawIds) ? rawIds.map(String) : []
          const geoms: any[] = []
          for (const oid of idList) {
            let ref: any = null
            for (let i = 0; i < objects.count; i++) {
              const cand = objects.get(i)
              if (cand.attributes().id === oid) {
                ref = cand
                break
              }
            }
            if (!ref) continue
            const g = ref.geometry()
            if (!g) continue
            if (g.objectType === rhino.ObjectType.Mesh) geoms.push(g)
            else if (g.objectType === rhino.ObjectType.Brep && g.faces) {
              const faces = g.faces()
              for (let f = 0; f < faces.count; f++) {
                const fm = faces.get(f).getMesh(rhino.MeshType.Any)
                if (fm) {
                  geoms.push(fm)
                  tempMeshes.push(fm)
                }
              }
            } else if (
              (g.objectType === rhino.ObjectType.Extrusion || g.objectType === rhino.ObjectType.SubD) &&
              g.getMesh
            ) {
              const gm = g.getMesh(rhino.MeshType.Any)
              if (gm) {
                geoms.push(gm)
                tempMeshes.push(gm)
              }
            }
          }
          defIdToGeom.set(String(def.id), geoms)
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

      const pushMesh = (
        rm: any,
        attrs: any,
        xform: number[] | null,
        flip: boolean,
        name: string
      ): void => {
        const b = rm.toThreejsBuffers(false)
        const posLen = b.position.length
        const idxLen = b.index?.length ?? b.position.length / 3
        if (!posLen || !idxLen) return
        const positions = applyXformAndYUp(b.position, xform, false)
        const hasNorms = b.normal?.length === b.position.length
        const normals = hasNorms ? applyXformAndYUp(b.normal, xform, true) : undefined
        let indices: Uint32Array
        if (b.index) {
          const idxArr = new Uint32Array(b.index.length)
          for (let q = 0; q < b.index.length; q++) idxArr[q] = b.index[q]
          indices = flip ? flipWinding(idxArr) : idxArr
        } else {
          const cnt = b.position.length / 3
          const idxArr = new Uint32Array(cnt)
          for (let q = 0; q < cnt; q++) idxArr[q] = q
          indices = flip ? flipWinding(idxArr) : idxArr
        }
        const lyr =
          attrs.layerIndex >= 0 && attrs.layerIndex < layers.count ? layers.get(attrs.layerIndex) : null
        outMeshes.push({
          positions,
          normals,
          indices,
          material: resolveMat(attrs),
          name,
          extras: lyr ? { layer: lyr.fullPath } : undefined
        })
      }

      let instanceExpanded = 0
      try {
        for (let idx = 0; idx < objects.count; idx++) {
          const obj = objects.get(idx)
          const attrs = obj.attributes()
          // 块定义原型：只在展开实例时使用，跳过避免在 (0,0,0) 冒出幽灵几何
          if (attrs.isInstanceDefinitionObject) continue
          const geom = obj.geometry()
          if (!geom) continue

          if (geom.objectType === rhino.ObjectType.InstanceReference) {
            const iref = geom as any
            const geoms = defIdToGeom.get(String(iref.parentIdefId))
            if (!geoms || geoms.length === 0) continue
            const xf = flattenXform(iref.xform)
            const mirrored = xf ? det3(xf) < 0 : false
            const instName = attrs.name || `Instance_${idx + 1}`
            for (const gm of geoms) {
              pushMesh(gm, attrs, xf, mirrored, instName)
              instanceExpanded++
            }
            continue
          }

          const rMeshes: any[] = []
          if (geom.objectType === rhino.ObjectType.Mesh) {
            rMeshes.push(geom)
          } else if (geom.objectType === rhino.ObjectType.Brep && geom.faces) {
            const faces = geom.faces()
            for (let f = 0; f < faces.count; f++) {
              const fm = faces.get(f).getMesh(rhino.MeshType.Any)
              if (fm) {
                rMeshes.push(fm)
                tempMeshes.push(fm)
              }
            }
          } else if (
            (geom.objectType === rhino.ObjectType.Extrusion || geom.objectType === rhino.ObjectType.SubD) &&
            geom.getMesh
          ) {
            const gm = geom.getMesh(rhino.MeshType.Any)
            if (gm) {
              rMeshes.push(gm)
              tempMeshes.push(gm)
            }
          }
          if (rMeshes.length === 0) continue

          for (const rm of rMeshes) {
            pushMesh(rm, attrs, null, false, attrs.name || `Object_${idx + 1}`)
          }
        }

        if (outMeshes.length === 0) {
          return { ok: false, error: '该 .3dm 文件未包含渲染网格缓存（请在 Rhino 中切换着色模式保存后再试）' }
        }
        const glb = buildGlbFromMeshes(outMeshes, outMats)
        const detail = instanceExpanded > 0 ? `rhino3dm (${outMeshes.length} nodes, ${instanceExpanded} instance meshes)` : `rhino3dm (${outMeshes.length} nodes)`
        writeFileSync(cachedGlbPath, glb)
        return { ok: true, glbBase64: Buffer.from(glb).toString('base64'), detail }
      } finally {
        // rhino3dm 的 Embind 句柄必须用 delete() 释放（destroy() 在空文档上会抛
        // WASM table 错误、非空文档上也不真正释放）；临时 getMesh 句柄先单独释放
        for (const tm of tempMeshes) {
          try {
            tm.delete?.()
          } catch {
            // 已随文档释放时忽略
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
              // .mtl 内 map_Kd/map_Ka 等引用的贴图也要进 FileList，否则 .obj 变纯白模
              const mtlTxt = readFileSync(mtlPath, 'utf8')
              for (const mm of mtlTxt.matchAll(/^\s*map_(?:Kd|Ka|Ke|Ks|d|bump)\s+(.+?)\s*$/gim)) {
                const texPath = isAbsolute(mm[1]) ? mm[1] : resolve(dir, mm[1].trim())
                if (existsSync(texPath) && isPathWithinRoot(dir, texPath)) {
                  const texName = mm[1].trim().replace(/\\/g, '/')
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
          const refPath = isAbsolute(ref) ? ref : resolve(dir, ref)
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
      writeFileSync(cachedGlbPath, glbContent)
      return { ok: true, glbBase64: Buffer.from(glbContent).toString('base64'), detail: 'assimpjs' }
    }

    if (ext === 'blend') {
      const blenderExe = findLocalBlenderExe()
      if (!blenderExe) {
        return { ok: false, error: '预览 .blend 需要本机已安装 Blender' }
      }
      const expr = [
        'import bpy, sys',
        "out = sys.argv[sys.argv.index('--') + 1]",
        "bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_apply=True, export_cameras=False, export_lights=False)"
      ].join('\n')
      await new Promise<void>((resB, rejB) => {
        execFile(
          blenderExe,
          ['-b', '--factory-startup', '-Y', filePath, '--python-expr', expr, '--', cachedGlbPath],
          { timeout: 60000, windowsHide: true },
          (err) => (err ? rejB(err) : resB())
        )
      })
      return { ok: true, glbBase64: readFileSync(cachedGlbPath).toString('base64'), detail: 'blender-cli' }
    }

    return { ok: false, error: `暂不支持直接三维预览 .${ext} 格式` }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
