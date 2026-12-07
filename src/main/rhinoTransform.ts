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
 * 行主序 4x4 应用到顶点/法线（Rhino Z-up 空间），随后统一做一次
 * Z-up→Y-up：(x, y, z) → (x, z, -y)。法线不加平移并重新归一化。
 * 注意 rhino3dm 的 toThreejsBuffers(true) 内部做的就是 (x,z,-y)，
 * 所以调用方必须用 toThreejsBuffers(false) 取原坐标，否则会转两次。
 */
export function applyXformAndYUp(
  src: Float32Array,
  xform: number[] | null,
  isNormal: boolean
): Float32Array {
  const out = new Float32Array(src.length)
  for (let i = 0; i < src.length; i += 3) {
    let x = src[i]
    let y = src[i + 1]
    let z = src[i + 2]
    if (xform) {
      const tx = isNormal ? 0 : xform[3]
      const ty = isNormal ? 0 : xform[7]
      const tz = isNormal ? 0 : xform[11]
      const nx = xform[0] * x + xform[1] * y + xform[2] * z + tx
      const ny = xform[4] * x + xform[5] * y + xform[6] * z + ty
      const nz = xform[8] * x + xform[9] * y + xform[10] * z + tz
      x = nx
      y = ny
      z = nz
      if (isNormal) {
        const len = Math.hypot(x, y, z) || 1
        x /= len
        y /= len
        z /= len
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
