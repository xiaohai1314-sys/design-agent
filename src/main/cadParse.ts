import type { CadEntity, CadLayerInfo, CadPreviewResult, CadSnapPoint } from '@shared/ipc'

/** AutoCAD ACI 标准色号到浅色/深色高对比可读颜色映射 */
const ACI_PALETTE: Record<number, string> = {
  1: '#ef4444', 2: '#eab308', 3: '#22c55e', 4: '#06b6d4',
  5: '#3b82f6', 6: '#d946ef', 7: '#e4e4e7', 8: '#9ca3af',
  9: '#d1d5db', 30: '#f97316', 40: '#f59e0b', 50: '#eab308',
  140: '#38bdf8', 250: '#52525b', 251: '#71717a', 252: '#a1a1aa',
  253: '#d4d4d8', 254: '#e4e4e7'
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
  if (head.startsWith('AutoCAD Binary DXF')) { throw new Error('暂不支持二进制格式 DXF，请导出为 ASCII DXF 或 DWG')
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

/** parseFloat + Number.isFinite 守卫：非法数值返回 NaN，由下游守卫过滤 */
function num(value: string): number {
  const n = parseFloat(value)
  return Number.isFinite(n) ? n : NaN
}

/** 多段线 Bulge 顶点（code 42）：把该段离散成圆弧近似点列 */
function discretizeBulge(p1: [number, number], p2: [number, number], bulge: number): Array<[number, number]> {
  if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-6) return [p2]
  const dx = p2[0] - p1[0]
  const dy = p2[1] - p1[1]
  const chord = Math.hypot(dx, dy)
  if (chord < 1e-9) return [p2]
  const theta = 4 * Math.atan(bulge)
  const sinHalf = Math.sin(theta / 2)
  if (Math.abs(sinHalf) < 1e-9) return [p2]
  const r = (chord / 2) / Math.abs(sinHalf)
  const mx = (p1[0] + p2[0]) / 2
  const my = (p1[1] + p2[1]) / 2
  const apothem = r * Math.cos(theta / 2)
  const sign = bulge > 0 ? 1 : -1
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
    if (p.code === 0 && p.value === endToken) { return { entities, inserts, nextIdx: i + 1 }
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
        else if (code === 10) x1 = num(value)
        else if (code === 20) y1 = num(value)
        else if (code === 11) x2 = num(value)
        else if (code === 21) y2 = num(value)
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
        else if (code === 10) curX = num(value)
        else if (code === 20 && curX !== null) {
          const y = num(value)
          if (Number.isFinite(curX) && Number.isFinite(y)) {
            pts.push([curX, y])
            vtxIdx++
          }
          curX = null
        } else if (code === 42 && vtxIdx >= 0) {
          const b = num(value)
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
            if (code === 10) vx = num(value)
            else if (code === 20) vy = num(value)
            else if (code === 42) vb = num(value)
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
        else if (code === 10) cx = num(value)
        else if (code === 20) cy = num(value)
        else if (code === 40) r = num(value)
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
      let cx = 0, cy = 0, r = 0, sa = 0, ea = Math.PI * 2
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 62) colorCode = parseInt(value, 10)
        else if (code === 10) cx = num(value)
        else if (code === 20) cy = num(value)
        else if (code === 40) r = num(value)
        else if (code === 50) sa = (num(value) * Math.PI) / 180
        else if (code === 51) ea = (num(value) * Math.PI) / 180
      }
      if (!(Number.isFinite(sa) && Number.isFinite(ea))) { sa = 0; ea = Math.PI * 2 }
      else if (ea <= sa) ea += Math.PI * 2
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
        else if (code === 10) cx = num(value)
        else if (code === 20) cy = num(value)
        else if (code === 11) mx = num(value)
        else if (code === 21) my = num(value)
        else if (code === 40) ratio = num(value)
        else if (code === 41) sa = num(value)
        else if (code === 42) ea = num(value)
      }
      const majorR = Math.hypot(mx, my), minorR = majorR * ratio
      if (majorR > 0 && minorR > 0 && Number.isFinite(cx) && Number.isFinite(cy)) {
        let isFull = false
        if (!Number.isFinite(sa) || !Number.isFinite(ea)) {
          sa = 0
          ea = Math.PI * 2
          isFull = true
        } else if (Math.abs(ea - sa - Math.PI * 2) < 1e-5) { isFull = true
        }
        if (ea <= sa) ea += Math.PI * 2
        const theta = Math.atan2(my, mx), steps = 64
        const pts: Array<[number, number]> = []
        for (let s = 0; s <= steps; s++) {
          const t = sa + ((ea - sa) * s) / steps, lx = majorR * Math.cos(t)
          const ly = minorR * Math.sin(t)
          pts.push([cx + lx * Math.cos(theta) - ly * Math.sin(theta), cy + lx * Math.sin(theta) + ly * Math.cos(theta)])
        }
        entities.push({
          kind: 'polyline',
          layer,
          color: colorCode ? aciToHex(colorCode) : undefined,
          closed: isFull,
          pts
        })
      }
    } else if (type === 'SPLINE') {
      const ctrl: Array<[number, number]> = []
      let cx: number | null = null
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 62) colorCode = parseInt(value, 10)
        else if (code === 10) cx = num(value)
        else if (code === 20 && cx !== null) {
          const y = num(value)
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
        else if (code === 10) lx = num(value)
        else if (code === 20 && lx !== null) {
          const y = num(value)
          if (Number.isFinite(lx) && Number.isFinite(y)) pts.push([lx, y])
          lx = null
        }
      }
      if (pts.length >= 2) {
        entities.push({ kind: 'polyline', layer, color: colorCode ? aciToHex(colorCode) : undefined, closed: false, pts })
      }
    } else if (type === 'HATCH') {
      const paths: Array<Array<[number, number]>> = []
      let cur: Array<[number, number]> | null = null
      let bulges: Map<number, number> | null = null
      let vtxIdx = -1
      let inPath = false
      let decided = false
      let isEdgePath = false
      let hasBulge = false
      let pathClosed = false
      let edgeType = -1
      let edgeData: Partial<Record<number, number>> | null = null
      let pathUnsupported = false
      let pathType = 0
      let hx: number | null = null
      const finalizeEdge = (): void => {
        const d = edgeData
        edgeData = null
        if (!d || pathUnsupported || !cur) return
        const rad = (deg: number | undefined): number | undefined =>
          deg === undefined ? undefined : (deg * Math.PI) / 180
        if (edgeType === 0) {
          const x1 = d[10], y1 = d[20], x2 = d[11], y2 = d[21]
          if (
            Number.isFinite(x1) && Number.isFinite(y1) &&
            Number.isFinite(x2) && Number.isFinite(y2)
          ) {
            cur.push([x1 as number, y1 as number])
            cur.push([x2 as number, y2 as number])
          }
        } else if (edgeType === 1) {
          const acx = d[10], acy = d[20], r = d[40], sa = rad(d[50]) ?? 0
          let ea = rad(d[51]) ?? 0
          if (
            acx !== undefined && acy !== undefined &&
            r !== undefined && r > 0 &&
            Number.isFinite(acx) && Number.isFinite(acy) &&
            Number.isFinite(sa) && Number.isFinite(ea)
          ) {
            if (ea <= sa) ea += Math.PI * 2
            const steps = 24
            for (let s = 0; s <= steps; s++) {
              const a = sa + ((ea - sa) * s) / steps
              cur.push([acx + r * Math.cos(a), acy + r * Math.sin(a)])
            }
          }
        }
      }
      const finalizePath = (): void => {
        finalizeEdge()
        if (cur && cur.length >= 2 && !pathUnsupported && (pathType & 2) === 0) {
          if (bulges && bulges.size > 0) {
            const flat: Array<[number, number]> = [cur[0]]
            for (let k = 0; k < cur.length; k++) {
              const b = bulges.get(k) ?? 0
              const next = k + 1 < cur.length ? cur[k + 1] : pathClosed ? cur[0] : null
              if (next) flat.push(...discretizeBulge(cur[k], next, b))
            }
            paths.push(flat)
          } else {
            paths.push(cur)
          }
        }
        cur = null
        bulges = null
        vtxIdx = -1
        inPath = false
        decided = false
        isEdgePath = false
        hasBulge = false
        pathClosed = false
        edgeType = -1
        edgeData = null
        pathUnsupported = false
        pathType = 0
        hx = null
      }
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 62) colorCode = parseInt(value, 10)
        else if (code === 92) {
          finalizePath()
          pathType = parseInt(value, 10) || 0
          inPath = true
          cur = []
        } else if (code === 75 || code === 76 || code === 98 || code === 47) {
          finalizePath()
          hx = null
          break
        } else if (!inPath || !cur) {
        } else if (code === 72 && !decided) {
          if (pairs[i] && pairs[i].code === 73) {
            decided = true
            isEdgePath = false
            hasBulge = parseInt(value, 10) === 1
          } else {
            decided = true
            isEdgePath = true
            edgeType = parseInt(value, 10)
            edgeData = {}
            if (edgeType !== 0 && edgeType !== 1) pathUnsupported = true
          }
        } else if (code === 72 && isEdgePath) {
          finalizeEdge()
          edgeType = parseInt(value, 10)
          edgeData = {}
          if (edgeType !== 0 && edgeType !== 1) pathUnsupported = true
        } else if (code === 73 && !isEdgePath) {
          pathClosed = parseInt(value, 10) === 1
        } else if (isEdgePath) {
          const n = num(value)
          if (Number.isFinite(n)) (edgeData ??= {})[code] = n
        } else {
          if (code === 10) hx = num(value)
          else if (code === 20 && hx !== null) {
            const y = num(value)
            if (Number.isFinite(hx) && Number.isFinite(y)) {
              cur.push([hx, y])
              vtxIdx++
            }
            hx = null
          } else if (code === 42 && hasBulge && vtxIdx >= 0) {
            const b = num(value)
            if (Number.isFinite(b) && b !== 0) (bulges ??= new Map()).set(vtxIdx, b)
          }
        }
      }
      finalizePath()
      for (const pts of paths) {
        entities.push({ kind: 'polyline', layer, color: colorCode ? aciToHex(colorCode) : undefined, closed: true, pts })
      }
    } else if (type === 'DIMENSION') {
      let block = ''
      let x = 0, y = 0
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 2) block = value
        else if (code === 12) x = num(value)
        else if (code === 22) y = num(value)
      }
      if (block) {
        const ox = Number.isFinite(x) ? x : 0, oy = Number.isFinite(y) ? y : 0
        inserts.push({ block, layer, x: ox, y: oy, sx: 1, sy: 1, rot: 0 })
      }
    } else if (type === 'TEXT' || type === 'MTEXT' || type === 'ATTRIB') {
      let x = 0, y = 0, h = 250, rot = 0
      const textChunks: string[] = []
      while (i < pairs.length && pairs[i].code !== 0) {
        const { code, value } = pairs[i++]
        if (code === 8) layer = value
        else if (code === 62) colorCode = parseInt(value, 10)
        else if (code === 10) x = num(value)
        else if (code === 20) y = num(value)
        else if (code === 40) h = num(value)
        else if (code === 50) rot = num(value)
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
        else if (code === 10) x = num(value)
        else if (code === 20) y = num(value)
        else if (code === 41) sx = num(value)
        else if (code === 42) sy = num(value)
        else if (code === 50) rot = (num(value) * Math.PI) / 180
      }
      if (block) {
        inserts.push({
          block,
          layer,
          x: Number.isFinite(x) ? x : 0,
          y: Number.isFinite(y) ? y : 0,
          sx: Number.isFinite(sx) && sx !== 0 ? sx : 1,
          sy: Number.isFinite(sy) && sy !== 0 ? sy : 1,
          rot: Number.isFinite(rot) ? rot : 0
        })
      }
    } else {
      while (i < pairs.length && pairs[i].code !== 0) i++
    }
  }
  return { entities, inserts, nextIdx: i }
}

/** 2×3 仿射矩阵：x' = a·x + c·y + e，y' = b·x + d·y + f */
interface Affine {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
}

const applyAffine = (m: Affine, x: number, y: number): [number, number] => [
  m.a * x + m.c * y + m.e,
  m.b * x + m.d * y + m.f
]

/** 矩阵复合：outer ∘ inner（inner 先作用，outer 后作用） */
const mulAffine = (outer: Affine, inner: Affine): Affine => ({
  a: outer.a * inner.a + outer.c * inner.b,
  b: outer.b * inner.a + outer.d * inner.b,
  c: outer.a * inner.c + outer.c * inner.d,
  d: outer.b * inner.c + outer.d * inner.d,
  e: outer.a * inner.e + outer.c * inner.f + outer.e,
  f: outer.b * inner.e + outer.d * inner.f + outer.f
})

/** INSERT 变换矩阵：局部点 p → R(rot)·S(sx,sy)·(p - 块基点) + 插入点 */
function insertAffine(
  ins: { x: number; y: number; sx: number; sy: number; rot: number },
  baseX: number,
  baseY: number
): Affine {
  const cos = Math.cos(ins.rot)
  const sin = Math.sin(ins.rot)
  const a = cos * ins.sx
  const b = sin * ins.sx
  const c = -sin * ins.sy
  const d = cos * ins.sy
  return { a, b, c, d, e: ins.x - (a * baseX + c * baseY), f: ins.y - (b * baseX + d * baseY) }
}

/** 纯解析：DXF 文本 → 可预览图元/图层/包围盒（无文件 IO，可在 worker 中执行） */
export function parseDxfPreview(text: string): CadPreviewResult {
  try {
    const pairs = tokenizeDxf(text), layerColors = new Map<string, string>()
    const layerVisible = new Map<string, boolean>(), blocks = new Map<string, RawBlock>()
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
            if (pairs[i].code === 9 && pairs[i].value === '$INSUNITS' && i + 1 < pairs.length) { insUnits = parseInt(pairs[i + 1].value, 10) || 4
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
                else if (code === 10) bx = num(value)
                else if (code === 20) by = num(value)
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
    const expanded: CadEntity[] = []
    let truncated = false
    const MAX_ENTITIES = 65000, MAX_DEPTH = 8
    const pushEntity = (ent: CadEntity, layer: string): void => {
      if (expanded.length >= MAX_ENTITIES) {
        truncated = true
        return
      }
      expanded.push({ ...ent, layer: ent.layer === '0' ? layer : ent.layer })
    }
    const mirrorAwareArc = (
      ent: Extract<CadEntity, { kind: 'arc' }>,
      m: Affine
    ): CadEntity => {
      const det = m.a * m.d - m.b * m.c, scaleX = Math.hypot(m.a, m.b)
      const scaleY = Math.hypot(m.c, m.d)
      const [cx, cy] = applyAffine(m, ent.cx, ent.cy)
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) { return { kind: 'polyline', layer: ent.layer, color: ent.color, closed: false, pts: [] }
      }
      if (
        Math.abs(scaleX - scaleY) < 1e-9 * Math.max(1, scaleX) &&
        Math.abs(m.a * m.c + m.b * m.d) < 1e-9 * Math.max(1, scaleX * scaleY)
      ) {
        const blockRot = m.b === 0 && m.a < 0 ? Math.PI : Math.atan2(m.b, m.a)
        const [sa, ea] = det < 0
          ? [blockRot - ent.endAngle, blockRot - ent.startAngle]
          : [ent.startAngle + blockRot, ent.endAngle + blockRot]
        return {
          ...ent,
          cx,
          cy,
          r: ent.r * scaleX,
          startAngle: sa,
          endAngle: ea
        }
      }
      const steps = 24
      let sweep = ent.endAngle - ent.startAngle
      while (sweep <= 0) sweep += Math.PI * 2
      const pts: Array<[number, number]> = []
      for (let s = 0; s <= steps; s++) {
        const t = ent.startAngle + (sweep * s) / steps
        pts.push(applyAffine(m, ent.cx + ent.r * Math.cos(t), ent.cy + ent.r * Math.sin(t)))
      }
      return { kind: 'polyline', layer: ent.layer, color: ent.color, closed: false, pts }
    }
    const expandInsert = (ins: RawInsert, depth: number, parentM: Affine, visiting: Set<string>): void => {
      if (depth > MAX_DEPTH || truncated) return
      if (visiting.has(ins.block)) return
      const blk = blocks.get(ins.block)
      if (!blk) return
      visiting.add(ins.block)
      const m = mulAffine(parentM, insertAffine(ins, blk.baseX, blk.baseY))
      const toWorld = (px: number, py: number): [number, number] => applyAffine(m, px, py)
      for (const ent of blk.entities) {
        if (truncated) break
        const effLayer = ent.layer === '0' ? ins.layer : ent.layer
        if (ent.kind === 'polyline') {
          pushEntity({ ...ent, pts: ent.pts.map(([px, py]) => toWorld(px, py)) }, effLayer)
        } else if (ent.kind === 'circle') {
          const [cx, cy] = toWorld(ent.cx, ent.cy)
          if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue
          const scaleX = Math.hypot(m.a, m.b), scaleY = Math.hypot(m.c, m.d)
          if (
            Math.abs(scaleX - scaleY) < 1e-9 * Math.max(1, scaleX) &&
            Math.abs(m.a * m.c + m.b * m.d) < 1e-9 * Math.max(1, scaleX * scaleY)
          ) {
            pushEntity({ ...ent, cx, cy, r: ent.r * scaleX }, effLayer)
          } else {
            const steps = 48
            const pts: Array<[number, number]> = []
            for (let s = 0; s <= steps; s++) {
              const t = (Math.PI * 2 * s) / steps
              pts.push(toWorld(ent.cx + ent.r * Math.cos(t), ent.cy + ent.r * Math.sin(t)))
            }
            pushEntity({ kind: 'polyline', layer: ent.layer, color: ent.color, closed: true, pts }, effLayer)
          }
        } else if (ent.kind === 'arc') {
          pushEntity(mirrorAwareArc(ent, m), effLayer)
        } else if (ent.kind === 'text') {
          const [tx2, ty2] = toWorld(ent.x, ent.y)
          const scaleY = Math.hypot(m.c, m.d)
          pushEntity({ ...ent, x: tx2, y: ty2, height: ent.height * scaleY }, effLayer)
        }
      }
      for (const nested of blk.inserts) {
        if (truncated) break
        expandInsert(
          { ...nested, layer: nested.layer === '0' ? ins.layer : nested.layer },
          depth + 1,
          m,
          visiting
        )
      }
      visiting.delete(ins.block)
    }
    for (const ent of topEntities) {
      if (truncated) break
      pushEntity(ent, ent.layer)
    }
    for (const ins of topInserts) {
      if (truncated) break
      expandInsert(ins, 0, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, new Set())
    }
    if (expanded.length === 0) { return { ok: false, error: '图纸中未解析到可显示的模型空间图元（可能仅含天正私有实体或空白图）' }
    }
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
        if (snapPoints.length < maxSnaps) { snapPoints.push({ x: ent.cx, y: ent.cy, kind: 'center', layer: ent.layer })
        }
      } else if (ent.kind === 'text') { extendBox(ent.x, ent.y)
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
  } catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
