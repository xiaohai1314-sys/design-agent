import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { afterAll, describe, expect, it } from 'vitest'
import {
  importPriceLibraryFile,
  readPriceLibraryItems,
  savePriceLibraryItems
} from '../src/main/priceLibrary'

/**
 * 单价库导入/保存的关键口径：
 * - 口径来源要留痕（manual / inferred），否则之后无法区分「用户指定」与「系统猜的」；
 * - 不内置取费（管理费/税金），且重新导入不能冲掉用户已配的取费。
 */

const dir = mkdtempSync(join(tmpdir(), 'price-lib-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const buildXlsx = async (file: string, withBasis: boolean): Promise<void> => {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('单价表')
  ws.addRow(withBasis ? ['分类', '名称', '单位', '单价', '工程量依据'] : ['分类', '名称', '单位', '单价'])
  if (withBasis) {
    ws.addRow(['地面', '木地板', '㎡', 180, 'floor_area_dry'])
    ws.addRow(['其他', '垃圾清运', '项', 800, 'lump_sum'])
  } else {
    ws.addRow(['地面', '木地板', '㎡', 180])
    ws.addRow(['其他', '垃圾清运', '项', 800])
  }
  await wb.xlsx.writeFile(file)
}

describe('导入：口径来源留痕', () => {
  it('表里给了口径 → manual', async () => {
    const src = join(dir, 'a.xlsx')
    const target = join(dir, 'a.json')
    await buildXlsx(src, true)
    const res = await importPriceLibraryFile(src, target)
    expect(res.ok).toBe(true)
    const items = readPriceLibraryItems(target).items
    expect(items.find((i) => i.name === '木地板')?.basisSource).toBe('manual')
    expect(items.find((i) => i.name === '木地板')?.basis).toBe('floor_area_dry')
  })

  it('表里没给口径 → 按名称推断并标记 inferred', async () => {
    const src = join(dir, 'b.xlsx')
    const target = join(dir, 'b.json')
    await buildXlsx(src, false)
    await importPriceLibraryFile(src, target)
    const items = readPriceLibraryItems(target).items
    expect(items.find((i) => i.name === '木地板')?.basisSource).toBe('inferred')
    expect(items.find((i) => i.name === '木地板')?.basis).toBe('floor_area_dry')
    // 识别不出的条目仍落 lump_sum，但来源是推断
    expect(items.find((i) => i.name === '垃圾清运')?.basis).toBe('lump_sum')
  })
})

describe('导入：不内置取费', () => {
  it('导入结果不含管理费/税金', async () => {
    const src = join(dir, 'c.xlsx')
    const target = join(dir, 'c.json')
    await buildXlsx(src, true)
    await importPriceLibraryFile(src, target)
    const raw = JSON.parse(readFileSync(target, 'utf8'))
    expect(raw.fees).toEqual([])
  })

  it('重新导入不冲掉用户已配的取费', async () => {
    const src = join(dir, 'd.xlsx')
    const target = join(dir, 'd.json')
    await buildXlsx(src, true)
    await importPriceLibraryFile(src, target)
    // 用户自己补了取费
    const data = JSON.parse(readFileSync(target, 'utf8'))
    data.fees = [{ name: '管理费', rate: 0.06 }]
    writeFileSync(target, JSON.stringify(data), 'utf8')

    await buildXlsx(src, true)
    await importPriceLibraryFile(src, target)
    const after = JSON.parse(readFileSync(target, 'utf8'))
    expect(after.fees).toEqual([{ name: '管理费', rate: 0.06 }])
  })
})

describe('保存明细：手动口径不被覆盖', () => {
  it('manual 原样保留，inferred 会按名称重推', () => {
    const target = join(dir, 'e.json')
    const save = savePriceLibraryItems(target, [
      { name: '木地板', price: 180, unit: '㎡', basis: 'wall_area_dry', basisSource: 'manual' },
      { name: '墙面乳胶漆', price: 30, unit: '㎡', basis: 'lump_sum', basisSource: 'inferred' }
    ])
    expect(save.ok).toBe(true)
    const items = readPriceLibraryItems(target).items
    // 用户手动指定的口径必须原样保留（哪怕看起来"不合理"）
    expect(items[0].basis).toBe('wall_area_dry')
    expect(items[0].basisSource).toBe('manual')
    // 推断来的会被重新推断
    expect(items[1].basis).toBe('wall_area_dry')
    expect(items[1].basisSource).toBe('inferred')
  })

  it('名称为空或单价非法时拒绝保存', () => {
    const target = join(dir, 'f.json')
    expect(savePriceLibraryItems(target, [{ name: ' ', price: 1 }]).ok).toBe(false)
    expect(savePriceLibraryItems(target, [{ name: 'a', price: Number.NaN }]).ok).toBe(false)
  })

  it('manual 但口径是笔误 → 回退按名称推断，不把未知键写进库', () => {
    const target = join(dir, 'g.json')
    const save = savePriceLibraryItems(target, [
      { name: '木地板', price: 180, unit: '㎡', basis: '地面面积瞎写', basisSource: 'manual' }
    ])
    expect(save.ok).toBe(true)
    const item = readPriceLibraryItems(target).items[0]
    expect(item.basis).toBe('floor_area_dry')
    expect(item.basisSource).toBe('inferred')
  })
})

describe('导入：口径写中文名或笔误', () => {
  const buildBasisXlsx = async (file: string, basis: string): Promise<void> => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('单价表')
    ws.addRow(['分类', '名称', '单位', '单价', '工程量依据'])
    ws.addRow(['地面', '木地板', '㎡', 180, basis])
    await wb.xlsx.writeFile(file)
  }

  it('填中文口径名 → 归一成键并保留 manual', async () => {
    const src = join(dir, 'h.xlsx')
    const target = join(dir, 'h.json')
    await buildBasisXlsx(src, '干区地面面积')
    await importPriceLibraryFile(src, target)
    const item = readPriceLibraryItems(target).items[0]
    expect(item.basis).toBe('floor_area_dry')
    expect(item.basisSource).toBe('manual')
  })

  it('未知口径不再原样落库（否则报价整行被丢弃），回退按名称推断', async () => {
    const src = join(dir, 'i.xlsx')
    const target = join(dir, 'i.json')
    await buildBasisXlsx(src, '地面面积瞎写')
    await importPriceLibraryFile(src, target)
    const item = readPriceLibraryItems(target).items[0]
    expect(item.basis).toBe('floor_area_dry')
    expect(item.basisSource).toBe('inferred')
  })
})
