/**
 * 两点透视相机闭式定标（建模精度 P2-1）。
 *
 * 从参考图标注的两水平方向灭点（X/Y 各由两条平行线交出）与一条已知真实
 * 长度的线段，闭式解出相机焦距、旋转姿态与机位，产出可直接执行的
 * Blender / SketchUp 验收相机脚本：机位数学锁死后，叠图偏差即纯模型误差。
 *
 * 数学口径（与单测互为对照）：
 * - 相机坐标系取（x 右、y 上、z 沿视线向前），主点近似图像中心 c=(W/2,H/2)；
 * - 世界轴 i 的灭点在相机系下的方向 d_i = norm(vp_i - c, f)（y 翻正）；
 * - 旋转矩阵 R（world→cam）以 d1/d2/d3 为行（行正交、det=+1）；
 * - 焦距闭式解：d1·d2=0 ⇒ f² = -(vp1-c)·(vp2-c)（图像坐标点积）；
 * - 世界系由灭点方向定义：e1=正面横向、e2=进深、e3=竖直向上，原点锚在
 *   已知线段中点（该点视为位于正立面上）；
 * - 机位：C = -zCam · Rᵀ·u_cam，zCam = knownMm·f/knownPx（相似三角形），
 *   正立面处比例 scaleMmPerPx = zCam / f。
 *
 * 诚实口径（禁止强套公式）：主点近似中心、两方向正交、近水平三前提不满足
 * （根号内 ≤ 0、f35 出合理区间、竖线明显汇聚）时按 fallback-focal 退化：
 * 用回退焦距固定 f 只反算姿态，退化原因原文写进 assumptions。全部纯函数
 * 无 IO；单测见 tests/twoPointCalib.test.ts。
 */
import type { ImagePoint } from './perspectiveCalib'

/** 等效 35mm 焦距的合理建筑摄影区间（mm）：超出视为不可信闭式解 */
export const F35_MIN = 14
export const F35_MAX = 135

/** 竖直汇聚检测：线段横向偏斜超过该比例计入「汇聚」；≥2 条判三点透视 */
export const VERTICAL_CONVERGENCE_RATIO = 0.12

export interface TwoPointInput {
  /** 图像宽/高（像素） */
  imageWidth: number
  imageHeight: number
  /** X 方向（正面横向）两条平行线，如屋檐 + 窗台线 */
  lineA: { a: ImagePoint; b: ImagePoint }
  lineB: { a: ImagePoint; b: ImagePoint }
  /** Y 方向（进深）两条平行线，如侧檐 + 勒脚线 */
  lineC: { a: ImagePoint; b: ImagePoint }
  lineD: { a: ImagePoint; b: ImagePoint }
  /** 竖直方向线段（门窗边、墙角），≥2 条时做三点透视检测 */
  verticalSegments?: Array<{ a: ImagePoint; b: ImagePoint }>
  /** 已知真实长度（毫米）+ 首尾像素点 */
  knownMm: number
  knownP1: ImagePoint
  knownP2: ImagePoint
  /** 退化时的回退焦距（35mm 等效 mm），缺省 35 */
  fallbackF35?: number
}

export interface CameraPose {
  /** 焦距（像素） */
  fPx: number
  /** 等效 35mm 焦距（mm） */
  f35Mm: number
  /** 相机前向（世界系，单位向量） */
  forward: [number, number, number]
  /** 相机右向（世界系） */
  right: [number, number, number]
  /** 相机上向（世界系） */
  up: [number, number, number]
  /** 机位（世界系；单位毫米——世界尺度由已知线段锚定，米 = 毫米/1000） */
  positionMm: [number, number, number]
  /** 正立面（过原点、垂直视线深度处）的毫米/像素比例 */
  scaleMmPerPx: number
}

export interface TwoPointCalibration {
  /** closed-form 闭式解 / fallback-focal 回退焦距退化 */
  mode: 'closed-form' | 'fallback-focal'
  /** 实际求出的两灭点（像素坐标），供依据包如实落盘 */
  vanishingPoints: [ImagePoint, ImagePoint]
  pose: CameraPose
  /** 定标成立的前提与退化原因（原文写进 evidence_pack.assumptions） */
  assumptions: string[]
  /** 可直接执行的验收相机脚本（Blender Python / SketchUp Ruby） */
  blenderScript: string
  sketchupScript: string
}

interface Vec3 {
  x: number
  y: number
  z: number
}

const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x
})
const normalize = (a: Vec3): Vec3 => {
  const l = Math.hypot(a.x, a.y, a.z)
  if (!(l > 1e-12)) throw new Error('零向量无法归一化')
  return { x: a.x / l, y: a.y / l, z: a.z / l }
}

function intersect(l1: { a: ImagePoint; b: ImagePoint }, l2: { a: ImagePoint; b: ImagePoint }): ImagePoint | null {
  const d1x = l1.b.x - l1.a.x
  const d1y = l1.b.y - l1.a.y
  const d2x = l2.b.x - l2.a.x
  const d2y = l2.b.y - l2.a.y
  const denom = d1x * d2y - d1y * d2x
  const len = Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y)
  if (len === 0 || Math.abs(denom) / len < 1e-9) return null
  const t = ((l2.a.x - l1.a.x) * d2y - (l2.a.y - l1.a.y) * d2x) / denom
  return { x: l1.a.x + t * d1x, y: l1.a.y + t * d1y }
}

/** 三点透视检测：≥2 条竖线横向偏斜超阈值判俯仰拍；样本不足不判（如实不设防） */
function detectVerticalConvergence(segs: Array<{ a: ImagePoint; b: ImagePoint }>): boolean {
  if (segs.length < 2) return false
  let converged = 0
  for (const s of segs) {
    const len = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y)
    if (!(len > 1e-6)) continue
    if (Math.abs(s.b.x - s.a.x) / len > VERTICAL_CONVERGENCE_RATIO) converged++
  }
  return converged >= 2
}

export function calibrateTwoPoint(input: TwoPointInput): TwoPointCalibration {
  const W = input.imageWidth
  const H = input.imageHeight
  if (!(W > 0) || !(H > 0)) throw new Error('图像宽高必须为正')
  const c: ImagePoint = { x: W / 2, y: H / 2 }

  const vp1 = intersect(input.lineA, input.lineB)
  const vp2 = intersect(input.lineC, input.lineD)
  if (!vp1 || !vp2) {
    throw new Error('平行线近乎平行，求不出灭点：X/Y 方向各需两条相交的平行线，请重新标线')
  }

  const assumptions: string[] = [
    '主点近似图像中心（图未做明显非对称裁切/移轴）',
    '两组水平结构方向严格正交（直角墙角）',
    '已知长度线段中点视为世界原点（位于正立面上）；世界系由灭点方向定义：e1=正面横向、e2=进深、e3=竖直向上，单位毫米',
    '相机 roll 由 up 方向近似（近水平拍摄下滚转角可忽略）'
  ]

  // ---- 退化判别（禁止强套公式）----
  const reasons: string[] = []
  if (detectVerticalConvergence(input.verticalSegments ?? [])) {
    reasons.push(
      `竖直边缘明显汇聚（≥2 条竖线偏斜超过 ${(VERTICAL_CONVERGENCE_RATIO * 100).toFixed(0)}%）判为三点透视（俯仰拍），两点闭式公式不适用`
    )
  }
  const inside = (vp1.x - c.x) * (vp2.x - c.x) + (vp1.y - c.y) * (vp2.y - c.y)
  const fClosed = inside < 0 ? Math.sqrt(-inside) : null
  if (fClosed !== null) {
    const f35 = (36 * fClosed) / W
    if (f35 < F35_MIN || f35 > F35_MAX) {
      reasons.push(
        `闭式焦距 f35=${f35.toFixed(1)}mm 落在合理建筑摄影区间 [${F35_MIN}, ${F35_MAX}]mm 之外（可能非正交或裁切致主点偏移）`
      )
    }
  } else {
    reasons.push('两灭点同侧使焦距根号内 ≤ 0（近正立面单灭点或非正交墙体）')
  }

  let mode: 'closed-form' | 'fallback-focal' = 'closed-form'
  let fPx: number
  if (reasons.length === 0 && fClosed !== null) {
    fPx = fClosed
    assumptions.push(`焦距由两灭点闭式解出：f=${fPx.toFixed(1)}px（f35=${((36 * fPx) / W).toFixed(1)}mm）`)
  } else {
    mode = 'fallback-focal'
    const fallback = input.fallbackF35 ?? 35
    fPx = (fallback * W) / 36
    assumptions.push(
      `焦距为回退值 ${fallback}mm 而非闭式解${reasons.length > 0 ? `：${reasons.join('；')}` : ''}`
    )
  }

  // ---- 姿态：相机系方向（y 翻为向上）→ 世界轴在相机系下的方向（R 的行）----
  // d1/d2 来自灭点方向；闭式解下 d1·d2=0，但 fallback-focal 用回退焦距时
  // d1·d2 ≠ 0，必须重正交化，否则 R 非正交（Rᵀ ≠ R⁻¹），worldRay 畸变、
  // forward/right/up 模长 |d| = sinθ < 1 连单位向量都不是。
  const d1raw = normalize({ x: vp1.x - c.x, y: c.y - vp1.y, z: fPx })
  const d2raw = normalize({ x: vp2.x - c.x, y: c.y - vp2.y, z: fPx })
  // d3（竖直行）= d1×d2 归一化——退化模式下它不是单位向量
  const d3n = normalize(cross(d1raw, d2raw))
  // 竖直行朝下说明 (vp1,vp2) 标注顺序使竖直轴反向：翻横向轴与竖直轴（符号
  // 本就任意），保留进深轴方向，保证 forward 指向场景深处、竖直轴朝上
  const flip = d3n.y < 0
  const d1n = flip ? { x: -d1raw.x, y: -d1raw.y, z: -d1raw.z } : d1raw
  const d3 = flip ? { x: -d3n.x, y: -d3n.y, z: -d3n.z } : d3n
  // 退化模式下补正交：d2 = d3 × d1 归一化（闭式解下本来就正交，重算不变）
  const d2 = normalize(cross(d3, d1n))
  const d1 = d1n

  // ---- 机位：已知线段中点锚为世界原点（p1=(-L/2,0,0)、p2=(+L/2,0,0)，
  //      位于正立面 y=0 平面），端点射线与锚点联立解相机位置 ----
  const L = input.knownMm
  if (!(L > 0)) throw new Error('已知长度必须为正')
  const worldRay = (p: ImagePoint): [number, number, number] => {
    const uCam = normalize({ x: p.x - c.x, y: c.y - p.y, z: fPx })
    // cam → world = Rᵀ：world_j = d_j · uCam（d_j 是世界轴 j 在相机系下的方向）
    return [
      d1.x * uCam.x + d1.y * uCam.y + d1.z * uCam.z,
      d2.x * uCam.x + d2.y * uCam.y + d2.z * uCam.z,
      d3.x * uCam.x + d3.y * uCam.y + d3.z * uCam.z
    ]
  }
  const r1 = worldRay(input.knownP1)
  const r2 = worldRay(input.knownP2)
  if (!(Math.abs(r2[1]) > 1e-9)) {
    throw new Error('已知线段端点射线无进深分量差异（两端同深），无法解机位：请选与相机有明显前后高差的线段')
  }
  // C + s1·r1 = p1、C + s2·r2 = p2，p2−p1 = L·e1（flip 后 e1 反向，L 取 −L）：
  // 进深分量：s2·r2[1] = s1·r1[1]；横向分量：s2·r2[0] − s1·r1[0] = ±L
  const Lsigned = flip ? -L : L
  const s1 = Lsigned / ((r1[1] * r2[0]) / r2[1] - r1[0])
  const s2 = (s1 * r1[1]) / r2[1]
  if (!(s1 > 0) || !(s2 > 0)) {
    throw new Error('已知线段解出负深度：标线与已知长度不匹配（检查 mm 数与端点是否对应）')
  }
  const p1World: [number, number, number] = flip ? [L / 2, 0, 0] : [-L / 2, 0, 0]
  const positionMm: [number, number, number] = [
    p1World[0] - s1 * r1[0],
    p1World[1] - s1 * r1[1],
    p1World[2] - s1 * r1[2]
  ]
  // 相机轴向（世界系）= Rᵀ 的列：forward = (d1.z, d2.z, d3.z)，up 同理。
  const forward: [number, number, number] = [d1.z, d2.z, d3.z]
  const up: [number, number, number] = [d1.y, d2.y, d3.y]
  // right 不能直接用 Rᵀ 列：求解器相机系 (x右,y上,z前) 里强制 det([d1;d2;d3])=+1
  // 使 right×up = +forward（左手视觉系），直接输出会得到朝左的 right，
  // buildBlenderScript 构出的矩阵 det=-1 → 渲染画面左右镜像。
  // right 不能直接用 Rᵀ 列：求解器相机系 (x右,y上,z前) 里强制 det([d1;d2;d3])=+1
  // 使 right×up = +forward（左手视觉系），直接输出会得到朝左的 right，
  // buildBlenderScript 构出的矩阵 det=-1 → 渲染画面左右镜像。
  // 右手系相机（right×up = -forward）：right = forward × up
  // （罗盘验证：面朝北 f=(0,1,0)、天 u=(0,0,1) → f×u=(1,0,0)=东=右 ✓）：
  const right: [number, number, number] = [
    forward[1] * up[2] - forward[2] * up[1],
    forward[2] * up[0] - forward[0] * up[2],
    forward[0] * up[1] - forward[1] * up[0]
  ]
  const rl = Math.hypot(right[0], right[1], right[2])
  right[0] /= rl; right[1] /= rl; right[2] /= rl
  // 正立面（进深=0）沿视线的深度：position 与原点连线在 forward 上的投影
  const depthToFront = Math.abs(
    (0 - positionMm[0]) * forward[0] +
      (0 - positionMm[1]) * forward[1] +
      (0 - positionMm[2]) * forward[2]
  )

  const pose: CameraPose = {
    fPx,
    f35Mm: (36 * fPx) / W,
    forward,
    right,
    up,
    positionMm,
    scaleMmPerPx: depthToFront / fPx
  }

  return {
    mode,
    vanishingPoints: [vp1, vp2],
    pose,
    assumptions,
    blenderScript: buildBlenderScript(pose, mode),
    sketchupScript: buildSketchupScript(pose)
  }
}

function fmt(v: number, digits = 6): string {
  return Number.isFinite(v) ? v.toFixed(digits) : '0'
}

function buildBlenderScript(pose: CameraPose, mode: TwoPointCalibration['mode']): string {
  const [px, py, pz] = pose.positionMm
  const [rx, ry, rz] = pose.right
  const [ux, uy, uz] = pose.up
  const [fx, fy, fz] = pose.forward
  // 旋转矩阵直接由 (right, up, -forward) 行构成（相机看向 -Z），
  // 避免 to_track_quat 强行丢掉轻微 roll。
  return [
    `# 验收相机（两点透视定标 ${mode === 'closed-form' ? '闭式解' : '回退焦距'}：f35=${pose.f35Mm.toFixed(1)}mm）`,
    `# 世界系由灭点方向定义：X=正面横向、Y=进深、Z=竖直向上，原点在已知线段中点（正立面），单位米。`,
    `# 机位数学锁死后，同机位叠图偏差即纯模型几何误差；脚本只建/更新「验收相机」。`,
    `import bpy, mathutils`,
    `_SCENE = bpy.context.scene`,
    `_CAM_DATA = bpy.data.cameras.get("验收相机") or bpy.data.cameras.new("验收相机")`,
    `_CAM_DATA.lens = ${fmt(pose.f35Mm, 2)}`,
    `_CAM_DATA.sensor_width = 36.0`,
    `_CAM_DATA.sensor_fit = 'HORIZONTAL'`,
    `_OBJ = bpy.data.objects.get("验收相机") or bpy.data.objects.new("验收相机", _CAM_DATA)`,
    `if _OBJ.name not in _SCENE.collection.objects:`,
    `    _SCENE.collection.objects.link(_OBJ)`,
    `_OBJ.location = (${fmt(px / 1000, 3)}, ${fmt(py / 1000, 3)}, ${fmt(pz / 1000, 3)})  # 米`,
    `_R = mathutils.Matrix((`,
    `    (${fmt(rx)}, ${fmt(ry)}, ${fmt(rz)}),`,
    `    (${fmt(ux)}, ${fmt(uy)}, ${fmt(uz)}),`,
    `    (${fmt(-fx)}, ${fmt(-fy)}, ${fmt(-fz)}),`,
    `))  # 行 = (right, up, -forward)：相机看向自身 -Z`,
    `_OBJ.matrix_world = _R.inverted().to_4x4()`,
    `_OBJ.matrix_world.translation = (${fmt(px / 1000, 3)}, ${fmt(py / 1000, 3)}, ${fmt(pz / 1000, 3)})`,
    `_SCENE.camera = _OBJ`
  ].join('\n')
}

function buildSketchupScript(pose: CameraPose): string {
  const [px, py, pz] = pose.positionMm
  const [ux, uy, uz] = pose.up
  const [fx, fy, fz] = pose.forward
  // SketchUp Ruby API 数值一律按英寸解释：毫米必须 / 25.4 换算成英寸写入。
  // API：Sketchup::Camera.new(eye, target, up) 构造；Sketchup::Camera 没有
  // eye=/target=/up= setter，page.camera= 也不存在——激活走 model.active_view.camera=。
  const inch = (mm: number): string => fmt(mm / 25.4, 4)
  const dist = Math.hypot(px, py, pz)
  const targetMm: [number, number, number] = [px + fx * dist, py + fy * dist, pz + fz * dist]
  return [
    `# 验收相机（两点透视定标：f35=${pose.f35Mm.toFixed(1)}mm；SketchUp API 数值按英寸传入）`,
    `model = Sketchup.active_model`,
    `page = model.pages["验收相机"] || model.pages.add("验收相机")`,
    `cam = Sketchup::Camera.new(`,
    `  Geom::Point3d.new(${inch(px)}, ${inch(py)}, ${inch(pz)}),`,
    `  Geom::Point3d.new(${inch(targetMm[0])}, ${inch(targetMm[1])}, ${inch(targetMm[2])}),`,
    `  Geom::Vector3d.new(${fmt(ux, 4)}, ${fmt(uy, 4)}, ${fmt(uz, 4)})`,
    `)`,
    `cam.focal_length = ${fmt(pose.f35Mm, 2)}`,
    `view = model.active_view`,
    `view.camera = cam`,
    `page.update(1)  # PAGE_USE_CAMERA：把当前视口相机保存到「验收相机」场景页`
  ].join('\n')
}
