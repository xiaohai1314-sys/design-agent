import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { parsePptxDeck } from '../src/shared/pptParser'
import {
  findGroupXformForShape,
  groupXformHasRotation,
  patchXfrm
} from '../src/main/pptGroupXform'

/**
 * 组合的旋转与翻转。
 * 之前组变换只认「平移+缩放」，带 rot / flipH 的组合里子元素会被画在原位——
 * 旋转过的组合看起来像散架了。这里锁住正向映射（解析）与反向写入（编辑）两侧。
 */

const FIXTURE = join(process.cwd(), 'scripts', 'fixtures', 'ppt', 'sample.pptx')

/** 往样本第 1 页塞一个组合，返回新 deck 的字节 */
const deckWithGroup = async (grpXml: string): Promise<Uint8Array> => {
  const zip = await JSZip.loadAsync(readFileSync(FIXTURE))
  const slide = await zip.file('ppt/slides/slide1.xml')!.async('string')
  zip.file('ppt/slides/slide1.xml', slide.replace('</p:spTree>', `${grpXml}</p:spTree>`))
  return zip.generateAsync({ type: 'uint8array' })
}

const childSp = (id: number, offX: number, offY: number): string => `
  <p:sp><p:nvSpPr><p:cNvPr id="${id}" name="child${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
    <p:spPr><a:xfrm><a:off x="${offX}" y="${offY}"/><a:ext cx="1000000" cy="1000000"/></a:xfrm>
      <a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr>
    <p:txBody><a:bodyPr/><a:p><a:r><a:t>组内文字</a:t></a:r></a:p></p:txBody></p:sp>`

const groupXml = (xfrmAttrs: string, child = childSp(101, 0, 0)): string => `
  <p:grpSp><p:nvGrpSpPr><p:cNvPr id="100" name="组 1"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
    <p:grpSpPr><a:xfrm${xfrmAttrs}>
      <a:off x="1000000" y="1000000"/><a:ext cx="4000000" cy="4000000"/>
      <a:chOff x="0" y="0"/><a:chExt cx="4000000" cy="4000000"/>
    </a:xfrm></p:grpSpPr>${child}</p:grpSp>`

interface ChildInfo {
  xPct: number
  yPct: number
  rotationDeg?: number
  slideW: number
  slideH: number
}

/** 期望百分比要按样本自己的页面尺寸算（样本是 4:3，不是 16:9） */
const findChild = async (grpXmlStr: string): Promise<ChildInfo> => {
  const deck = await parsePptxDeck(await deckWithGroup(grpXmlStr))
  const el = deck.slides[0].elements.find((e) => e.name === 'child101')
  expect(el).toBeTruthy()
  return { ...el!, slideW: deck.slideWidthEmu, slideH: deck.slideHeightEmu }
}

describe('组合旋转（解析）', () => {
  it('90° 旋转：子元素绕组合中心转过去，并带上旋转角', async () => {
    const el = await findChild(groupXml(' rot="5400000"'))
    // 子元素中心 (0.5,0.5)M 绕组中心 (2,2)M 逆时针 90° → (4.5,1.5)M（含组原点），
    // 返回的是左上角 = 中心 - 半尺寸(0.5M)
    expect(el.xPct).toBeCloseTo((4000000 / el.slideW) * 100, 1)
    expect(el.yPct).toBeCloseTo((1000000 / el.slideH) * 100, 1)
    expect(el.rotationDeg).toBeCloseTo(90, 1)
  })

  it('未旋转的组合：位置按平移+缩放，不带旋转角', async () => {
    const el = await findChild(groupXml(''))
    // 中心 (0.5,0.5)M + 组原点 (1,1)M = (1.5,1.5)M，左上角再减 0.5M
    expect(el.xPct).toBeCloseTo((1000000 / el.slideW) * 100, 1)
    expect(el.yPct).toBeCloseTo((1000000 / el.slideH) * 100, 1)
    expect(el.rotationDeg ?? 0).toBe(0)
  })

  it('水平翻转：子元素按组中心镜像', async () => {
    const el = await findChild(groupXml(' flipH="1"', childSp(101, 3000000, 0)))
    // 子中心 (3.5,0.5)M 关于组中心 x=2M 镜像 → 0.5M，加组原点 1M → 中心 1.5M，左上角 1.0M
    expect(el.xPct).toBeCloseTo((1000000 / el.slideW) * 100, 1)
  })

  it('形状自身的 rot 也会体现（非组合内）', async () => {
    const deck = await parsePptxDeck(
      await deckWithGroup(`
      <p:sp><p:nvSpPr><p:cNvPr id="201" name="rotated"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm rot="2700000"><a:off x="0" y="0"/><a:ext cx="1000000" cy="1000000"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>斜着</a:t></a:r></a:p></p:txBody></p:sp>`)
    )
    const el = deck.slides[0].elements.find((e) => e.name === 'rotated')!
    expect(el.rotationDeg).toBeCloseTo(45, 1)
  })
})

describe('组合旋转（写回）', () => {
  const slideXml = (xfrmAttrs: string): string =>
    `<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${groupXml(xfrmAttrs)}</p:spTree></p:cSld></p:sld>`

  it('旋转的组合：识别为含旋转，且拒绝直接改子元素几何', () => {
    const xml = slideXml(' rot="5400000"')
    const xform = findGroupXformForShape(xml, '101')!
    expect(xform).toBeTruthy()
    expect(groupXformHasRotation(xform)).toBe(true)
    expect(() =>
      patchXfrm('<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1" cy="1"/></a:xfrm></p:spPr>', {
        op: 'update_geometry',
        slideId: 'slide-1',
        xPct: 10,
        yPct: 10,
        wPct: 10,
        hPct: 10
      }, 12192000, 6858000, xform)
    ).toThrow(/旋转\/翻转的组合/)
  })

  it('未旋转的组合：正常反算，坐标写回子坐标系', () => {
    const xml = slideXml('')
    const xform = findGroupXformForShape(xml, '101')!
    expect(groupXformHasRotation(xform)).toBe(false)
    const out = patchXfrm(
      '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1" cy="1"/></a:xfrm></p:spPr>',
      { op: 'update_geometry', slideId: 'slide-1', xPct: 20, yPct: 20, wPct: 10, hPct: 10 },
      12192000,
      6858000,
      xform
    )
    // 20% 处的幻灯片坐标 → 组内坐标应落在 0..4000000 区间
    const x = Number(/<a:off x="(-?\d+)"/.exec(out)?.[1])
    const y = Number(/y="(-?\d+)"/.exec(out)?.[1])
    expect(x).toBeGreaterThan(-1)
    expect(y).toBeGreaterThan(-1)
    expect(x).toBeLessThan(4000000)
    expect(y).toBeLessThan(4000000)
  })

  it('不在组合里的元素：group 为 null，按幻灯片坐标直写', () => {
    const xml = slideXml(' rot="5400000"')
    expect(findGroupXformForShape(xml, '999')).toBeNull()
  })
})
