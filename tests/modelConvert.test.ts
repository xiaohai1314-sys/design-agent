import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { convertModelToGlb } from '../src/main/modelConvert'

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

  it('把 OBJ 转成结构合法的 GLB', async () => {
    const dir = makeDir()
    const objPath = join(dir, 'tri.obj')
    writeFileSync(objPath, OBJ_TRIANGLE)

    const res = await convertModelToGlb(objPath, join(dir, 'cache'))

    expect(res.ok).toBe(true)
    expect(res.detail).toBe('assimpjs')
    const glb = Buffer.from(res.glbBase64 ?? '', 'base64')
    expect(glb.subarray(0, 4).toString('ascii')).toBe('glTF')
    expect(glb.readUInt32LE(4)).toBe(2) // glTF 版本
    expect(glb.readUInt32LE(8)).toBe(glb.byteLength) // header 里的总长度与文件一致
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
    expect(second.glbBase64).toBe(first.glbBase64)
  })

  it('原生 GLB 直接透传', async () => {
    const dir = makeDir()
    const glbPath = join(dir, 'native.glb')
    const fake = Buffer.concat([Buffer.from('glTF', 'ascii'), Buffer.from([2, 0, 0, 0, 0, 0, 0, 0])])
    writeFileSync(glbPath, fake)

    const res = await convertModelToGlb(glbPath, join(dir, 'cache'))

    expect(res.ok).toBe(true)
    expect(res.detail).toBe('native-glb')
    expect(Buffer.from(res.glbBase64 ?? '', 'base64').equals(fake)).toBe(true)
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
})
