import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverModelingPresets, verifyPresetIntegrity } from '../src/runtime/presets'

let sandbox = ''

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'preset-integrity-test-'))
  // 造一个最小预置包：scripts/run.rb + textures/oak.png
  const dir = join(sandbox, 'demo-preset-v1', 'scripts')
  mkdirSync(dir, { recursive: true })
  mkdirSync(join(sandbox, 'demo-preset-v1', 'textures'), { recursive: true })
  writeFileSync(join(dir, 'run.rb'), 'class Demo; end', 'utf8')
  writeFileSync(join(sandbox, 'demo-preset-v1', 'textures', 'oak.png'), 'fake-png-bytes')
})

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

const sha = (content: string | Buffer): string =>
  createHash('sha256').update(content).digest('hex')

describe('verifyPresetIntegrity', () => {
  it('全部文件哈希匹配时返回 null', () => {
    expect(
      verifyPresetIntegrity(join(sandbox, 'demo-preset-v1'), {
        'scripts/run.rb': sha('class Demo; end'),
        'textures/oak.png': sha('fake-png-bytes')
      })
    ).toBeNull()
  })

  it('哈希不匹配时返回文件名与差异描述', () => {
    const result = verifyPresetIntegrity(join(sandbox, 'demo-preset-v1'), {
      'scripts/run.rb': sha('TAMPERED')
    })
    expect(result).toContain('scripts/run.rb')
    expect(result).toContain('哈希不匹配')
  })

  it('清单声明了不存在的文件时报缺少', () => {
    const result = verifyPresetIntegrity(join(sandbox, 'demo-preset-v1'), {
      'scripts/missing.rb': sha('x')
    })
    expect(result).toContain('缺少文件')
  })
})

describe('discoverModelingPresets 完整性门禁', () => {
  function writeManifest(integrity: Record<string, string> | null): void {
    const manifest = {
      presets: [
        {
          id: 'demo-preset-v1',
          title: '演示包',
          targetHost: 'sketchup',
          entryScript: 'scripts/run.rb',
          ...(integrity ? { integrity } : {})
        }
      ]
    }
    writeFileSync(join(sandbox, 'manifest.json'), JSON.stringify(manifest), 'utf8')
  }

  it('integrity 全部匹配 → 正常加载', () => {
    writeManifest({
      'scripts/run.rb': sha('class Demo; end'),
      'textures/oak.png': sha('fake-png-bytes')
    })
    const presets = discoverModelingPresets(sandbox)
    expect(presets).toHaveLength(1)
    expect(presets[0].id).toBe('demo-preset-v1')
  })

  it('文件被篡改 → 拒绝加载该预置包', () => {
    writeManifest({ 'scripts/run.rb': sha('ORIGINAL-CONTENT') })
    const presets = discoverModelingPresets(sandbox)
    expect(presets).toHaveLength(0)
  })

  it('清单未声明 integrity → 保持原行为直接加载（向后兼容）', () => {
    writeManifest(null)
    const presets = discoverModelingPresets(sandbox)
    expect(presets).toHaveLength(1)
  })
})
