import type { CadEntity } from '@shared/ipc'

/** DXF 组码对（由 tokenizeDxf 产生） */
interface DxfPair {
  code: number
  value: string
}

function num(value: string): number {
  const n = parseFloat(value)
  return Number.isFinite(n) ? n : NaN
}

/** 多段线 Bulge 顶点（code 42）：把该段离散成圆弧近似点列 */
export function discretizeBulge(p1: [number, number], p2: [number, number], bulge: number): Array<[number, number]> {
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

/**
 * 解析 HATCH 边界为闭合折线，追加到 entities。
 * code 92 pathType bit 2（值 2）= 多段线边界（10/20 顶点 + 42 bulge）；
 * 其余走边列表（code 72 边类型 1=Line、2=Circular Arc，1-based）。
 * 75/76/98/47 之后的种子点不混入边界。
 */
export function parseHatchBoundary(
  pairs: DxfPair[],
  startIdx: number,
  layer: string,
  color: string | undefined,
  entities: CadEntity[],
  aciToHex?: (aci: number) => string
): number {
  const paths: Array<Array<[number, number]>> = []
  let hatchLayer = layer
  let hatchColor: string | undefined = color
  let cur: Array<[number, number]> | null = null
  let bulges: Map<number, number> | null = null
  let vtxIdx = -1
  let inPath = false
  let decided = false
  let isEdgePath = false
  let hasBulge = false
  let pathClosed = false
  let isPolylinePath = false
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
    if (edgeType === 1) {
      const x1 = d[10], y1 = d[20], x2 = d[11], y2 = d[21]
      if (
        Number.isFinite(x1) && Number.isFinite(y1) &&
        Number.isFinite(x2) && Number.isFinite(y2)
      ) {
        cur.push([x1 as number, y1 as number])
        cur.push([x2 as number, y2 as number])
      }
    } else if (edgeType === 2) {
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
    if (cur && cur.length >= 2 && !pathUnsupported) {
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
    isPolylinePath = false
    edgeType = -1
    edgeData = null
    pathUnsupported = false
    pathType = 0
    hx = null
  }
  let i = startIdx
  while (i < pairs.length && pairs[i].code !== 0) {
    const { code, value } = pairs[i++]
    if (code === 8) {
      hatchLayer = value
    } else if (code === 62 && aciToHex) {
      const aci = parseInt(value, 10)
      if (Number.isFinite(aci)) hatchColor = aciToHex(aci)
    } else if (code === 92) {
      finalizePath()
      pathType = parseInt(value, 10) || 0
      isPolylinePath = (pathType & 2) !== 0
      inPath = true
      cur = []
    } else if (code === 75 || code === 76 || code === 98 || code === 47) {
      finalizePath()
      hx = null
      break
    } else if (!inPath || !cur) {
    } else if (code === 72 && !decided) {
      if (isPolylinePath || (pairs[i] && pairs[i].code === 73)) {
        decided = true
        isEdgePath = false
        hasBulge = parseInt(value, 10) === 1
      } else {
        decided = true
        isEdgePath = true
        edgeType = parseInt(value, 10)
        edgeData = {}
        if (edgeType !== 1 && edgeType !== 2) pathUnsupported = true
      }
    } else if (code === 72 && isEdgePath) {
      finalizeEdge()
      edgeType = parseInt(value, 10)
      edgeData = {}
      if (edgeType !== 1 && edgeType !== 2) pathUnsupported = true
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
    entities.push({ kind: 'polyline', layer: hatchLayer, color: hatchColor, closed: true, pts })
  }
  return i
}
