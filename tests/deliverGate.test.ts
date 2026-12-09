import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDeliverTool } from '../src/runtime/tools/deliver'
import type { Deliverable } from '@shared/protocol'

describe('deliver 审图闸门', () => {
  let root: string
  let imgPath: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'deliver-gate-'))
    imgPath = join(root, 'result.png')
    writeFileSync(imgPath, Buffer.from('not-a-real-png'))
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const run = (
    tool: ReturnType<typeof createDeliverTool>,
    path: string
  ): Promise<unknown> =>
    tool.func({ items: [{ path }] }, {} as never, {} as never) as Promise<unknown>

  it('硬闸门（默认）：审图未通过的图禁止交付', async () => {
    const tool = createDeliverTool({
      rootDir: root,
      onDeliver: () => {},
      getReviewVerdict: () => ({ pass: false, issues: ['墙数量不对'] })
    })
    await expect(run(tool, imgPath)).rejects.toThrow(/未通过自动审图/)
  })

  it('软闸门：审图未通过仍交付，但在备注里提示', async () => {
    let delivered: Deliverable[] = []
    const tool = createDeliverTool({
      rootDir: root,
      onDeliver: (items) => {
        delivered = items
      },
      getReviewVerdict: () => ({ pass: false, issues: ['墙数量不对'] }),
      reviewGate: 'soft'
    })
    const out = String(await run(tool, imgPath))
    expect(delivered).toHaveLength(1)
    expect(out).toContain('软闸门')
  })

  it('审图通过：正常交付，不带未通过提示', async () => {
    let delivered: Deliverable[] = []
    const tool = createDeliverTool({
      rootDir: root,
      onDeliver: (items) => {
        delivered = items
      },
      getReviewVerdict: () => ({ pass: true, issues: [] })
    })
    const out = String(await run(tool, imgPath))
    expect(delivered).toHaveLength(1)
    expect(out).not.toContain('未通过自动审图')
  })
})
