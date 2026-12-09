/**
 * GLB 打包与 UV 处理（从 modelConvert 拆出，控制单文件行数预算，ADR #13）。
 * 纯函数、无 Electron 依赖，供模型预览 worker 调用。
 */

const GL_ARRAY_BUFFER = 34962
const GL_ELEMENT_ARRAY_BUFFER = 34963
const GL_FLOAT = 5126
const GL_UNSIGNED_INT = 5125

const pad4 = (n: number): number => (4 - (n % 4)) % 4
export function computeBounds(pos: Float32Array): { min: [number, number, number]; max: [number, number, number] } {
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
export interface RawMeshInput {
  positions: Float32Array
  normals?: Float32Array
  /** 与 positions 一一对应的 UV（u,v 交替）；缺失则不写 TEXCOORD_0 */
  uvs?: Float32Array
  indices: Uint32Array
  material: number
  name?: string
  extras?: Record<string, unknown>
}
export interface RawMatInput {
  name?: string
  baseColor: [number, number, number, number]
  metallic?: number
  roughness?: number
  /** 基础色贴图；Rhino 只存路径，能按 .3dm 目录找回文件时才带上 */
  baseColorTexture?: { bytes: Uint8Array; mime: string }
}
export function packGlb(jsonObj: Record<string, unknown>, binBuf: Uint8Array): Uint8Array {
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
export function unpackGlb(glb: Uint8Array): { json: Record<string, any>; bin: Uint8Array } {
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
export function buildGlbFromMeshes(meshesIn: RawMeshInput[], materialsIn: RawMatInput[]): Uint8Array {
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

    if (item.uvs && item.uvs.length === (item.positions.length / 3) * 2) {
      accessors.push({
        bufferView: pushView(item.uvs, GL_ARRAY_BUFFER),
        componentType: GL_FLOAT,
        count: item.uvs.length / 2,
        type: 'VEC2'
      })
      attributes.TEXCOORD_0 = accessors.length - 1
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

  // 贴图字节直接嵌进 BIN：images.bufferView → textures.source → 材质的 baseColorTexture
  const gltfImages: Array<Record<string, unknown>> = []
  const gltfTextures: Array<Record<string, unknown>> = []
  const materialTextureIndex = new Map<number, number>()
  materialsIn.forEach((m, mi) => {
    if (!m.baseColorTexture) return
    const pad = pad4(byteOffset)
    if (pad) {
      chunks.push(new Uint8Array(pad))
      byteOffset += pad
    }
    bufferViews.push({ buffer: 0, byteOffset, byteLength: m.baseColorTexture.bytes.byteLength })
    chunks.push(m.baseColorTexture.bytes)
    byteOffset += m.baseColorTexture.bytes.byteLength
    gltfImages.push({ bufferView: bufferViews.length - 1, mimeType: m.baseColorTexture.mime })
    gltfTextures.push({ sampler: 0, source: gltfImages.length - 1 })
    materialTextureIndex.set(mi, gltfTextures.length - 1)
  })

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
    materials: materialsIn.map((m, mi) => ({
      ...(m.name ? { name: m.name } : {}),
      pbrMetallicRoughness: {
        baseColorFactor: m.baseColor,
        metallicFactor: m.metallic ?? 0,
        roughnessFactor: m.roughness ?? 0.8,
        ...(materialTextureIndex.has(mi)
          ? { baseColorTexture: { index: materialTextureIndex.get(mi) } }
          : {})
      },
      ...(m.baseColor[3] < 1 ? { alphaMode: 'BLEND' } : {})
    })),
    accessors,
    bufferViews,
    ...(gltfImages.length
      ? {
          images: gltfImages,
          samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
          textures: gltfTextures
        }
      : {}),
    buffers: [{ byteLength: byteOffset }]
  }

  return packGlb(gltfJson, binCombined)
}

/** 对齐原版 modelPreviewWorker.js：修复 openskp 导出的 UV V 轴翻转 */
export function flipGlbTexcoordV(rawGlb: Uint8Array): Uint8Array {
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
