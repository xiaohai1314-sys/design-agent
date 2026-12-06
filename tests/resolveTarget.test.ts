import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolveTarget } from '../src/runtime/tools/workspaceTools'

let root = ''
let outside = ''

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'rt-root-'))
  outside = mkdtempSync(join(tmpdir(), 'rt-out-'))
  mkdirSync(join(root, 'sub'))
  writeFileSync(join(root, 'inside.png'), 'x')
  writeFileSync(join(outside, 'attachment.png'), 'y')
  writeFileSync(join(outside, 'secret.png'), 'z')
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

describe('resolveTarget（附件白名单只读）', () => {
  it('工作区内路径直接放行', () => {
    expect(resolveTarget(root, 'inside.png')).toBe(join(root, 'inside.png'))
  })

  it('白名单内的单文件允许读取', () => {
    const attachment = join(outside, 'attachment.png')
    expect(resolveTarget(root, attachment, [attachment])).toBe(attachment)
  })

  it('白名单外的工作区外路径被拒绝', () => {
    expect(() =>
      resolveTarget(root, join(outside, 'secret.png'), [join(outside, 'attachment.png')])
    ).toThrow()
  })

  it('白名单只对文件生效，目录不因白名单放行', () => {
    expect(() => resolveTarget(root, outside, [outside])).toThrow()
  })
})
