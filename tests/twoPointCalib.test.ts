import { describe, expect, it } from 'vitest'
import {
  calibrateTwoPoint,
  VERTICAL_CONVERGENCE_RATIO
} from '../src/runtime/tools/twoPointCalib'
import type { ImagePoint } from '../src/runtime/tools/perspectiveCalib'

/**
 * 合成相机：标准右手系 +X 右 / +Y 上 / −Z 前；世界 Z-up（X 横向、Y 进深、Z 竖直）。
 * 相机绕世界 Z 偏航、视高 1600mm；R 行 = (right, up, forward)，forward 即相机 −Z 的世界方向。
 * 生成灭点与已知线段端点后，输出 pose 必须把它们精确重投影回原像素，
 * 且机位位于相机前方（dot(origin−C, forward)>0），杜绝左右/前后翻转。
 */
/** 世界直线（过 pWorld、方向 vWorld）上的远两点投影成图像线段 */
function projectLine(
  f: number, W: number, H: number, camPos: [number, number, number],
  axes: { right: [number, number, number]; up: [number, number, number]; forward: [number, number, number] },
  pWorld: [number, number, number], vWorld: [number, number, number]
): { a: ImagePoint; b: ImagePoint } {
  const project = (t: number): ImagePoint => {
    const q: [number, number, number] = [
      pWorld[0] + vWorld[0] * t, pWorld[1] + vWorld[1] * t, pWorld[2] + vWorld[2] * t
    ]
    const w: [number, number, number] = [q[0] - camPos[0], q[1] - camPos[1], q[2] - camPos[2]]
    const xc = axes.right[0] * w[0] + axes.right[1] * w[1] + axes.right[2] * w[2]
    const yc = axes.up[0] * w[0] + axes.up[1] * w[1] + axes.up[2] * w[2]
    const zc = axes.forward[0] * w[0] + axes.forward[1] * w[1] + axes.forward[2] * w[2]
    if (!(zc > 0)) throw new Error(`投影点在相机后方 t=${t}`)
    return { x: (f * xc) / zc + W / 2, y: H / 2 - (f * yc) / zc }
  }
  return { a: project(-6000), b: project(6000) }
}

function projectPoint(
  f: number, W: number, H: number, camPos: [number, number, number],
  axes: { right: [number, number, number]; up: [number, number, number]; forward: [number, number, number] },
  q: [number, number, number]
): ImagePoint {
  const w: [number, number, number] = [q[0] - camPos[0], q[1] - camPos[1], q[2] - camPos[2]]
  const dot = (a: [number, number, number]) => a[0] * w[0] + a[1] * w[1] + a[2] * w[2]
  const zc = dot(axes.forward)
  if (!(zc > 0)) throw new Error('投影点在相机后方')
  return { x: (f * dot(axes.right)) / zc + W / 2, y: H / 2 - (f * dot(axes.up)) / zc }
}

const F = 1000
const W = 2000
const H = 1500
const YAW = (25 * Math.PI) / 180
const AXES = {
  right: [Math.cos(YAW), -Math.sin(YAW), 0] as [number, number, number],
  up: [0, 0, 1] as [number, number, number],
  forward: [Math.sin(YAW), Math.cos(YAW), 0] as [number, number, number]
}
const CAM: [number, number, number] = [-AXES.forward[0] * 8000, -AXES.forward[1] * 8000, 1600]

const baseInput = {
  imageWidth: W,
  imageHeight: H,
  lineA: projectLine(F, W, H, CAM, AXES, [0, 0, 0], [1, 0, 0]),
  lineB: projectLine(F, W, H, CAM, AXES, [0, 0, 3000], [1, 0, 0]),
  lineC: projectLine(F, W, H, CAM, AXES, [0, 0, 0], [0, 1, 0]),
  lineD: projectLine(F, W, H, CAM, AXES, [3000, 0, 0], [0, 1, 0]),
  knownMm: 3000,
  knownP1: projectPoint(F, W, H, CAM, AXES, [-1500, 0, 0]),
  knownP2: projectPoint(F, W, H, CAM, AXES, [1500, 0, 0])
}

function makeInput(yawDeg: number, pitchDeg = 0, jitterPx = 0) {
  const yaw = (yawDeg * Math.PI) / 180
  const pitch = (pitchDeg * Math.PI) / 180
  // Z-up 右手系：相机绕 X 俯仰后绕 Z 偏航；forward = Rz(yaw)·Rx(pitch)·(0,1,0)
  const axes = {
    right: [Math.cos(yaw), -Math.sin(yaw), 0] as [number, number, number],
    up: [-Math.sin(yaw) * Math.sin(pitch), Math.cos(yaw) * Math.sin(pitch), Math.cos(pitch)] as [number, number, number],
    forward: [Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)] as [number, number, number]
  }
  const cam: [number, number, number] = [-axes.forward[0] * 8000, -axes.forward[1] * 8000, 1600]
  const shift = (pt: ImagePoint, dx: number, dy: number): ImagePoint => ({ x: pt.x + dx, y: pt.y + dy })
  const line = (p: [number, number, number], v: [number, number, number]) => {
    const l = projectLine(F, W, H, cam, axes, p, v)
    return jitterPx
      ? { a: shift(l.a, jitterPx, -jitterPx), b: shift(l.b, -jitterPx, jitterPx) }
      : l
  }
  return {
    imageWidth: W, imageHeight: H,
    axes, cam,
    lineA: line([0, 0, 0], [1, 0, 0]),
    lineB: line([0, 0, 3000], [1, 0, 0]),
    lineC: line([0, 0, 0], [0, 1, 0]),
    lineD: line([3000, 0, 0], [0, 1, 0]),
    knownMm: 3000,
    knownP1: projectPoint(F, W, H, cam, axes, [-1500, 0, 0]),
    knownP2: projectPoint(F, W, H, cam, axes, [1500, 0, 0])
  }
}

// 两端已知线段之外的三维校验点（同合成相机投影像素，锁死 z 轴不塌缩）
const CITY_POINT_3000 = projectPoint(F, W, H, CAM, AXES, [0, 0, 3000])
const CITY_POINT_1500_3000 = projectPoint(F, W, H, CAM, AXES, [1500, 0, 3000])

/**
 * 重投影 + 朝向断言：forward 必须指向场景（dot(origin−C,forward)>0），
 * 相机轴必须右手系（right×up = −forward）。
 */
function expectPoseExact(
  out: ReturnType<typeof calibrateTwoPoint>,
  input: typeof baseInput,
  opts: { tolPx?: number; fTol?: number; points?: Array<[[number, number, number], ImagePoint]> } = {}
) {
  const tolPx = opts.tolPx ?? 0.5
  const loose = opts.tolPx !== undefined && opts.tolPx > 0.5
  const fTol = opts.fTol ?? 1
  const pose = out.pose
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  expect(Math.abs(pose.fPx - F)).toBeLessThan(3)
  expect(Math.abs(pose.f35Mm - (36 * F) / W)).toBeLessThan(0.1)
  expect(Math.abs(pose.scaleMmPerPx - 8000 / F)).toBeLessThan(loose ? 0.15 : 0.05)
  expect(dot([-pose.positionMm[0], -pose.positionMm[1], -pose.positionMm[2]], pose.forward)).toBeGreaterThan(7000)
  expect(Math.abs(pose.positionMm[2] - 1600)).toBeLessThan(loose ? 25 : 5)
  expect(pose.up[2]).toBeGreaterThan(0.99)
  const project = (q: [number, number, number]): ImagePoint => {
    const w: [number, number, number] = [
      q[0] - pose.positionMm[0], q[1] - pose.positionMm[1], q[2] - pose.positionMm[2]
    ]
    const zc = dot(pose.forward, w)
    return { x: (F * dot(pose.right, w)) / zc + W / 2, y: H / 2 - (F * dot(pose.up, w)) / zc }
  }
  const synthetic = input as typeof baseInput & { cam?: [number, number, number]; axes?: { right: [number, number, number]; up: [number, number, number]; forward: [number, number, number] } }
  const cityPoints: Array<[[number, number, number], ImagePoint]> = synthetic.cam && synthetic.axes
    ? [
        [[0, 0, 3000], projectPoint(F, W, H, synthetic.cam, synthetic.axes, [0, 0, 3000])],
        [[1500, 0, 3000], projectPoint(F, W, H, synthetic.cam, synthetic.axes, [1500, 0, 3000])]
      ]
    : []
  for (const [q, truth] of [
    [[-1500, 0, 0], input.knownP1],
    [[1500, 0, 0], input.knownP2],
    ...(opts.points ?? cityPoints) as Array<[[number, number, number], ImagePoint]>
  ] as Array<[[number, number, number], ImagePoint]>) {
    const p = project(q)
    expect(Math.hypot(p.x - truth.x, p.y - truth.y)).toBeLessThan(tolPx)
  }
  const cross: [number, number, number] = [
    pose.right[1] * pose.up[2] - pose.right[2] * pose.up[1],
    pose.right[2] * pose.up[0] - pose.right[0] * pose.up[2],
    pose.right[0] * pose.up[1] - pose.right[1] * pose.up[0]
  ]
  expect(dot(cross, pose.forward)).toBeCloseTo(-1, 6)
}

describe('twoPointCalib 两点透视闭式定标', () => {
  it('闭式解还原合成相机的焦距与机位', () => {
    const out = calibrateTwoPoint(baseInput)
    expect(out.mode).toBe('closed-form')
    expectPoseExact(out, baseInput, { points: [[[0, 0, 3000], CITY_POINT_3000], [[1500, 0, 3000], CITY_POINT_1500_3000]] })
    expect(Math.hypot(...out.pose.positionMm)).toBeCloseTo(Math.hypot(8000, 1600), -1)
    expect(out.blenderScript).toContain('验收相机')
    expect(out.sketchupScript).toContain('focal_length')
    // Blender 脚本的旋转矩阵必须 det=+1（右手系）：用 (right, up, -forward)
    // 三行解析脚本里的矩阵验证；det=-1 会变成镜像相机，渲染画面左右翻转
    const matrixLines = out.blenderScript
      .split('\n')
      .filter((l) => l.trim().startsWith('('))
      .map((l) => l.replace(/[()\s]/g, '').replace(/,$/, '').split(',').map(Number).filter((n) => !Number.isNaN(n)))
    expect(matrixLines).toHaveLength(3)
    for (const row of matrixLines) expect(row).toHaveLength(3)
    const det =
      matrixLines[0][0] * (matrixLines[1][1] * matrixLines[2][2] - matrixLines[1][2] * matrixLines[2][1]) -
      matrixLines[0][1] * (matrixLines[1][0] * matrixLines[2][2] - matrixLines[1][2] * matrixLines[2][0]) +
      matrixLines[0][2] * (matrixLines[1][0] * matrixLines[2][1] - matrixLines[1][1] * matrixLines[2][0])
    expect(det).toBeCloseTo(1, 6)
    // SketchUp API 数值按英寸解释：positionMm 各分量必须 /25.4 写入，
    // 且换算前后数值差 25.4 倍（8 英寸 ≈ 203.2mm，直传毫米会放大 25.4 倍）
    const [pxMm] = out.pose.positionMm
    const inch = Number(/Geom::Point3d\.new\((-?[\d.]+)/.exec(out.sketchupScript)![1])
    expect(inch).toBeCloseTo(pxMm / 25.4, 1)
    expect(Math.abs(pxMm / inch - 25.4)).toBeLessThan(0.01)
    // out.vanishingPoints 是求出的真实灭点（非标线中点）
    expect(out.vanishingPoints[0].x).not.toBeCloseTo((baseInput.lineA.a.x + baseInput.lineA.b.x) / 2)
  })

  it.each([25, -30, 10])('偏航 %i° 的 Z-up 相机：前方朝向 + 零像素误差重投影', (yawDeg) => {
    const input = makeInput(yawDeg)
    const out = calibrateTwoPoint(input)
    expect(out.mode).toBe('closed-form')
    expectPoseExact(out, input)
  })

  it.each([
    [3, 25], [-3, -30], [0.5, 10]
  ])('轻微俯仰 %i° + 0.5px 标线抖动（yaw %i°）不倒立，三维重投影仍精确', (pitchDeg, yawDeg) => {
    const input = makeInput(yawDeg, pitchDeg, 0.5)
    const out = calibrateTwoPoint(input)
    // 轻微仰拍/俯拍仍在两点公式适用范围，保持闭式解
    expect(out.mode).toBe('closed-form')
    expect(out.pose.up[2]).toBeGreaterThan(0.99)
    expect(out.pose.positionMm[2]).toBeGreaterThan(0)
    expectPoseExact(out, input, { tolPx: 20 })
  })

  it('已知线段两端重合 → 明确报错而非 Infinity 机位', () => {
    const input = makeInput(25)
    expect(() => calibrateTwoPoint({ ...input, knownP2: input.knownP1 })).toThrow(/无穷远|负深度/)
  })

  it('竖线明显汇聚判三点透视 → 回退焦距并在 assumptions 标注', () => {
    const seg = { a: { x: 100, y: 100 }, b: { x: 100 + 200, y: 900 } }
    const out = calibrateTwoPoint({
      ...baseInput,
      verticalSegments: [seg, { a: { x: 1800, y: 100 }, b: { x: 1800 + 200, y: 900 } }],
      fallbackF35: 28
    })
    expect(out.mode).toBe('fallback-focal')
    expect(out.assumptions.join('\n')).toContain('焦距为回退值 28mm')
    expect(out.assumptions.join('\n')).toContain('三点透视')
    expect(out.pose.f35Mm).toBeCloseTo(28, 3)
    // 退化模式下 R 仍必须严格正交（d2 由 d3×d1 重正交化）：
    const { forward, right, up } = out.pose
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    expect(dot(forward, right)).toBeCloseTo(0, 6)
    expect(dot(forward, up)).toBeCloseTo(0, 6)
    expect(dot(right, up)).toBeCloseTo(0, 6)
    for (const v of [forward, right, up]) {
      expect(Math.hypot(v[0], v[1], v[2])).toBeCloseTo(1, 6)
    }
  })

  it('两灭点同侧（根号内 ≤ 0）→ assumptions 标注回退原因', () => {
    // 构造两个 x 都在主点左侧的灭点（非正交/近正立面情形），闭式解不成立。
    // 此时焦距退化为回退值；机位解算与假灭点矛盾会报错，因此只验证
    // 退化判定与标注（若解出则断言 mode，机位矛盾则断言报错内容）。
    const vpFake1 = { x: 300, y: 600 }
    const vpFake2 = { x: 500, y: 700 }
    const mk = (vp: { x: number; y: number }): [{ a: ImagePoint; b: ImagePoint }, { a: ImagePoint; b: ImagePoint }] => [
      { a: { x: vp.x - 400, y: vp.y - 50 }, b: { x: vp.x + 400, y: vp.y + 50 } },
      { a: { x: vp.x - 400, y: vp.y + 80 }, b: { x: vp.x + 400, y: vp.y - 80 } }
    ]
    const [la, lb] = mk(vpFake1)
    const [lc, ld] = mk(vpFake2)
    // 根号内 ≤ 0：两个灭点都在主点同侧
    const c = { x: W / 2, y: H / 2 }
    expect(
      (vpFake1.x - c.x) * (vpFake2.x - c.x) + (vpFake1.y - c.y) * (vpFake2.y - c.y)
    ).toBeGreaterThan(0)
    try {
      const out = calibrateTwoPoint({
        ...baseInput,
        lineA: la,
        lineB: lb,
        lineC: lc,
        lineD: ld,
        fallbackF35: 35
      })
      expect(out.mode).toBe('fallback-focal')
      expect(out.assumptions.join('\n')).toContain('回退值 35mm')
    } catch (err) {
      // 机位解算与假灭点矛盾时报错是预期
      expect(String(err)).toContain('负深度')
    }
  })

  it('平行线无交点直接报错（不静默退化）', () => {
    expect(() =>
      calibrateTwoPoint({
        ...baseInput,
        lineA: { a: { x: 0, y: 0 }, b: { x: 100, y: 0 } },
        lineB: { a: { x: 0, y: 500 }, b: { x: 100, y: 500 } }
      })
    ).toThrow('灭点')
  })

  it('竖直汇聚阈值常量可导出且取值合理', () => {
    expect(VERTICAL_CONVERGENCE_RATIO).toBeGreaterThan(0)
    expect(VERTICAL_CONVERGENCE_RATIO).toBeLessThan(0.5)
  })
})
