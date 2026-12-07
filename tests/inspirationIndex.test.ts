import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadInspirationIndex } from '../src/runtime/tools/inspirationSearchCore'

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
})
