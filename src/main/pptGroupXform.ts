import { findAllDesc, findFirst, localTag, parseXml, type XmlNode } from '@shared/xmlMini'
import type { PptOperation } from '@shared/protocol'

/**
 * 组合形状（`<p:grpSp>`）的坐标变换（自 pptPatcher.ts 外移，守 800 行冻结线）。
 * 组内形状的 xfrm 是子坐标系坐标：update_geometry 收到的是幻灯片百分比，
 * 写入前必须反变换回子坐标系，否则拖拽组内元素会把坐标写歪
 * （解析层的正向映射见 shared/pptParser）。
 */
export interface ShapeGroupXform {
  offX: number
  offY: number
  scaleX: number
  scaleY: number
  chOffX: number
  chOffY: number
}

const IDENTITY_SHAPE_GROUP: ShapeGroupXform = {
  offX: 0,
  offY: 0,
  scaleX: 1,
  scaleY: 1,
  chOffX: 0,
  chOffY: 0
}

function readGroupXform(grpSpPr: XmlNode | undefined): ShapeGroupXform | null {
  const xfrm = findFirst(grpSpPr, 'xfrm')
  if (!xfrm) return null
  const off = findFirst(xfrm, 'off')
  const ext = findFirst(xfrm, 'ext')
  const chOff = findFirst(xfrm, 'chOff')
  const chExt = findFirst(xfrm, 'chExt')
  const cx = Number(ext?.attrs.cx ?? 0)
  const cy = Number(ext?.attrs.cy ?? 0)
  const chCx = Number(chExt?.attrs.cx ?? 0)
  const chCy = Number(chExt?.attrs.cy ?? 0)
  return {
    offX: Number(off?.attrs.x ?? 0),
    offY: Number(off?.attrs.y ?? 0),
    scaleX: chCx > 0 && cx > 0 ? cx / chCx : 1,
    scaleY: chCy > 0 && cy > 0 ? cy / chCy : 1,
    chOffX: Number(chOff?.attrs.x ?? 0),
    chOffY: Number(chOff?.attrs.y ?? 0)
  }
}

function composeGroupXform(parent: ShapeGroupXform, child: ShapeGroupXform): ShapeGroupXform {
  return {
    offX: parent.offX + (child.offX - parent.chOffX) * parent.scaleX,
    offY: parent.offY + (child.offY - parent.chOffY) * parent.scaleY,
    scaleX: parent.scaleX * child.scaleX,
    scaleY: parent.scaleY * child.scaleY,
    chOffX: child.chOffX,
    chOffY: child.chOffY
  }
}

function isIdentityGroupXform(t: ShapeGroupXform): boolean {
  return (
    t.offX === 0 && t.offY === 0 && t.scaleX === 1 && t.scaleY === 1 && t.chOffX === 0 && t.chOffY === 0
  )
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
        const hit = walk(node.children, g ? composeGroupXform(t, g) : t)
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
    // 幻灯片坐标 → 组子坐标系
    x = group.chOffX + (x - group.offX) / group.scaleX
    y = group.chOffY + (y - group.offY) / group.scaleY
    cx = cx / group.scaleX
    cy = cy / group.scaleY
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
