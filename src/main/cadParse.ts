import type { CadEntity, CadLayerInfo, CadPreviewResult, CadSnapPoint } from '@shared/ipc'

/** AutoCAD ACI 标准色号到浅色/深色高对比可读颜色映射 */
const ACI_PALETTE: Record<number, string> = {
  1: '#ef4444', // Red
  2: '#eab308', // Yellow
  3: '#22c55e', // Green
  4: '#06b6d4', // Cyan
  5: '#3b82f6', // Blue
  6: '#d946ef', // Magenta
  7: '#e4e4e7', // White/Default (在深色 CAD 画布上显示为亮灰白)
  8: '#9ca3af', // Gray
  9: '#d1d5db', // Light Gray
  30: '#f97316',
  40: '#f59e0b',
  50: '#eab308',
  140: '#38bdf8',
  250: '#52525b',
  251: '#71717a',
  252: '#a1a1aa',
  253: '#d4d4d8',
  254: '#e4e4e7'
}

function aciToHex(aci: number): string {
  const idx = Math.abs(aci)
  if (ACI_PALETTE[idx]) return ACI_PALETTE[idx]
  if (idx >= 10 && idx < 250) {
    const hue = ((idx - 10) * 1.5) % 360
    return `hsl(${Math.round(hue)}, 75%, 60%)`
  }
  return '#e4e4e7'
}

export function decodeDxfBuffer(buf: Buffer): string {
  const head = buf.subarray(0, 64).toString('latin1')
  if (head.startsWith('AutoCAD Binary DXF')) {
    throw new Error('暂不支持二进制格式 DXF，请导出为 ASCII DXF 或 DWG')
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    try {
      return new TextDecoder('gbk').decode(buf)
    } catch {
      return buf.toString('latin1')
    }
  }
}

function cleanMText(raw: string): string {
  return raw
    .replace(/\\P/gi, '\n')
    .replace(/\\[A-Za-z][^;]*;/g, '')
    .replace(/[{}]/g, '')
    .replace(/%%c/gi, 'Ø')
    .replace(/%%d/gi, '°')
    .replace(/%%p/gi, '±')
    .trim()
}

interface DxfPair {
  code: number
  value: string
}

function tokenizeDxf(text: string): DxfPair[] {
  const lines = text.split(/\r?\n/)
  const pairs: DxfPair[] = []
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10)
    if (Number.isNaN(code)) continue
    pairs.push({ code, value: lines[i + 1].trim() })
  }
  return pairs
}

interface RawInsert {
  block: string
  layer: string
  x: number
  y: number
  sx: number
  sy: number
  rot: number
}

interface RawBlock {
  name: string
  baseX: number
  baseY: number
  entities: CadEntity[]
  /** 块内部的 INSERT 引用：展开时递归，防环限深 */
  inserts: RawInsert[]
}

/** 多段线 Bulge 顶点（code 42）：把该段离散成圆弧近似点列 */
function discretizeBulge(p1: [number, number], p2: [number, number], bulge: number): Array<[number, number]> {
  if (!Number.isFinite(bulge) || bulge === 0) return [p2]
  const dx = p2[0] - p1[0]
  const dy = p2[1] - p1[1]
  const chord = Math.hypot(dx, dy)
  if (chord < 1e-9) return [p2]
  // bulge = tan(θ/4)，θ 为圆弧圆心角；bulge>0 逆时针（圆弧在弦的左侧）
  const theta = 4 * Math.atan(bulge)
  const r = (chord / 2) / Math.abs(Math.sin(theta / 2))
  const mx = (p1[0] + p2[0]) / 2
  const my = (p1[1] + p2[1]) / 2
  // 弦的左法线（逆时针圆弧时圆心在弦右侧）：apothem = r·cos(θ/2)
  const apothem = r * Math.cos(theta / 2)
  const sign = bulge > 0 ? -1 : 1
  const nx = (-dy / chord) * sign
  const ny = (dx / chord) * sign
  const cx = mx + nx * apothem
  const cy = my + ny * apothem
  const a1 = Math.atan2(p1[1] - cy, p1[0] - cx)
  const sweep = theta
  const steps = 16
  const out: Array<[number, number]> = []
  for (let s = 1; s <= steps; s++) {
    const t = a1 + (sweep * s) / steps
    out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)])
  }
  // 端点应落在 p2 上：数值误差时以 p2 收尾
  out[out.length - 1] = p2
  return out
}

function parseEntityList(
  pairs: DxfPair[],
  startIdx: number,
  endToken: string
): { entities: CadEntity[]; inserts: RawInsert[]; nextIdx: number } {
  const entities: CadEntity[] = []
  const inserts: RawInsert[] = []
  let i = startIdx

  while (i < pairs.length) {
    const p = pairs[i]
    if (p.code === 0 && p.value === endToken) {
      return { entities, inserts, nextIdx: i + 1 }
    }
    if (p.code !== 0) {
      i++
      continue
    }

    const type = p.value
    i++
    let layer = '0'
    let colorCode: number | undefined
    let linetype = ''

    if (type === 'LINE') {
      let x1 = 0, y1 = 0, x2 = 0, y2 = 0
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 62) colorCode = parseInt(value, 10)
        else if (code === 6) linetype = value.toUpperCase()
        else if (code === 10) x1 = parseFloat(value)
        else if (code === 20) y1 = parseFloat(value)
        else if (code === 11) x2 = parseFloat(value)
        else if (code === 21) y2 = parseFloat(value)
      }
      if (Number.isFinite(x1) && Number.isFinite(y1) && Number.isFinite(x2) && Number.isFinite(y2)) {
        entities.push({
          kind: 'polyline',
          layer,
          color: colorCode ? aciToHex(colorCode) : undefined,
          closed: false,
          dashed: linetype.includes('DASH') || linetype.includes('HIDDEN') || linetype.includes('CENTER'),
          pts: [[x1, y1], [x2, y2]]
        })
      }
    } else if (type === 'LWPOLYLINE') {
      const pts: Array<[number, number]> = []
      const bulges = new Map<number, number>()
      let curX: number | null = null
      let flags = 0
      let vtxIdx = -1
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 62) colorCode = parseInt(value, 10)
        else if (code === 6) linetype = value.toUpperCase()
        else if (code === 70) flags = parseInt(value, 10)
        else if (code === 10) curX = parseFloat(value)
        else if (code === 20 && curX !== null) {
          const y = parseFloat(value)
          if (Number.isFinite(curX) && Number.isFinite(y)) {
            pts.push([curX, y])
            vtxIdx++
          }
          curX = null
        } else if (code === 42 && vtxIdx >= 0) {
          const b = parseFloat(value)
          if (Number.isFinite(b) && b !== 0) bulges.set(vtxIdx, b)
        }
      }
      if (pts.length >= 2) {
        const flat: Array<[number, number]> = [pts[0]]
        for (let k = 0; k < pts.length; k++) {
          const bulge = bulges.get(k) ?? 0
          const next = k + 1 < pts.length ? pts[k + 1] : (flags & 1) === 1 ? pts[0] : null
          if (next) flat.push(...discretizeBulge(pts[k], next, bulge))
        }
        entities.push({
          kind: 'polyline',
          layer,
          color: colorCode ? aciToHex(colorCode) : undefined,
          closed: (flags & 1) === 1,
          dashed: linetype.includes('DASH') || linetype.includes('HIDDEN'),
          pts: flat
        })
      }
    } else if (type === 'POLYLINE') {
      const pts: Array<[number, number]> = []
      const bulges = new Map<number, number>()
      let flags = 0
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 62) colorCode = parseInt(value, 10)
        else if (code === 70) flags = parseInt(value, 10)
      }
      let vtxIdx = -1
      while (i < pairs.length) {
        if (pairs[i].code === 0 && pairs[i].value === 'SEQEND') {
          i++
          break
        }
        if (pairs[i].code === 0 && pairs[i].value === 'VERTEX') {
          i++
          let vx = 0, vy = 0, vb = 0
          while (i < pairs.length && pairs[i].code !== 0) {
            const { code, value } = pairs[i++]
            if (code === 10) vx = parseFloat(value)
            else if (code === 20) vy = parseFloat(value)
            else if (code === 42) vb = parseFloat(value)
          }
          if (Number.isFinite(vx) && Number.isFinite(vy)) {
            pts.push([vx, vy])
            vtxIdx++
            if (Number.isFinite(vb) && vb !== 0) bulges.set(vtxIdx, vb)
          }
        } else {
          break
        }
      }
      if (pts.length >= 2) {
        const flat: Array<[number, number]> = [pts[0]]
        for (let k = 0; k < pts.length; k++) {
          const bulge = bulges.get(k) ?? 0
          const next = k + 1 < pts.length ? pts[k + 1] : (flags & 1) === 1 ? pts[0] : null
          if (next) flat.push(...discretizeBulge(pts[k], next, bulge))
        }
        entities.push({
          kind: 'polyline',
          layer,
          color: colorCode ? aciToHex(colorCode) : undefined,
          closed: (flags & 1) === 1,
          dashed: linetype.includes('DASH') || linetype.includes('HIDDEN'),
          pts: flat
        })
      }
    } else if (type === 'CIRCLE') {
      let cx = 0, cy = 0, r = 0
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 62) colorCode = parseInt(value, 10)
        else if (code === 10) cx = parseFloat(value)
        else if (code === 20) cy = parseFloat(value)
        else if (code === 40) r = parseFloat(value)
      }
      if (r > 0 && Number.isFinite(cx) && Number.isFinite(cy)) {
        entities.push({
          kind: 'circle',
          layer,
          color: colorCode ? aciToHex(colorCode) : undefined,
          cx,
          cy,
          r
        })
      }
    } else if (type === 'ARC') {
      let cx = 0, cy = 0, r = 0, sa = 0, ea = 360
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 62) colorCode = parseInt(value, 10)
        else if (code === 10) cx = parseFloat(value)
        else if (code === 20) cy = parseFloat(value)
        else if (code === 40) r = parseFloat(value)
        else if (code === 50) sa = (parseFloat(value) * Math.PI) / 180
        else if (code === 51) ea = (parseFloat(value) * Math.PI) / 180
      }
      if (r > 0 && Number.isFinite(cx) && Number.isFinite(cy)) {
        entities.push({
          kind: 'arc',
          layer,
          color: colorCode ? aciToHex(colorCode) : undefined,
          cx,
          cy,
          r,
          startAngle: sa,
          endAngle: ea
        })
      }
    } else if (type === 'ELLIPSE') {
      let cx = 0, cy = 0, mx = 0, my = 0, ratio = 0, sa = 0, ea = Math.PI * 2
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 62) colorCode = parseInt(value, 10)
        else if (code === 10) cx = parseFloat(value)
        else if (code === 20) cy = parseFloat(value)
        else if (code === 11) mx = parseFloat(value)
        else if (code === 21) my = parseFloat(value)
        else if (code === 40) ratio = parseFloat(value)
        else if (code === 41) sa = parseFloat(value)
        else if (code === 42) ea = parseFloat(value)
      }
      const majorR = Math.hypot(mx, my)
      const minorR = majorR * ratio
      if (majorR > 0 && minorR > 0 && Number.isFinite(cx) && Number.isFinite(cy)) {
        const theta = Math.atan2(my, mx)
        const steps = 64
        const pts: Array<[number, number]> = []
        for (let s = 0; s <= steps; s++) {
          const t = sa + ((ea - sa) * s) / steps
          const lx = majorR * Math.cos(t)
          const ly = minorR * Math.sin(t)
          pts.push([cx + lx * Math.cos(theta) - ly * Math.sin(theta), cy + lx * Math.sin(theta) + ly * Math.cos(theta)])
        }
        entities.push({ kind: 'polyline', layer, color: colorCode ? aciToHex(colorCode) : undefined, closed: true, pts })
      }
    } else if (type === 'SPLINE') {
      // 控制点直接连成多段线近似（建筑审图足够；真 Nurbs 求值代价高）
      const ctrl: Array<[number, number]> = []
      let cx: number | null = null
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 62) colorCode = parseInt(value, 10)
        else if (code === 10) cx = parseFloat(value)
        else if (code === 20 && cx !== null) {
          const y = parseFloat(value)
          if (Number.isFinite(cx) && Number.isFinite(y)) ctrl.push([cx, y])
          cx = null
        }
      }
      if (ctrl.length >= 2) {
        entities.push({ kind: 'polyline', layer, color: colorCode ? aciToHex(colorCode) : undefined, closed: false, pts: ctrl })
      }
    } else if (type === 'LEADER') {
      const pts: Array<[number, number]> = []
      let lx: number | null = null
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 62) colorCode = parseInt(value, 10)
        else if (code === 10) lx = parseFloat(value)
        else if (code === 20 && lx !== null) {
          const y = parseFloat(value)
          if (Number.isFinite(lx) && Number.isFinite(y)) pts.push([lx, y])
          lx = null
        }
      }
      if (pts.length >= 2) {
        entities.push({ kind: 'polyline', layer, color: colorCode ? aciToHex(colorCode) : undefined, closed: false, pts })
      }
    } else if (type === 'HATCH') {
      // 只取边界路径点列作多段线（填充本身不渲染）
      const paths: Array<Array<[number, number]>> = []
      let cur: Array<[number, number]> | null = null
      let hx: number | null = null
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 62) colorCode = parseInt(value, 10)
        else if (code === 10) hx = parseFloat(value)
        else if (code === 20 && hx !== null) {
          const y = parseFloat(value)
          if (Number.isFinite(hx) && Number.isFinite(y) && cur) cur.push([hx, y])
          hx = null
        } else if (code === 92) {
          // 新边界路径开始
          if (cur && cur.length >= 2) paths.push(cur)
          cur = []
        }
      }
      if (cur && cur.length >= 2) paths.push(cur)
      for (const pts of paths) {
        entities.push({ kind: 'polyline', layer, color: colorCode ? aciToHex(colorCode) : undefined, closed: true, pts })
      }
    } else if (type === 'DIMENSION') {
      // 标注有自己的匿名块（code 2 指向 *Dnnn）：拆成块引用，展开时取其内嵌图元
      let block = ''
      let x = 0, y = 0
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 2) block = value
        else if (code === 10) x = parseFloat(value)
        else if (code === 20) y = parseFloat(value)
      }
      if (block) inserts.push({ block, layer, x, y, sx: 1, sy: 1, rot: 0 })
    } else if (type === 'TEXT' || type === 'MTEXT' || type === 'ATTRIB') {
      let x = 0, y = 0, h = 250, rot = 0
      const textChunks: string[] = []
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 62) colorCode = parseInt(value, 10)
        else if (code === 10) x = parseFloat(value)
        else if (code === 20) y = parseFloat(value)
        else if (code === 40) h = parseFloat(value)
        else if (code === 50) rot = parseFloat(value)
        else if (code === 1 || code === 3) textChunks.push(value)
      }
      const cleaned = cleanMText(textChunks.join(''))
      if (cleaned && Number.isFinite(x) && Number.isFinite(y)) {
        entities.push({
          kind: 'text',
          layer,
          color: colorCode ? aciToHex(colorCode) : undefined,
          x,
          y,
          height: h > 0 ? h : 200,
          rotation: rot,
          text: cleaned
        })
      }
    } else if (type === 'INSERT') {
      let block = '', x = 0, y = 0, sx = 1, sy = 1, rot = 0
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 2) block = value
        else if (code === 10) x = parseFloat(value)
        else if (code === 20) y = parseFloat(value)
        else if (code === 41) sx = parseFloat(value)
        else if (code === 42) sy = parseFloat(value)
        else if (code === 50) rot = (parseFloat(value) * Math.PI) / 180
      }
      if (block) {
        inserts.push({ block, layer, x, y, sx: sx || 1, sy: sy || 1, rot: rot || 0 })
      }
    } else {
      while (i < pairs.length && pairs[i].code !== 0) i++
    }
  }

  return { entities, inserts, nextIdx: i }
}

function transformPoint(
  px: number,
  py: number,
  bx: number,
  by: number,
  ins: { x: number; y: number; sx: number; sy: number; rot: number }
): [number, number] {
  const lx = (px - bx) * ins.sx
  const ly = (py - by) * ins.sy
  const cos = Math.cos(ins.rot)
  const sin = Math.sin(ins.rot)
  return [ins.x + lx * cos - ly * sin, ins.y + lx * sin + ly * cos]
}

/** 纯解析：DXF 文本 → 可预览图元/图层/包围盒（无文件 IO，可在 worker 中执行） */
export function parseDxfPreview(text: string): CadPreviewResult {
  try {
    const pairs = tokenizeDxf(text)

    const layerColors = new Map<string, string>()
    const layerVisible = new Map<string, boolean>()
    const blocks = new Map<string, RawBlock>()
    let topEntities: CadEntity[] = []
    let topInserts: Array<{ block: string; layer: string; x: number; y: number; sx: number; sy: number; rot: number }> = []
    let insUnits = 4 // 默认毫米

    let i = 0
    while (i < pairs.length) {
      if (pairs[i].code === 0 && pairs[i].value === 'SECTION' && i + 1 < pairs.length && pairs[i + 1].code === 2) {
        const secName = pairs[i + 1].value
        i += 2
        if (secName === 'HEADER') {
          while (i < pairs.length && !(pairs[i].code === 0 && pairs[i].value === 'ENDSEC')) {
            if (pairs[i].code === 9 && pairs[i].value === '$INSUNITS' && i + 1 < pairs.length) {
              insUnits = parseInt(pairs[i + 1].value, 10) || 4
            }
            i++
          }
        } else if (secName === 'TABLES') {
          while (i < pairs.length && !(pairs[i].code === 0 && pairs[i].value === 'ENDSEC')) {
            if (pairs[i].code === 0 && pairs[i].value === 'LAYER') {
              i++
              let lname = '0'
              let lcolor = 7
              let lflags = 0
              while (i < pairs.length && pairs[i].code !== 0) {
                const { code, value } = pairs[i++]
                if (code === 2) lname = value
                else if (code === 62) lcolor = parseInt(value, 10)
                else if (code === 70) lflags = parseInt(value, 10)
              }
              layerColors.set(lname, aciToHex(lcolor))
              layerVisible.set(lname, lcolor >= 0 && (lflags & 1) === 0)
              continue
            }
            i++
          }
        } else if (secName === 'BLOCKS') {
          while (i < pairs.length && !(pairs[i].code === 0 && pairs[i].value === 'ENDSEC')) {
            if (pairs[i].code === 0 && pairs[i].value === 'BLOCK') {
              i++
              let bname = ''
              let bx = 0, by = 0
              while (i < pairs.length && pairs[i].code !== 0) {
                const { code, value } = pairs[i++]
                if (code === 2) bname = value
                else if (code === 10) bx = parseFloat(value)
                else if (code === 20) by = parseFloat(value)
              }
              const parsed = parseEntityList(pairs, i, 'ENDBLK')
              i = parsed.nextIdx
              if (bname && !bname.startsWith('*Model_Space') && !bname.startsWith('*Paper_Space')) {
                blocks.set(bname, { name: bname, baseX: bx, baseY: by, entities: parsed.entities, inserts: parsed.inserts })
              }
              continue
            }
            i++
          }
        } else if (secName === 'ENTITIES') {
          const parsed = parseEntityList(pairs, i, 'ENDSEC')
          topEntities = parsed.entities
          topInserts = parsed.inserts
          i = parsed.nextIdx
          continue
        }
      }
      i++
    }

    // 递归展开块引用（含块内 INSERT 嵌套与 DIMENSION 匿名块），防环限深 8；
    // 带负 scale 的镜像块会把 ARC 变成镜像弧，此时圆弧按离散点列展开保方向
    const expanded: CadEntity[] = []
    let truncated = false
    const MAX_ENTITIES = 65000
    const MAX_DEPTH = 8

    const pushEntity = (ent: CadEntity, layer: string): void => {
      if (expanded.length >= MAX_ENTITIES) {
        truncated = true
        return
      }
      expanded.push({ ...ent, layer: ent.layer === '0' ? layer : ent.layer })
    }

    const mirrorAwareArc = (
      ent: Extract<CadEntity, { kind: 'arc' }>,
      ins: { sx: number; sy: number; rot: number },
      tx: (x: number, y: number) => [number, number]
    ): CadEntity => {
      const [cx, cy] = tx(ent.cx, ent.cy)
      const mirrored = ins.sx < 0 !== ins.sy < 0
      if (!mirrored) {
        return {
          ...ent,
          cx,
          cy,
          r: ent.r * Math.max(Math.abs(ins.sx), Math.abs(ins.sy)),
          startAngle: ent.startAngle + ins.rot,
          endAngle: ent.endAngle + ins.rot
        }
      }
      // 镜像弧离散成点列：变换每个采样点，保证弧段方向不再反画
      const steps = 24
      let sweep = ent.endAngle - ent.startAngle
      while (sweep <= 0) sweep += Math.PI * 2
      const pts: Array<[number, number]> = []
      for (let s = 0; s <= steps; s++) {
        const t = ent.startAngle + (sweep * s) / steps
        pts.push(tx(ent.cx + ent.r * Math.cos(t), ent.cy + ent.r * Math.sin(t)))
      }
      return { kind: 'polyline', layer: ent.layer, color: ent.color, closed: false, pts }
    }

    const txFor = (ins: { x: number; y: number; sx: number; sy: number; rot: number }) =>
      (px: number, py: number): [number, number] => transformPoint(px, py, 0, 0, ins)

    const expandInsert = (ins: RawInsert, depth: number): void => {
      if (depth > MAX_DEPTH || truncated) return
      const blk = blocks.get(ins.block)
      if (!blk) return
      const toWorld = (px: number, py: number): [number, number] =>
        transformPoint(px, py, blk.baseX, blk.baseY, ins)
      for (const ent of blk.entities) {
        if (truncated) return
        const effLayer = ent.layer === '0' ? ins.layer : ent.layer
        if (ent.kind === 'polyline') {
          pushEntity({ ...ent, pts: ent.pts.map(([px, py]) => toWorld(px, py)) }, effLayer)
        } else if (ent.kind === 'circle') {
          const [cx, cy] = toWorld(ent.cx, ent.cy)
          pushEntity(
            { ...ent, cx, cy, r: ent.r * Math.max(Math.abs(ins.sx), Math.abs(ins.sy)) },
            effLayer
          )
        } else if (ent.kind === 'arc') {
          pushEntity(mirrorAwareArc(ent, ins, toWorld), effLayer)
        } else if (ent.kind === 'text') {
          const [tx2, ty2] = toWorld(ent.x, ent.y)
          pushEntity({ ...ent, x: tx2, y: ty2, height: ent.height * Math.abs(ins.sy) }, effLayer)
        }
      }
      for (const nested of blk.inserts) {
        if (truncated) return
        // 嵌套 INSERT：先在块局部坐标里变换嵌套插入点，再叠加外层变换
        const [nx, ny] = toWorld(nested.x, nested.y)
        expandInsert(
          {
            ...nested,
            layer: nested.layer === '0' ? ins.layer : nested.layer,
            x: nx,
            y: ny,
            sx: nested.sx * ins.sx,
            sy: nested.sy * ins.sy,
            rot: nested.rot + ins.rot
          },
          depth + 1
        )
      }
    }

    for (const ent of topEntities) {
      if (truncated) break
      pushEntity(ent, ent.layer)
    }
    for (const ins of topInserts) {
      if (truncated) break
      expandInsert(ins, 0)
    }

    if (expanded.length === 0) {
      return { ok: false, error: '图纸中未解析到可显示的模型空间图元（可能仅含天正私有实体或空白图）' }
    }

    // 统计图层、包围盒与捕捉特征点
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    const extendBox = (x: number, y: number): void => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }

    const layerCounts = new Map<string, number>()
    const snapPoints: CadSnapPoint[] = []
    const maxSnaps = 15000

    for (const ent of expanded) {
      layerCounts.set(ent.layer, (layerCounts.get(ent.layer) ?? 0) + 1)
      if (!layerColors.has(ent.layer)) {
        layerColors.set(ent.layer, '#e4e4e7')
        layerVisible.set(ent.layer, true)
      }

      if (ent.kind === 'polyline') {
        for (let k = 0; k < ent.pts.length; k++) {
          const [x, y] = ent.pts[k]
          extendBox(x, y)
          if (snapPoints.length < maxSnaps) {
            snapPoints.push({ x, y, kind: 'endpoint', layer: ent.layer })
            if (k + 1 < ent.pts.length) {
              const [nx, ny] = ent.pts[k + 1]
              snapPoints.push({ x: (x + nx) / 2, y: (y + ny) / 2, kind: 'midpoint', layer: ent.layer })
            }
          }
        }
      } else if (ent.kind === 'circle' || ent.kind === 'arc') {
        extendBox(ent.cx - ent.r, ent.cy - ent.r)
        extendBox(ent.cx + ent.r, ent.cy + ent.r)
        if (snapPoints.length < maxSnaps) {
          snapPoints.push({ x: ent.cx, y: ent.cy, kind: 'center', layer: ent.layer })
        }
      } else if (ent.kind === 'text') {
        extendBox(ent.x, ent.y)
      }
    }

    const layers: CadLayerInfo[] = [...layerCounts.entries()]
      .map(([name, entityCount]) => ({
        name,
        color: layerColors.get(name) ?? '#e4e4e7',
        visible: layerVisible.get(name) ?? true,
        entityCount
      }))
      .sort((a, b) => b.entityCount - a.entityCount)

    const unitMap: Record<number, string> = { 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' }

    return {
      ok: true,
      layers,
      entities: expanded,
      snapPoints,
      bbox: { minX, minY, maxX, maxY },
      unitLabel: unitMap[insUnits] ?? 'mm',
      entityTotal: expanded.length,
      ...(truncated ? { truncated: true } : {})
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
