import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parsePptxDeck } from '@shared/pptParser'
import type { PptProposal } from '@shared/protocol'
import {
  isPptOperationWithinScope,
  validatePptProposal
} from '@shared/pptProposalScope'
import { createPptWorkbenchTool } from '../src/runtime/tools/pptWorkbenchTool'

const FIXTURE = join(process.cwd(), 'scripts', 'fixtures', 'ppt', 'sample.pptx')

describe('PPT 提案选区范围校验', () => {
  it('元素引用只放行绑定到该元素的元素级操作，页面级 add_note 与缺 elementId 均越界', () => {
    const refs = [{ kind: 'element' as const, slideId: 'slide-1', elementId: 'slide-1-el-2' }]
    expect(
      isPptOperationWithinScope(
        { op: 'update_text', slideId: 'slide-1', elementId: 'slide-1-el-2', text: 'x' },
        refs
      )
    ).toBe(true)
    expect(
      isPptOperationWithinScope({ op: 'update_text', slideId: 'slide-1', text: 'x' }, refs)
    ).toBe(false)
    expect(
      isPptOperationWithinScope(
        { op: 'update_text', slideId: 'slide-1', elementId: 'slide-1-el-9', text: 'x' },
        refs
      )
    ).toBe(false)
    expect(
      isPptOperationWithinScope({ op: 'add_note', slideId: 'slide-1', note: '备注' }, refs)
    ).toBe(false)
  })

  it('页面引用允许该页上的任意提案操作（含 add_note）', () => {
    const refs = [{ kind: 'slide' as const, slideId: 'slide-1' }]
    expect(
      isPptOperationWithinScope({ op: 'add_note', slideId: 'slide-1', note: '备注' }, refs)
    ).toBe(true)
    expect(
      isPptOperationWithinScope(
        { op: 'update_text', slideId: 'slide-1', elementId: 'slide-1-el-2', text: 'x' },
        refs
      )
    ).toBe(true)
    expect(
      isPptOperationWithinScope({ op: 'add_note', slideId: 'slide-2', note: '备注' }, refs)
    ).toBe(false)
  })

  it('接受提案复核：拒绝越界、缺 elementId、非提案操作类型与缺少选区信息', () => {
    const scopeReferences = [
      { kind: 'element' as const, slideId: 'slide-1', elementId: 'slide-1-el-2' }
    ]
    expect(
      validatePptProposal(
        { operations: [{ op: 'add_note', slideId: 'slide-1', note: '改整页备注' }], scopeReferences },
        { requireScope: true }
      )
    ).toMatchObject({ ok: false })
    expect(
      validatePptProposal(
        { operations: [{ op: 'update_text', slideId: 'slide-1', text: 'x' }], scopeReferences },
        { requireScope: true }
      )
    ).toMatchObject({ ok: false })
    expect(
      validatePptProposal(
        { operations: [{ op: 'delete_slide', slideId: 'slide-1' }], scopeReferences },
        { requireScope: true }
      )
    ).toMatchObject({ ok: false })
    expect(
      validatePptProposal(
        { operations: [{ op: 'add_note', slideId: 'slide-1', note: 'x' }] },
        { requireScope: true }
      )
    ).toMatchObject({ ok: false })
    expect(
      validatePptProposal(
        {
          operations: [
            { op: 'update_text', slideId: 'slide-1', elementId: 'slide-1-el-2', text: 'x' }
          ],
          scopeReferences
        },
        { requireScope: true }
      )
    ).toMatchObject({ ok: true })
  })
})

describe('ppt_workbench suggest 提案携带并校验选区范围', () => {
  it('元素选区拒绝页面级 add_note，合法元素操作在提案中带上 scopeReferences', async () => {
    const deck = await parsePptxDeck(new Uint8Array(readFileSync(FIXTURE)), false)
    const slide = deck.slides[0]
    const textEl = slide.elements.find((el) => el.kind === 'text')
    expect(textEl).toBeTruthy()
    const refs = [{ kind: 'element' as const, slideId: slide.slideId, elementId: textEl!.elementId }]
    const proposals: PptProposal[] = []
    const tool = createPptWorkbenchTool({
      rootDir: process.cwd(),
      pptSelection: {
        documentPath: FIXTURE,
        currentSlideId: slide.slideId,
        references: refs
      },
      recordToolData: () => {},
      onEmitProposal: (p) => proposals.push(p)
    })!
    const ctx = {} as never
    const config = {} as never

    await expect(
      tool.func(
        { action: 'suggest', operations: [{ op: 'add_note', slideId: slide.slideId, note: '改整页备注' }] },
        ctx,
        config
      )
    ).rejects.toThrow(/out_of_scope/)

    await expect(
      tool.func(
        {
          action: 'suggest',
          operations: [{ op: 'update_text', slideId: slide.slideId, text: '缺 elementId' }]
        },
        ctx,
        config
      )
    ).rejects.toThrow(/缺少 elementId/)

    await tool.func(
      {
        action: 'suggest',
        operations: [
          {
            op: 'update_text',
            slideId: slide.slideId,
            elementId: textEl!.elementId,
            text: '选中元素改字'
          }
        ]
      },
      ctx,
      config
    )
    expect(proposals).toHaveLength(1)
    expect(proposals[0].scopeReferences).toEqual(refs)
  })

  it('页面选区允许 add_note', async () => {
    const deck = await parsePptxDeck(new Uint8Array(readFileSync(FIXTURE)), false)
    const slide = deck.slides[0]
    const proposals: PptProposal[] = []
    const tool = createPptWorkbenchTool({
      rootDir: process.cwd(),
      pptSelection: {
        documentPath: FIXTURE,
        currentSlideId: slide.slideId,
        references: [{ kind: 'slide', slideId: slide.slideId }]
      },
      recordToolData: () => {},
      onEmitProposal: (p) => proposals.push(p)
    })!
    await tool.func(
      { action: 'suggest', operations: [{ op: 'add_note', slideId: slide.slideId, note: '页面级备注' }] },
      {} as never,
      {} as never
    )
    expect(proposals).toHaveLength(1)
    expect(proposals[0].scopeReferences).toEqual([{ kind: 'slide', slideId: slide.slideId }])
  })
})
