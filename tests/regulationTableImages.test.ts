import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveCorpusRelative, resolveTableImages } from '../src/shared/regulationTableImages'

describe('resolveCorpusRelative', () => {
  let root = ''
  let pkg = ''

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'reg-path-'))
    pkg = join(root, 'GB50016-2014-语料包')
    mkdirSync(join(pkg, 'tables'), { recursive: true })
    writeFileSync(join(pkg, 'tables', '表5.1.2.jpg'), 'x')
    writeFileSync(join(pkg, '官方.pdf'), 'x')
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('子文件夹布局：按语料文件所在目录解析 tables/', () => {
    expect(resolveCorpusRelative('tables/表5.1.2.jpg', root, pkg)).toBe(join(pkg, 'tables', '表5.1.2.jpg'))
    expect(resolveCorpusRelative('官方.pdf', root, pkg)).toBe(join(pkg, '官方.pdf'))
  })

  it('平铺布局：包目录找不到时回落规范库根目录', () => {
    mkdirSync(join(root, 'tables'), { recursive: true })
    writeFileSync(join(root, 'tables', '表7.4.5.png'), 'x')
    expect(resolveCorpusRelative('tables/表7.4.5.png', root, pkg)).toBe(join(root, 'tables', '表7.4.5.png'))
    expect(resolveCorpusRelative('tables/表7.4.5.png', root)).toBe(join(root, 'tables', '表7.4.5.png'))
  })

  it('文件不存在返回 undefined，不编造路径', () => {
    expect(resolveCorpusRelative('tables/不存在.jpg', root, pkg)).toBeUndefined()
    expect(resolveCorpusRelative('', root, pkg)).toBeUndefined()
  })

  it('绝对路径原样校验存在性', () => {
    const abs = join(pkg, '官方.pdf')
    expect(resolveCorpusRelative(abs, root)).toBe(abs)
    expect(resolveCorpusRelative(join(root, '没有.pdf'), root)).toBeUndefined()
  })
})

describe('resolveTableImages', () => {
  it('只收图片扩展名且真实存在的文件', () => {
    const root = mkdtempSync(join(tmpdir(), 'reg-img-'))
    try {
      mkdirSync(join(root, 'tables'), { recursive: true })
      writeFileSync(join(root, 'tables', 'a.png'), 'x')
      const out = resolveTableImages(['tables/a.png', 'tables/b.exe', 'tables/miss.jpg', 42, ''], root)
      expect(out).toEqual([join(root, 'tables', 'a.png')])
      expect(resolveTableImages('not-array', root)).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
