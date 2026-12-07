/**
 * rhino3dm → glTF 的纯变换逻辑（可单测）：矩阵行列式、行主序 4x4 应用、
 * Z-up→Y-up 轴变换、Transform 展平。与 modelConvert.ts 的 .3dm 分支配套。
 */

/** 3x3 行列式（行主序 4x4 的前 3 列）：镜像块 det<0，需要翻转三角形绕序 */
export function det3(m: number[]): number {
  return (
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[1] * (m[4] * m[10] - m[6] * m[8]) +
    m[2] * (m[4] * m[9] - m[5] * m[8])
  )
}

/**
 * 行主序 4x4 矩阵乘 a·b：先应用 b，再应用 a（列向量约定）。
 * 嵌套块展开时 combined = parentXform · childXform。
 */
export function mul4(a: number[], b: number[]): number[] {
  const out = new Array<number>(16).fill(0)
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      out[r * 4 + c] =
        a[r * 4] * b[c] +
        a[r * 4 + 1] * b[4 + c] +
        a[r * 4 + 2] * b[8 + c] +
        a[r * 4 + 3] * b[12 + c]
    }
  }
  return out
}

/**
 * 3x3 逆转置（行主序 4x4 的前 3 列）。非等比缩放块的法线必须乘逆转置，
 * 直接乘 M 会让光照方向歪斜；奇异矩阵（|det|<1e-12）返回 null 由调用方兜底。
 */
export function inverseTranspose3(m: number[]): number[] | null {
  const a = m[0], b = m[1], c = m[2]
  const d = m[4], e = m[5], f = m[6]
  const g = m[8], h = m[9], i = m[10]
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  const inv = 1 / det
  // 逆矩阵（行主序）的转置
  return [
    (e * i - f * h) * inv,
    (f * g - d * i) * inv,
    (d * h - e * g) * inv,
    (c * h - b * i) * inv,
    (a * i - c * g) * inv,
    (b * g - a * h) * inv,
    (b * f - c * e) * inv,
    (c * d - a * f) * inv,
    (a * e - b * d) * inv
  ]
}

/**
 * 行主序 4x4 应用到顶点/法线（Rhino Z-up 空间），随后统一做一次
 * Z-up→Y-up：(x, y, z) → (x, z, -y)。法线用 3x3 逆转置（奇异时退回 M），
 * 不加平移并重新归一化。
 * 注意 rhino3dm 的 toThreejsBuffers(true) 内部做的就是 (x,z,-y)，
 * 所以调用方必须用 toThreejsBuffers(false) 取原坐标，否则会转两次。
 */
export function applyXformAndYUp(
  src: Float32Array,
  xform: number[] | null,
  isNormal: boolean
): Float32Array {
  const out = new Float32Array(src.length)
  // 奇异矩阵退回 M 的 3x3 部分：必须显式提取前 9 元素，直接把 16 元素 4x4
  // 塞进 normalMat 会让第二/三行读到平移分量、整组法线错位
  const normalMat =
    xform && isNormal
      ? (inverseTranspose3(xform) ?? [
          xform[0], xform[1], xform[2],
          xform[4], xform[5], xform[6],
          xform[8], xform[9], xform[10]
        ])
      : null
  for (let i = 0; i < src.length; i += 3) {
    let x = src[i]
    let y = src[i + 1]
    let z = src[i + 2]
    if (xform) {
      if (isNormal && normalMat) {
        const nx = normalMat[0] * x + normalMat[1] * y + normalMat[2] * z
        const ny = normalMat[3] * x + normalMat[4] * y + normalMat[5] * z
        const nz = normalMat[6] * x + normalMat[7] * y + normalMat[8] * z
        x = nx
        y = ny
        z = nz
        const len = Math.hypot(x, y, z) || 1
        x /= len
        y /= len
        z /= len
      } else {
        const nx = xform[0] * x + xform[1] * y + xform[2] * z + xform[3]
        const ny = xform[4] * x + xform[5] * y + xform[6] * z + xform[7]
        const nz = xform[8] * x + xform[9] * y + xform[10] * z + xform[11]
        x = nx
        y = ny
        z = nz
      }
    }
    out[i] = x
    out[i + 1] = z
    out[i + 2] = -y
  }
  return out
}

/** Transform.toFloatArray(true) → 行主序 16 元组（平移在 [3]/[7]/[11]）；非法返回 null */
export function flattenXformRowMajor(
  xf: { toFloatArray?: (rowDominant: boolean) => number[] } | null | undefined
): number[] | null {
  try {
    const arr = xf?.toFloatArray?.(true)
    return Array.isArray(arr) && arr.length === 16 ? arr.map(Number) : null
  } catch {
    return null
  }
}
