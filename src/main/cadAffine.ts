/** 2×3 仿射矩阵：x' = a·x + c·y + e，y' = b·x + d·y + f */
export interface Affine {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
}

export const applyAffine = (m: Affine, x: number, y: number): [number, number] => [
  m.a * x + m.c * y + m.e,
  m.b * x + m.d * y + m.f
]

/** 矩阵复合：outer ∘ inner（inner 先作用，outer 后作用） */
export const mulAffine = (outer: Affine, inner: Affine): Affine => ({
  a: outer.a * inner.a + outer.c * inner.b,
  b: outer.b * inner.a + outer.d * inner.b,
  c: outer.a * inner.c + outer.c * inner.d,
  d: outer.b * inner.c + outer.d * inner.d,
  e: outer.a * inner.e + outer.c * inner.f + outer.e,
  f: outer.b * inner.e + outer.d * inner.f + outer.f
})

/** INSERT 变换矩阵：局部点 p → R(rot)·S(sx,sy)·(p - 块基点) + 插入点 */
export function insertAffine(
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
