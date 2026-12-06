import { describe, expect, it } from 'vitest'
import {
  calibrateTwoPoint,
  VERTICAL_CONVERGENCE_RATIO
} from '../src/runtime/tools/twoPointCalib'
import type { ImagePoint } from '../src/runtime/tools/perspectiveCalib'

/**
 * 合成相机：标准右手相机系（+X 右、+Y 上、−Z 前，与 Blender 一致）。
 *
 * 世界 e1=正面横向、e2=进深、e3=竖直；相机偏航 25°（两点透视）、视高 1600mm。
 * R 行 = right / up / forward（world→cam，z 前视）；求解器内部用右手系
 * 的 −Z 行，两者同一姿态仅第三行符号差。生成灭点与已知线段端点后，
 * 求解器输出的 pose 必须把世界端点精确重投影回原像素（含左右不翻转）。
 */
function projectVanishing(f: number, W: number, H: number, d: [number, number, number]): ImagePoint {
  let [dx, dy, dz] = d
  if (dz < 0) {
    dx = -dx
    dy = -dy
    dz = -dz
  }
  if (!(dz > 0)) throw new Error('灭点不在相机前方')
  return { x: (f * dx) / dz + W / 2, y: H / 2 - (f * dy) / dz }
}

/** 世界直线（过 pWorld、方向 vWorld）上的远两点反投影成图像线段 */
function projectLine(
  f: number,
  W: number,
  H: number,
  camPos: [number, number, number],
  R: [[number, number, number], [number, number, number], [number, number, number]],
  pWorld: [number, number, number],
  vWorld: [number, number, number]
): { a: ImagePoint; b: ImagePoint } {
  const project = (t: number): ImagePoint => {
    const q: [number, number, number] = [
      pWorld[0] + vWorld[0] * t,
      pWorld[1] + vWorld[1] * t,
      pWorld[2] + vWorld[2] * t
    ]
    const w: [number, number, number] = [q[0] - camPos[0], q[1] - camPos[1], q[2] - camPos[2]]
    const xc = R[0][0] * w[0] + R[0][1] * w[1] + R[0][2] * w[2]
    const yc = R[1][0] * w[0] + R[1][1] * w[1] + R[1][2] * w[2]
    const zc = R[2][0] * w[0] + R[2][1] * w[1] + R[2][2] * w[2]
    if (!(zc > 0)) throw new Error(`投影点在相机后方 t=${t}`)
    return { x: (f * xc) / zc + W / 2, y: H / 2 - (f * yc) / zc }
  }
  return { a: project(-6000), b: project(6000) }
}

/** 世界点反投影 */
function projectPoint(
  f: number,
  W: number,
  H: number,
  camPos: [number, number, number],
  R: [[number, number, number], [number, number, number], [number, number, number]],
  q: [number, number, number]
): ImagePoint {
  const w: [number, number, number] = [q[0] - camPos[0], q[1] - camPos[1], q[2] - camPos[2]]
  const xc = R[0][0] * w[0] + R[0][1] * w[1] + R[0][2] * w[2]
  const yc = R[1][0] * w[0] + R[1][1] * w[1] + R[1][2] * w[2]
  const zc = R[2][0] * w[0] + R[2][1] * w[1] + R[2][2] * w[2]
  if (!(zc > 0)) throw new Error('投影点在相机后方')
  return { x: (f * xc) / zc + W / 2, y: H / 2 - (f * yc) / zc }
}

// 合成场景：f=1000px，图 2000x1500，相机绕竖直轴偏航 25°（两点透视）、视高 1600mm。
const F = 1000
const W = 2000
const H = 1500
const YAW = (25 * Math.PI) / 180
const R: [[number, number, number], [number, number, number], [number, number, number]] = [
  [Math.cos(YAW), 0, -Math.sin(YAW)],
  [0, 1, 0],
  [Math.sin(YAW), 0, Math.cos(YAW)]
]
// forward（世界系）= R 第三行；机位沿 -forward 退 8000mm、抬到人眼高度 1600mm
const FORWARD: [number, number, number] = [R[2][0], R[2][1], R[2][2]]
const CAM: [number, number, number] = [-FORWARD[0] * 8000, 1600, -FORWARD[2] * 8000]

const baseInput = {
  imageWidth: W,
  imageHeight: H,
  // X 方向两条平行线：正面沿 X 的线 + 进深 3000 处沿 X 的线（汇出 VP1）
  lineA: projectLine(F, W, H, CAM, R, [0, 0, 0], [1, 0, 0]),
  lineB: projectLine(F, W, H, CAM, R, [0, 0, 3000], [1, 0, 0]),
  // Y（进深）方向两条平行线：沿 Z 的两条线（汇出 VP2）
  lineC: projectLine(F, W, H, CAM, R, [0, 0, 0], [0, 0, 1]),
  lineD: projectLine(F, W, H, CAM, R, [3000, 0, 0], [0, 0, 1]),
  knownMm: 3000,
  knownP1: projectPoint(F, W, H, CAM, R, [-1500, 0, 0]),
  knownP2: projectPoint(F, W, H, CAM, R, [1500, 0, 0])
}

describe('twoPointCalib 两点透视闭式定标', () => {
  it('闭式解还原合成相机的焦距与机位', () => {
    const out = calibrateTwoPoint(baseInput)
    expect(out.mode).toBe('closed-form')
    expect(out.pose.fPx).toBeCloseTo(F, 0)
    expect(out.pose.f35Mm).toBeCloseTo((36 * F) / W, 1)
    expect(out.pose.scaleMmPerPx).toBeCloseTo(8000 / F, 3)
    const [px, py, pz] = out.pose.positionMm
    expect(Math.hypot(px, py, pz)).toBeCloseTo(Math.hypot(8000, 1600), -1)
    // solver 世界系：e0=横向、e1=竖直、e2=进深；forward 为相机局部 −Z 的
    // 世界方向（指向场景深处）。d2n 指向后方，−d2n 指向前方 → e2 分量 < −0.9。
    expect(out.pose.forward[2]).toBeLessThan(-0.9)
    expect(Math.abs(out.pose.forward[1])).toBeLessThan(0.2)
    // up 沿竖直轴（e1）：|up[1]| ≈ 1
    expect(Math.abs(out.pose.up[1])).toBeGreaterThan(0.99)
    // 机位的竖直分量 = 视高 1600
    expect(Math.abs(py)).toBeCloseTo(1600, -1)
    // 端到端重投影：把已知线段的世界端点用输出 pose 投回图像，
    // 必须精确回到 knownP1/knownP2 原始像素（手性分裂会让左右互换，
    // 仅验焦距/距离/det 抓不到）。R_out 行 = (right, up, −forward)。
    const project = (q: [number, number, number]): ImagePoint => {
      const w: [number, number, number] = [
        q[0] - out.pose.positionMm[0],
        q[1] - out.pose.positionMm[1],
        q[2] - out.pose.positionMm[2]
      ]
      const xc = out.pose.right[0] * w[0] + out.pose.right[1] * w[1] + out.pose.right[2] * w[2]
      const yc = out.pose.up[0] * w[0] + out.pose.up[1] * w[1] + out.pose.up[2] * w[2]
      const zc = -out.pose.forward[0] * w[0] - out.pose.forward[1] * w[1] - out.pose.forward[2] * w[2]
      return { x: (F * xc) / zc + W / 2, y: H / 2 - (F * yc) / zc }
    }
    const p1 = project([-1500, 0, 0])
    const p2 = project([1500, 0, 0])
    expect(Math.hypot(p1.x - baseInput.knownP1.x, p1.y - baseInput.knownP1.y)).toBeLessThan(0.5)
    expect(Math.hypot(p2.x - baseInput.knownP2.x, p2.y - baseInput.knownP2.y)).toBeLessThan(0.5)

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
