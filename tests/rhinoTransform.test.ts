import { describe, expect, it as test } from 'vitest'
import { applyXformAndYUp, det3, flattenXformRowMajor } from '../src/main/rhinoTransform'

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
})
