import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { addExternalResources, textureCandidatePaths } from '../src/main/modelExternalResources'

/**
 * 外部贴图注册：obj/gltf 之外补 fbx/dae。
 * 只注册「通过路径边界 + 存在性」校验的文件，越界引用必须被丢弃。
 */

const dir = mkdtempSync(join(tmpdir(), 'design-agent-extres-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const collect = () => {
  const names: string[] = []
  const fileList = {
    AddFile: (name: string) => {
      names.push(name)
    }
  }
  return { names, fileList }
}

const setupModel = (name: string, content: string): string => {
  const path = join(dir, name)
  writeFileSync(path, content)
  return path
}

describe('addExternalResources · dae', () => {
  it('注册 <init_from> 引用的贴图', () => {
    mkdirSync(join(dir, 'tex'), { recursive: true })
    writeFileSync(join(dir, 'tex', 'wood.png'), 'png')
    const model = setupModel(
      'scene.dae',
      `<?xml version="1.0"?><COLLADA><library_images>
        <image id="img1"><init_from>tex/wood.png</init_from></image>
      </library_images></COLLADA>`
    )
    const { names, fileList } = collect()
    addExternalResources(fileList, { mainPath: model, ext: 'dae', mainBytes: new Uint8Array(readFileSync(model)) })
    expect(names).toEqual(['tex/wood.png'])
  })

  it('越界路径（../）不注册', () => {
    const model = setupModel(
      'escape.dae',
      `<COLLADA><library_images><image><init_from>../../secret.png</init_from></image></library_images></COLLADA>`
    )
    const { names, fileList } = collect()
    addExternalResources(fileList, { mainPath: model, ext: 'dae', mainBytes: new Uint8Array(readFileSync(model)) })
    expect(names).toEqual([])
  })
})

describe('addExternalResources · fbx', () => {
  it('ASCII FBX 读 FileName 引用的贴图', () => {
    mkdirSync(join(dir, 'fbxtex'), { recursive: true })
    writeFileSync(join(dir, 'fbxtex', 'brick.jpg'), 'jpg')
    const model = setupModel(
      'house.fbx',
      `; FBX 7.4.0 project file
      Texture: "fbxtex/brick.jpg", Type: "TextureVideoClip" {
        FileName: "fbxtex/brick.jpg"
      }`
    )
    const { names, fileList } = collect()
    addExternalResources(fileList, { mainPath: model, ext: 'fbx', mainBytes: new Uint8Array(readFileSync(model)) })
    expect(names).toEqual(['fbxtex/brick.jpg'])
  })

  it('二进制 FBX 里内嵌的贴图字符串也能识别（按扩展名扫描）', () => {
    mkdirSync(join(dir, 'bintex'), { recursive: true })
    writeFileSync(join(dir, 'bintex', 'stone.tga'), 'tga')
    const model = join(dir, 'binary.fbx')
    // 模拟二进制 FBX：可读片段中夹带贴图相对路径
    writeFileSync(model, Buffer.concat([Buffer.from('Kaydara FBX Binary  \0', 'latin1'), Buffer.from('bintex/stone.tga\0', 'latin1')]))
    const { names, fileList } = collect()
    addExternalResources(fileList, { mainPath: model, ext: 'fbx', mainBytes: new Uint8Array(readFileSync(model)) })
    expect(names).toEqual(['bintex/stone.tga'])
  })

  it('不存在的贴图静默跳过，不抛错', () => {
    const model = setupModel('missing.fbx', 'FileName: "nope/missing.png"')
    const { names, fileList } = collect()
    expect(() =>
      addExternalResources(fileList, { mainPath: model, ext: 'fbx', mainBytes: new Uint8Array(readFileSync(model)) })
    ).not.toThrow()
    expect(names).toEqual([])
  })
})

describe('textureCandidatePaths（.3dm 贴图查找）', () => {
  const model = join(dir, 'scene.3dm')

  it('Windows 原路径失效时，按相对尾段与常见子目录找同名贴图', () => {
    const candidates = textureCandidatePaths(model, 'C:\\Users\\designer\\project\\textures\\wood.png')
    expect(candidates[0]).toBe('C:/Users/designer/project/textures/wood.png')
    expect(candidates).toContain(join(dir, 'textures', 'wood.png'))
    expect(candidates).toContain(join(dir, 'wood.png'))
    expect(candidates).toContain(join(dir, 'maps', 'wood.png'))
    // 不向上越界到模型目录之外（原路径除外）
    expect(candidates.slice(1).every((candidate) => candidate.startsWith(dir))).toBe(true)
  })

  it('相对路径与空名处理', () => {
    expect(textureCandidatePaths(model, 'tex/brick.jpg')).toContain(join(dir, 'tex', 'brick.jpg'))
    expect(textureCandidatePaths(model, '')).toEqual([])
    expect(textureCandidatePaths(model, '..')).toEqual([])
  })
})
