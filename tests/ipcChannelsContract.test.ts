import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { IPC_CHANNELS } from '../src/shared/ipc'

const ROOT = process.cwd()

function readTsTree(dir: string): string {
  return readdirSync(dir, { withFileTypes: true })
    .map((entry) => {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) return readTsTree(full)
      return full.endsWith('.ts') ? readFileSync(full, 'utf8') : ''
    })
    .join('\n')
}

const preloadSource = readFileSync(join(ROOT, 'src/preload/index.ts'), 'utf8')
const mainSource = readTsTree(join(ROOT, 'src/main'))
const entries = Object.entries(IPC_CHANNELS)

describe('IPC 通道契约', () => {
  it('通道名唯一，无重复注册', () => {
    const values = entries.map(([, value]) => value)
    expect(new Set(values).size).toBe(values.length)
  })

  it('每个通道都在 preload 暴露', () => {
    const missing = entries
      .filter(([key]) => !preloadSource.includes(`IPC_CHANNELS.${key}`))
      .map(([key]) => key)
    expect(missing).toEqual([])
  })

  it('每个通道都在主进程注册或监听', () => {
    const missing = entries
      .filter(([key]) => !mainSource.includes(`IPC_CHANNELS.${key}`))
      .map(([key]) => key)
    expect(missing).toEqual([])
  })
})
