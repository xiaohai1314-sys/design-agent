import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { convertModelToGlb } from '../src/main/modelConvert'

/**
 * .3dm 贴图通道：Rhino 只存贴图路径，不存字节。
 * 能按 .3dm 同目录找回文件时，GLB 应带 TEXCOORD_0 + 内嵌贴图；找不到时只保留 UV。
 * 样本由 rhino3dm 现场生成，不依赖仓库外的二进制。
 */

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

const readGlbJson = (glb: Buffer): Record<string, any> => {
  const jsonLen = glb.readUInt32LE(12)
  return JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8'))
}

const build3dm = async (withTexture: boolean): Promise<Uint8Array> => {
  const rhino3dm: any = await import('rhino3dm')
  const rhino = await (rhino3dm.default ?? rhino3dm)()
  const doc = new rhino.File3dm()
  const mesh = new rhino.Mesh()
  mesh.vertices().add(0, 0, 0)
  mesh.vertices().add(1, 0, 0)
  mesh.vertices().add(0, 1, 0)
  mesh.faces().addTriFace(0, 1, 2)
  mesh.textureCoordinates().add(0, 0)
  mesh.textureCoordinates().add(1, 0)
  mesh.textureCoordinates().add(0, 1)
  const mat = new rhino.Material()
  mat.name = '木纹'
  if (withTexture) mat.setBitmapTextureFilename('tex.png')
  const matIndex = doc.materials().add(mat)
  const attrs = new rhino.ObjectAttributes()
  attrs.materialSource = rhino.ObjectMaterialSource.MaterialFromObject
  attrs.materialIndex = matIndex
  doc.objects().addMesh(mesh, attrs)
  return doc.toByteArray()
}

describe('convertModelToGlb .3dm UV 贴图', () => {
  const dirs: string[] = []
  const tmp = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'model-3dm-'))
    dirs.push(d)
    return d
  }
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('UV 写入 TEXCOORD_0，贴图文件存在时内嵌图片与材质引用', async () => {
    const dir = tmp()
    const modelPath = join(dir, 'box.3dm')
    writeFileSync(modelPath, Buffer.from(await build3dm(true)))
    writeFileSync(join(dir, 'tex.png'), PNG_1PX)

    const res = await convertModelToGlb(modelPath, join(dir, 'cache'))
    expect(res.ok).toBe(true)
    const json = readGlbJson(readFileSync(res.glbPath!))
    const prim = json.meshes[0].primitives[0]
    expect(prim.attributes.TEXCOORD_0).toBeTypeOf('number')
    expect(json.images).toHaveLength(1)
    expect(json.images[0].mimeType).toBe('image/png')
    expect(json.textures[0].source).toBe(0)
    expect(json.materials[0].pbrMetallicRoughness.baseColorTexture).toEqual({ index: 0 })
  })

  it('贴图文件缺失时仍导出 UV，但不引用图片', async () => {
    const dir = tmp()
    const modelPath = join(dir, 'box.3dm')
    writeFileSync(modelPath, Buffer.from(await build3dm(true)))

    const res = await convertModelToGlb(modelPath, join(dir, 'cache'))
    expect(res.ok).toBe(true)
    const json = readGlbJson(readFileSync(res.glbPath!))
    expect(json.meshes[0].primitives[0].attributes.TEXCOORD_0).toBeTypeOf('number')
    expect(json.images).toBeUndefined()
    expect(json.materials[0].pbrMetallicRoughness.baseColorTexture).toBeUndefined()
  })
})
