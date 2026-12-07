import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { convertModelToGlb, planModelCacheEviction } from '../src/main/modelConvert'
import { addExternalResources } from '../src/main/modelExternalResources'

const OBJ_TRIANGLE = ['v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'f 1 2 3', ''].join('\n')

describe('convertModelToGlb', () => {
  const dirs: string[] = []
  const makeDir = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'model-convert-'))
    dirs.push(d)
    return d
  }

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('把 OBJ 转成结构合法的 GLB（默认仅返 glbPath，不带 Base64）', async () => {
    const dir = makeDir()
    const objPath = join(dir, 'tri.obj')
    writeFileSync(objPath, OBJ_TRIANGLE)

    const res = await convertModelToGlb(objPath, join(dir, 'cache'))

    expect(res.ok).toBe(true)
    expect(res.detail).toBe('assimpjs')
    expect(res.glbPath).toBeTruthy()
    expect(res.glbBase64).toBeUndefined()
    const glb = readFileSync(res.glbPath!)
    expect(glb.subarray(0, 4).toString('ascii')).toBe('glTF')
    expect(glb.readUInt32LE(4)).toBe(2) // glTF 版本
    expect(glb.readUInt32LE(8)).toBe(glb.byteLength) // header 里的总长度与文件一致
  })

  it('显式传 includeBase64 时才返回 glbBase64', async () => {
    const dir = makeDir()
    const objPath = join(dir, 'tri.obj')
    writeFileSync(objPath, OBJ_TRIANGLE)

    const res = await convertModelToGlb(objPath, join(dir, 'cache'), { includeBase64: true })

    expect(res.ok).toBe(true)
    expect(res.glbBase64).toBeTruthy()
    expect(Buffer.from(res.glbBase64!, 'base64').equals(readFileSync(res.glbPath!))).toBe(true)
  })

  it('命中缓存时不再重复转换', async () => {
    const dir = makeDir()
    const objPath = join(dir, 'tri.obj')
    writeFileSync(objPath, OBJ_TRIANGLE)
    const cacheDir = join(dir, 'cache')

    const first = await convertModelToGlb(objPath, cacheDir)
    const second = await convertModelToGlb(objPath, cacheDir)

    expect(first.ok).toBe(true)
    expect(second.detail).toBe('cached')
    expect(second.glbPath).toBe(first.glbPath)
    expect(second.glbBase64).toBeUndefined()
  })

  it('原生 GLB 直接透传且默认不读入内存', async () => {
    const dir = makeDir()
    const glbPath = join(dir, 'native.glb')
    const fake = Buffer.concat([Buffer.from('glTF', 'ascii'), Buffer.from([2, 0, 0, 0, 0, 0, 0, 0])])
    writeFileSync(glbPath, fake)

    const res = await convertModelToGlb(glbPath, join(dir, 'cache'))

    expect(res.ok).toBe(true)
    expect(res.detail).toBe('native-glb')
    expect(res.glbPath).toBe(glbPath)
    expect(res.glbBase64).toBeUndefined()
  })

  it('未知后缀给出可读错误而不是抛异常', async () => {
    const dir = makeDir()
    const p = join(dir, 'weird.xyz')
    writeFileSync(p, 'x')

    const res = await convertModelToGlb(p, join(dir, 'cache'))

    expect(res.ok).toBe(false)
    expect(res.error).toContain('暂不支持')
  })

  it('.max 给出专有格式提示', async () => {
    const dir = makeDir()
    const p = join(dir, 'scene.max')
    writeFileSync(p, 'x')

    const res = await convertModelToGlb(p, join(dir, 'cache'))

    expect(res.ok).toBe(false)
    expect(res.error).toContain('3ds Max')
  })

  it('外部资源：拒绝目录、保留含空格贴图名、按 mtl 所在目录解析', () => {
    const dir = makeDir()
    const objPath = join(dir, 'model.obj')
    const texName = 'wood grain 2k.png'
    mkdirSync(join(dir, 'sub'))
    writeFileSync(join(dir, 'sub', 'placeholder.txt'), 'placeholder')
    writeFileSync(objPath, ['mtllib ./materials/set.mtl', 'f 1 2 3'].join('\n'))
    const mtlDir = join(dir, 'materials')
    mkdirSync(mtlDir)
    writeFileSync(join(mtlDir, 'set.mtl'), `map_Kd -s 1 1 1 ${texName}\nmap_Ka ./${texName}\n`)
    writeFileSync(join(mtlDir, texName), 'texture')

    const added: string[] = []
    addExternalResources(
      { AddFile: (name) => added.push(name) },
      { mainPath: objPath, ext: 'obj', mainBytes: new Uint8Array(Buffer.from('mtllib ./materials/set.mtl')) }
    )
    expect(added.some((n) => n.endsWith('set.mtl'))).toBe(true)
    expect(added.filter((n) => n.endsWith(texName))).toEqual(['materials/wood grain 2k.png'])
    expect(added.some((n) => n.endsWith('/sub/placeholder.txt'))).toBe(false)
  })

  it('外部资源：glTF 只从 buffers/images 的 uri 取引用，不读 extras', () => {
    const dir = makeDir()
    const gltfPath = join(dir, 'model.gltf')
    writeFileSync(join(dir, 'mesh.bin'), 'bin')
    writeFileSync(join(dir, 'tex.png'), 'tex')
    writeFileSync(join(dir, 'note.txt'), 'secret')
    writeFileSync(gltfPath, JSON.stringify({
      buffers: [{ uri: 'mesh.bin' }],
      images: [{ uri: 'tex.png' }],
      extras: { uri: 'note.txt' }
    }))
    const added: string[] = []
    addExternalResources(
      { AddFile: (name) => added.push(name) },
      { mainPath: gltfPath, ext: 'gltf', mainBytes: new Uint8Array(readFileSync(gltfPath)) }
    )
    expect(added).toEqual(expect.arrayContaining(['mesh.bin', 'tex.png']))
    expect(added).not.toContain('note.txt')
  })

  it('planModelCacheEviction 超上限按最旧 mtime 回收并保留当前文件', () => {
    const doomed = planModelCacheEviction(
      [
        { name: 'a.glb', size: 600, mtimeMs: 10 },
        { name: 'b.glb', size: 400, mtimeMs: 20 },
        { name: 'c.glb', size: 300, mtimeMs: 30 }
      ],
      1000,
      700,
      'a.glb'
    )
    expect(doomed).toEqual(['b.glb', 'c.glb'])
  })
})
