import { describe, expect, it as test } from 'vitest'
import {
  applyXformAndYUp,
  det3,
  flattenXformRowMajor,
  inverseTranspose3,
  mul4
} from '../src/main/rhinoTransform'

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

describe('rhinoTransform（.3dm 几何变换）', () => {
  test('det3：单位/旋转为 +1，镜像为 -1', () => {
    expect(det3(I)).toBe(1)
    // 绕 Z 轴 90°（行主序）
    expect(det3([0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])).toBe(1)
    // X 轴镜像
    expect(det3([-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])).toBe(-1)
  })

  test('Z-up→Y-up 只转一次：(0,1,0) → (0,0,-1)', () => {
    const out = applyXformAndYUp(new Float32Array([0, 1, 0]), null, false)
    expect(Array.from(out)).toEqual([0, 0, -1])
  })

  test('行主序平移生效（旋转不被转置、平移不丢失）', () => {
    const T = [1, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30, 0, 0, 0, 1]
    const out = applyXformAndYUp(new Float32Array([0, 0, 0]), T, false)
    expect(Array.from(out)).toEqual([10, 30, -20])
  })

  test('法线忽略平移并归一化', () => {
    const T = [2, 0, 0, 10, 0, 2, 0, 20, 0, 0, 2, 30, 0, 0, 0, 1]
    const out = applyXformAndYUp(new Float32Array([0, 1, 0]), T, true)
    expect(Array.from(out).map((v) => Math.round(v))).toEqual([0, 0, -1])
  })

  test('flattenXformRowMajor 异常输入返回 null', () => {
    expect(flattenXformRowMajor({ toFloatArray: () => I })).toEqual(I)
    expect(
      flattenXformRowMajor({
        toFloatArray: () => {
          throw new Error('boom')
        }
      })
    ).toBeNull()
    expect(flattenXformRowMajor(undefined)).toBeNull()
  })

  test('mul4：嵌套块矩阵组合（先子后父）', () => {
    const T1 = [1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    const T2 = [1, 0, 0, 0, 0, 1, 0, 20, 0, 0, 1, 0, 0, 0, 0, 1]
    // combined = T1·T2：点先被 T2 平移 (0,20,0)，再被 T1 平移 (10,0,0)
    const combined = mul4(T1, T2)
    const out = applyXformAndYUp(new Float32Array([0, 0, 0]), combined, false)
    expect(Array.from(out)).toEqual([10, 0, -20])
  })

  test('inverseTranspose3：等比缩放取倒数，奇异返回 null', () => {
    const S2 = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1]
    expect(inverseTranspose3(S2)?.map((v) => Math.round(v * 1000) / 1000)).toEqual([
      0.5, 0, 0, 0, 0.5, 0, 0, 0, 0.5
    ])
    expect(inverseTranspose3([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])).toBeNull()
  })

  test('非等比缩放：法线乘逆转置而非 M（光照方向不歪斜）', () => {
    // M = diag(2,1,1)，法线 (1,1,0)/√2
    const M = [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    const n = new Float32Array([Math.SQRT1_2, Math.SQRT1_2, 0])
    const out = applyXformAndYUp(n, M, true)
    // 逆转置 = diag(0.5,1,1) → (0.5,1,0)/|(0.5,1,0)| ≈ (0.447,0.894,0)，
    // 再做一次 Y-up：(x, z, -y) → (0.447, 0, -0.894)
    expect(Math.abs(out[0] - 0.4472)).toBeLessThan(1e-3)
    expect(Math.abs(out[1])).toBeLessThan(1e-6)
    expect(Math.abs(out[2] + 0.8944)).toBeLessThan(1e-3)
  })

  test('奇异矩阵（含平移）法线兜底只取 3x3，不被平移分量错位', () => {
    // 第一列全 0 → det=0 奇异；平移 (10,20,30) 必须被忽略
    const S = [0, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30, 0, 0, 0, 1]
    const out = applyXformAndYUp(new Float32Array([0, 1, 0]), S, true)
    // 3x3 兜底 = [[0,0,0],[0,1,0],[0,0,1]] → (0,1,0) → Y-up (0,0,-1)
    expect(Math.abs(out[0])).toBeLessThan(1e-6)
    expect(Math.abs(out[1])).toBeLessThan(1e-6)
    expect(Math.abs(out[2] + 1)).toBeLessThan(1e-6)
  })
})
