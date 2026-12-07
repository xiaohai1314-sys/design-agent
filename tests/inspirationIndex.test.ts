import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadInspirationIndex } from '../src/runtime/tools/inspirationSearchCore'
import { scanFolder } from '../src/main/inspirationScan'

function makeFolder(): string {
  return mkdtempSync(join(tmpdir(), 'inspiration-index-'))
}

function writeIndex(folder: string, name: string, title: string): void {
  writeFileSync(join(folder, name), JSON.stringify({
    version: 2,
    records: [{ id: title, kind: 'asset', title, tags: [], source: 'test' }]
  }))
}

describe('inspiration index loading', () => {
  it('new index wins over legacy v2', () => {
    const folder = makeFolder()
    try {
      writeIndex(folder, 'inspiration-index-v2.json', 'legacy')
      writeIndex(folder, 'inspiration-index.json', 'current')
      expect(loadInspirationIndex(folder)?.map((r) => r.title)).toEqual(['current'])
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('broken new index does not block legacy fallback', () => {
    const folder = makeFolder()
    try {
      writeFileSync(join(folder, 'inspiration-index.json'), '{broken')
      writeIndex(folder, 'inspiration-index-v2.json', 'legacy')
      expect(loadInspirationIndex(folder)?.map((r) => r.title)).toEqual(['legacy'])
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('root-level 1K/2K texture sets stay inside the library', () => {
    const folder = makeFolder()
    try {
      for (const res of ['1K', '2K']) {
        const dir = join(folder, res)
        mkdirSync(dir)
        writeFileSync(join(dir, `${res}_diffuse.jpg`), Buffer.from([1, 2, 3]))
        writeFileSync(join(dir, `${res}_normal.jpg`), Buffer.from([1, 2, 3]))
      }
      const records = scanFolder(folder).records.filter((r) => r.channels)
      expect(records).toHaveLength(2)
      expect(records.every((r) => !(r.localPath ?? '').includes('..'))).toBe(true)
      expect(records.map((r) => r.localPath).sort()).toEqual(['1K', '2K'])
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
