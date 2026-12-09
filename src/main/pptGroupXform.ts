import { findAllDesc, findFirst, localTag, parseXml, type XmlNode } from '@shared/xmlMini'
import type { PptOperation } from '@shared/protocol'

/**
 * 组合形状（`<p:grpSp>`）的坐标变换（自 pptPatcher.ts 外移，守 800 行冻结线）。
 * 组内形状的 xfrm 是子坐标系坐标：update_geometry 收到的是幻灯片百分比，
 * 写入前必须反变换回子坐标系，否则拖拽组内元素会把坐标写歪
 * （解析层的正向映射见 shared/pptParser）。
 *
 * 2026-12-09 起改用 2×3 仿射矩阵，认组合的 rot / flipH / flipV：
 * 之前只认「平移+缩放」，旋转过的组合里子元素坐标会算错。
 * 但**旋转/翻转的组内元素仍然拒绝拖动**——幻灯片里轴对齐的目标框反变换回
 * 子坐标系是个旋转矩形，单靠 off/ext 表达不了，硬写会让位置与外观都不对。
 */

/** 2×3 仿射矩阵：x' = a·x + c·y + e，y' = b·x + d·y + f */
export interface ShapeGroupXform {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
}

const IDENTITY_SHAPE_GROUP: ShapeGroupXform = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }

function multiplyXform(outer: ShapeGroupXform, inner: ShapeGroupXform): ShapeGroupXform {
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
    e: outer.a * inner.e + outer.c * inner.f + outer.e,
    f: outer.b * inner.e + outer.d * inner.f + outer.f
  }
}

function readGroupXform(grpSpPr: XmlNode | undefined): ShapeGroupXform | null {
  const xfrm = findFirst(grpSpPr, 'xfrm')
  if (!xfrm) return null
  const off = findFirst(xfrm, 'off')
  const ext = findFirst(xfrm, 'ext')
  const chOff = findFirst(xfrm, 'chOff')
  const chExt = findFirst(xfrm, 'chExt')
  const offX = Number(off?.attrs.x ?? 0)
  const offY = Number(off?.attrs.y ?? 0)
  const cx = Number(ext?.attrs.cx ?? 0)
  const cy = Number(ext?.attrs.cy ?? 0)
  const chOffX = Number(chOff?.attrs.x ?? 0)
  const chOffY = Number(chOff?.attrs.y ?? 0)
  const chCx = Number(chExt?.attrs.cx ?? 0)
  const chCy = Number(chExt?.attrs.cy ?? 0)

  const sx = (chCx > 0 && cx > 0 ? cx / chCx : 1) * (xfrm.attrs.flipH === '1' ? -1 : 1)
  const sy = (chCy > 0 && cy > 0 ? cy / chCy : 1) * (xfrm.attrs.flipV === '1' ? -1 : 1)
  const rot = xfrm.attrs.rot ? (Number(xfrm.attrs.rot) / 60000) * (Math.PI / 180) : 0
  const cos = Math.cos(rot)
  const sin = Math.sin(rot)

  // 语义：子坐标系以 chOff+chExt/2 为中心，缩放/翻转后绕组中心旋转，再落到 off+ext/2
  // M = T(off + ext/2) · R(rot) · S · T(-(chOff + chExt/2))
  let m: ShapeGroupXform = { a: 1, b: 0, c: 0, d: 1, e: offX + cx / 2, f: offY + cy / 2 }
  m = multiplyXform(m, { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 })
  m = multiplyXform(m, { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 })
  m = multiplyXform(m, { a: 1, b: 0, c: 0, d: 1, e: -(chOffX + chCx / 2), f: -(chOffY + chCy / 2) })
  return m
}

function isIdentityGroupXform(t: ShapeGroupXform): boolean {
  return t.a === 1 && t.b === 0 && t.c === 0 && t.d === 1 && t.e === 0 && t.f === 0
}

/** 组变换里是否含旋转或镜像（这类组合不允许直接改子元素几何） */
export function groupXformHasRotation(t: ShapeGroupXform): boolean {
  const rotated = Math.abs(t.b) > 1e-6 || Math.abs(t.c) > 1e-6
  const flipped = t.a * t.d - t.b * t.c < 0
  return rotated || flipped
}

/** 找到 shapeId 所在组合的累计变换；形状不在组合里（或组合为恒等变换）返回 null */
export function findGroupXformForShape(xml: string, shapeId: string): ShapeGroupXform | null {
  let tree: XmlNode
  try {
    tree = parseXml(xml)
  } catch {
    return null
  }
  const spTree = findAllDesc(tree, 'spTree')[0]
  if (!spTree) return null
  const walk = (nodes: XmlNode[], t: ShapeGroupXform): ShapeGroupXform | null => {
    for (const node of nodes) {
      const tag = localTag(node.tag)
      if (tag === 'grpSp') {
        const g = readGroupXform(findFirst(node, 'grpSpPr'))
        const hit = walk(node.children, g ? multiplyXform(t, g) : t)
        if (hit) return hit
        continue
      }
      if (tag !== 'sp' && tag !== 'pic' && tag !== 'graphicFrame') continue
      const nvTag = tag === 'sp' ? 'nvSpPr' : tag === 'pic' ? 'nvPicPr' : 'nvGraphicFramePr'
      const cNvPr = findFirst(findFirst(node, nvTag), 'cNvPr')
      if (cNvPr?.attrs.id === shapeId) return t
    }
    return null
  }
  const hit = walk(spTree.children, IDENTITY_SHAPE_GROUP)
  return hit && !isIdentityGroupXform(hit) ? hit : null
}

/** 把 update_geometry 的幻灯片百分比写进形状块；组内形状按 group 反变换回子坐标系 */
export function patchXfrm(
  block: string,
  op: PptOperation,
  slideW: number,
  slideH: number,
  group?: ShapeGroupXform | null
): string {
  let x = ((op.xPct ?? 0) / 100) * slideW
  let y = ((op.yPct ?? 0) / 100) * slideH
  let cx = ((op.wPct ?? 10) / 100) * slideW
  let cy = ((op.hPct ?? 10) / 100) * slideH
  if (group) {
    if (groupXformHasRotation(group)) {
      // 轴对齐目标框反变换到旋转后的子坐标系是个旋转矩形，off/ext 表达不了。
      // 宁可明确拒绝，也不要把元素写到歪的位置。
      throw new Error(
        '该元素在已旋转/翻转的组合里，暂不支持直接拖动或改尺寸：请先在 PowerPoint 中取消组合，或整体调整组合'
      )
    }
    const det = group.a * group.d - group.b * group.c
    if (!det) throw new Error('组合变换退化（行列式为 0），无法反算坐标')
    // 无旋转时的闭式解：先平移回组原点，再按缩放折算
    const dx = x - group.e
    const dy = y - group.f
    x = (group.d * dx - group.c * dy) / det
    y = (-group.b * dx + group.a * dy) / det
    cx = cx / Math.hypot(group.a, group.b)
    cy = cy / Math.hypot(group.c, group.d)
  }
  const offExt = `<a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.max(1, Math.round(cx))}" cy="${Math.max(1, Math.round(cy))}"/>`

  const xfrmRe = /<(a|p):xfrm\b[^>]*>[\s\S]*?<\/\1:xfrm>/
  if (xfrmRe.test(block)) {
    return block.replace(xfrmRe, (xfrm) => {
      const open = /^<(a|p):xfrm\b[^>]*>/.exec(xfrm)?.[0] ?? '<a:xfrm>'
      return `${open}${offExt}</${open.includes('<p:') ? 'p' : 'a'}:xfrm>`
    })
  }
  const selfClosing = /<p:spPr\b([^>]*)\/>/
  if (selfClosing.test(block)) {
    return block.replace(selfClosing, `<p:spPr$1><a:xfrm>${offExt}</a:xfrm></p:spPr>`)
  }
  // 没有 xfrm 时插到 spPr 开头
  return block.replace(/(<p:spPr\b[^>]*>)/, `$1<a:xfrm>${offExt}</a:xfrm>`)
}
