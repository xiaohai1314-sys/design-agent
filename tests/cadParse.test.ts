import { describe, expect, it } from 'vitest'
import { localXrefResolver, parseDxfPreview } from '../src/main/cadParse'

const LINE_DXF = `0
SECTION
2
ENTITIES
0
LINE
8
0
10
0
20
0
11
100
21
100
0
ENDSEC
0
EOF
`

describe('parseDxfPreview（DXF 纯解析）', () => {
  it('解析单条 LINE 并给出包围盒与图层', () => {
    const res = parseDxfPreview(LINE_DXF)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.entityTotal).toBe(1)
    expect(res.bbox).toEqual({ minX: 0, minY: 0, maxX: 100, maxY: 100 })
    expect(res.layers?.[0]?.name).toBe('0')
    expect(res.entities?.[0]?.kind).toBe('polyline')
  })

  it('空图元返回明确错误而不是抛异常', () => {
    const res = parseDxfPreview('0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n')
    expect(res.ok).toBe(false)
  })

  it('嵌套 BLOCK 递归展开：块内 INSERT 的孙子图元也出现在模型空间', () => {
    // 外层块 OUTER 内 INSERT 引用内层块 INNER；顶层 INSERT 引用 OUTER
    const dxf = `0
SECTION
2
BLOCKS
0
BLOCK
2
INNER
10
0
20
0
0
LINE
8
0
10
0
20
0
11
10
21
0
0
ENDBLK
0
BLOCK
2
OUTER
10
0
20
0
0
INSERT
2
INNER
10
100
20
100
41
1
42
1
0
ENDBLK
0
ENDSEC
0
SECTION
2
ENTITIES
0
INSERT
2
OUTER
10
0
20
0
41
1
42
1
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    // INNER 的 LINE 在 OUTER 内被平移 (100,100)，OUTER 又在原点插入：最终线段 (100,100)-(110,100)
    const line = res.entities?.find((e) => e.kind === 'polyline')
    expect(line).toBeDefined()
    if (line?.kind !== 'polyline') return
    expect(line.pts[0]).toEqual([100, 100])
    expect(line.pts[1]).toEqual([110, 100])
    expect(res.bbox).toEqual({ minX: 100, minY: 100, maxX: 110, maxY: 100 })
  })

  it('LWPOLYLINE Bulge 42 弧段离散成多段线且端点闭合', () => {
    // 半圆 bulge=1（DXF 规范：bulge>0 = 逆时针）：从 (0,0) 到 (100,0)，弧顶在 (50,-50)
    const dxf = `0
SECTION
2
ENTITIES
0
LWPOLYLINE
8
0
70
0
10
0
20
0
42
1
10
100
20
0
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const pl = res.entities?.[0]
    expect(pl?.kind).toBe('polyline')
    if (pl?.kind !== 'polyline') return
    // 起点、终点精确，中间有弧离散点
    expect(pl.pts[0]).toEqual([0, 0])
    expect(pl.pts[pl.pts.length - 1]).toEqual([100, 0])
    expect(pl.pts.length).toBeGreaterThan(4)
    // bulge>0 逆时针 → +x 方向弦的弧顶在下方 (50,-50)
    const minY = Math.min(...pl.pts.map(([, y]) => y))
    expect(minY).toBeLessThan(-40)
  })

  it('图元超 65000 展开上限时返回 truncated 警告而不是静默截断', () => {
    // 生成 70000 条 LINE（直接放在 ENTITIES，不经过块展开）
    const lines: string[] = []
    for (let k = 0; k < 70000; k++) {
      lines.push(`0\nLINE\n8\n0\n10\n0\n20\n0\n11\n1\n21\n1\n`)
    }
    const dxf = `0\nSECTION\n2\nENTITIES\n${lines.join('')}0\nENDSEC\n0\nEOF\n`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.entityTotal).toBe(65000)
    expect(res.truncated).toBe(true)
  })

  it('镜像块（负 scale）中的 ARC 离散成点列保方向，不再反画', () => {
    const dxf = `0
SECTION
2
BLOCKS
0
BLOCK
2
DOOR
10
0
20
0
0
ARC
8
0
10
0
20
0
40
100
50
0
51
90
0
ENDBLK
0
ENDSEC
0
SECTION
2
ENTITIES
0
INSERT
2
DOOR
10
0
20
0
41
-1
42
1
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    // 等比镜像（|sx|==|sy|，det<0）：仍是 arc，但角度方向取反（θ'=rot−θ），几何形状正确
    const arc = res.entities?.[0]
    expect(arc?.kind).toBe('arc')
    if (arc?.kind !== 'arc') return
    expect(arc.cx).toBeCloseTo(0, 6)
    expect(arc.cy).toBeCloseTo(0, 6)
    expect(arc.r).toBeCloseTo(100, 6)
    // 原 0°→90° 弧镜像 sx=-1 后点集为角度 π/2 → π 的弧段（方向反走但点集不变）
    expect(arc.startAngle).toBeCloseTo(Math.PI / 2, 6)
    expect(arc.endAngle).toBeCloseTo(Math.PI, 6)
    // 采样验证：弧中点角度 3π/4 → 点 (-70.7, 70.7)
    const midA = (arc.startAngle + arc.endAngle) / 2
    expect(100 * Math.cos(midA)).toBeCloseTo(-70.71, 2)
    expect(100 * Math.sin(midA)).toBeCloseTo(70.71, 2)
  })

  it('DIMENSION 拆成其匿名块内嵌图元', () => {
    const dxf = `0
SECTION
2
BLOCKS
0
BLOCK
2
*D1
10
0
20
0
0
LINE
8
0
10
0
20
0
11
500
21
0
0
ENDBLK
0
ENDSEC
0
SECTION
2
ENTITIES
0
DIMENSION
8
0
2
*D1
10
0
20
0
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.entityTotal).toBe(1)
    const pl = res.entities?.[0]
    if (pl?.kind !== 'polyline') return
    expect(pl.pts[1]).toEqual([500, 0])
  })

  it('DIMENSION 组码 10/20 是尺寸线定义点不作为平移；12/22 才是块插入偏移', () => {
    const buildDim = (extra: string): string => `0
SECTION
2
BLOCKS
0
BLOCK
2
*D1
10
0
20
0
0
LINE
8
0
10
0
20
0
11
500
21
0
0
ENDBLK
0
ENDSEC
0
SECTION
2
ENTITIES
0
DIMENSION
8
0
2
*D1
${extra}0
ENDSEC
0
EOF
`
    // 10/20 为大坐标（尺寸线定义点 WCS）时图元不得漂移
    {
      const res = parseDxfPreview(buildDim('10\n10000\n20\n5000\n'))
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.entityTotal).toBe(1)
      const pl = res.entities?.[0]
      if (pl?.kind !== 'polyline') return
      expect(pl.pts[0]).toEqual([0, 0])
      expect(pl.pts[1]).toEqual([500, 0])
    }
    // 12/22 才是匿名块插入平移
    {
      const res = parseDxfPreview(buildDim('12\n30\n22\n40\n'))
      expect(res.ok).toBe(true)
      if (!res.ok) return
      const pl = res.entities?.[0]
      if (pl?.kind !== 'polyline') return
      expect(pl.pts[0]).toEqual([30, 40])
      expect(pl.pts[1]).toEqual([530, 40])
    }
  })

  it('嵌套块旋转×缩放矩阵复合：子块旋转 + 外层缩放正确叠加', () => {
    // OUTER 内 INSERT INNER（插入点 (10,0)，无旋转），INNER 含 LINE (0,0)-(10,0)；
    // 顶层 INSERT OUTER 带旋转 90°、等比缩放 2
    const dxf = `0
SECTION
2
BLOCKS
0
BLOCK
2
INNER
10
0
20
0
0
LINE
8
0
10
0
20
0
11
10
21
0
0
ENDBLK
0
BLOCK
2
OUTER
10
0
20
0
0
INSERT
2
INNER
10
10
20
0
41
1
42
1
0
ENDBLK
0
ENDSEC
0
SECTION
2
ENTITIES
0
INSERT
2
OUTER
10
0
20
0
41
2
42
2
50
90
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const pl = res.entities?.[0]
    if (pl?.kind !== 'polyline') return
    // INNER 线段 (0,0)-(10,0)：在 OUTER 局部被平移到 (10,0)-(20,0)，再旋转 90° 缩放 2 → (0,20)-(0,40)
    expect(pl.pts[0][0]).toBeCloseTo(0, 6)
    expect(pl.pts[0][1]).toBeCloseTo(20, 6)
    expect(pl.pts[1][0]).toBeCloseTo(0, 6)
    expect(pl.pts[1][1]).toBeCloseTo(40, 6)
  })

  it('双负缩放（sx=-1,sy=-1）块中的 ARC 角度平移 π 后仍是圆弧不丢失', () => {
    const dxf = `0
SECTION
2
BLOCKS
0
BLOCK
2
B
10
0
20
0
0
ARC
8
0
10
0
20
0
40
10
50
0
51
90
0
ENDBLK
0
ENDSEC
0
SECTION
2
ENTITIES
0
INSERT
2
B
10
100
20
50
41
-1
42
-1
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const arc = res.entities?.[0]
    expect(arc?.kind).toBe('arc')
    if (arc?.kind !== 'arc') return
    // 双负缩放行列式>0：圆心经矩阵变换 (0,0)→(100,50)，半径 10，角度 +π
    expect(arc.cx).toBeCloseTo(100, 6)
    expect(arc.cy).toBeCloseTo(50, 6)
    expect(arc.r).toBeCloseTo(10, 6)
    expect(arc.startAngle).toBeCloseTo(Math.PI, 6)
    expect(arc.endAngle).toBeCloseTo(Math.PI + Math.PI / 2, 6)
  })

  it('块自引用（循环引用）不导致死循环', () => {
    const dxf = `0
SECTION
2
BLOCKS
0
BLOCK
2
SELF
10
0
20
0
0
LINE
8
0
10
0
20
0
11
5
21
0
0
INSERT
2
SELF
10
10
20
0
0
ENDBLK
0
ENDSEC
0
SECTION
2
ENTITIES
0
INSERT
2
SELF
10
0
20
0
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    // 自引用被跳过：只有块内自身那条 LINE 展开（不无限递归）
    expect(res.entityTotal).toBe(1)
  })

  it('HATCH 种子点（code 98 之后）不再混入边界路径', () => {
    const dxf = `0
SECTION
2
ENTITIES
0
HATCH
8
0
10
0
20
0
30
0
210
0
220
0
230
1
2
SOLID
70
1
71
0
91
1
92
3
93
2
72
0
73
1
10
0
20
0
10
100
20
0
10
100
20
100
98
2
10
50
20
50
10
60
20
60
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const pl = res.entities?.[0]
    if (pl?.kind !== 'polyline') return
    // 只有 3 个边界点，种子点 (50,50)/(60,60) 不得出现
    expect(pl.pts.length).toBe(3)
    expect(pl.pts.every(([x, y]) => (x === 0 || x === 100) && (y === 0 || y === 100))).toBe(true)
  })

  it('ELLIPSE 部分椭圆（ea<sa 跨圈）closed=false，整椭圆 closed=true', () => {
    const build = (sa: string, ea: string): string => `0
SECTION
2
ENTITIES
0
ELLIPSE
8
0
10
0
20
0
11
100
21
0
40
0.5
41
${sa}
42
${ea}
0
ENDSEC
0
EOF
`
    // 整椭圆 0 → 2π
    {
      const res = parseDxfPreview(build('0', '6.283185307179586'))
      expect(res.ok).toBe(true)
      if (!res.ok) return
      const pl = res.entities?.[0]
      expect(pl?.kind).toBe('polyline')
      if (pl?.kind !== 'polyline') return
      expect(pl.closed).toBe(true)
    }
    // ea<sa（如 1.5π → 0.5π 表示跨圈弧）时终角补 2π，且为开放折线
    {
      const res = parseDxfPreview(build('4.71238898038469', '1.5707963267948966'))
      expect(res.ok).toBe(true)
      if (!res.ok) return
      const pl = res.entities?.[0]
      if (pl?.kind !== 'polyline') return
      expect(pl.closed).toBe(false)
      // 起点 t=1.5π：(0,-50)；终点 t=0.5π+2π：(0,50)
      expect(pl.pts[0][0]).toBeCloseTo(0, 6)
      expect(pl.pts[0][1]).toBeCloseTo(-50, 6)
      expect(pl.pts[pl.pts.length - 1][0]).toBeCloseTo(0, 6)
      expect(pl.pts[pl.pts.length - 1][1]).toBeCloseTo(50, 6)
    }
  })

  it('剪切矩阵（|sx|==|sy| 但列不正交）中 CIRCLE/ARC 降级为折线不被误画成正圆', () => {
    // 外层 INSERT 非等比缩放 (2,1) + 内层 INSERT 旋转 45°：
    // 合成矩阵列范数相等（|scaleX|==|scaleY|）但 ac+bd≠0（剪切），圆会被剪切成椭圆
    const dxf = `0
SECTION
2
BLOCKS
0
BLOCK
2
INNER
10
0
20
0
0
CIRCLE
8
0
10
0
20
0
40
10
0
ARC
8
0
10
0
20
0
40
10
50
0
51
90
0
ENDBLK
0
BLOCK
2
OUTER
10
0
20
0
0
INSERT
2
INNER
10
0
20
0
41
1
42
1
50
45
0
ENDBLK
0
ENDSEC
0
SECTION
2
ENTITIES
0
INSERT
2
OUTER
10
0
20
0
41
2
42
1
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const entities = res.entities ?? []
    const pl = entities.filter((e) => e.kind === 'polyline')
    const circles = entities.filter((e) => e.kind === 'circle')
    const arcs = entities.filter((e) => e.kind === 'arc')
    // 圆与弧均被剪切成折线，不保留 circle/arc 图元
    expect(circles.length).toBe(0)
    expect(arcs.length).toBe(0)
    expect(pl.length).toBe(2)
    // 折线点间距离有差异（剪切后不是正圆）：采样到不同半径
    const circlePl = pl.find((e) => e.kind === 'polyline' && e.closed && e.pts.length > 20)
    expect(circlePl).toBeDefined()
    if (circlePl?.kind !== 'polyline') return
    const radii = circlePl.pts.map(([x, y]) => Math.hypot(x, y))
    expect(Math.max(...radii) - Math.min(...radii)).toBeGreaterThan(2)
  })

  it('ELLIPSE 单侧角度非有限时重置为整圆 closed=true', () => {
    const build = (sa: string | null, ea: string | null): string => `0
SECTION
2
ENTITIES
0
ELLIPSE
8
0
10
0
20
0
11
100
21
0
40
0.5
${sa === null ? '' : `41\n${sa}\n`}${ea === null ? '' : `42\n${ea}\n`}0
ENDSEC
0
EOF
`
    // 42（ea）非有限：应重置 sa=0, ea=2π 整圆
    {
      const res = parseDxfPreview(build('0.7853981633974483', 'NaN'))
      expect(res.ok).toBe(true)
      if (!res.ok) return
      const pl = res.entities?.[0]
      expect(pl?.kind).toBe('polyline')
      if (pl?.kind !== 'polyline') return
      expect(pl.closed).toBe(true)
      // 整圆：起点 t=0 → (100,0)
      expect(pl.pts[0][0]).toBeCloseTo(100, 6)
      expect(pl.pts[0][1]).toBeCloseTo(0, 6)
    }
    // 只有 41（sa）非有限：同样重置整圆
    {
      const res = parseDxfPreview(build('NaN', '1.5707963267948966'))
      expect(res.ok).toBe(true)
      if (!res.ok) return
      const pl = res.entities?.[0]
      expect(pl?.kind).toBe('polyline')
      if (pl?.kind !== 'polyline') return
      expect(pl.closed).toBe(true)
      expect(pl.pts[0][0]).toBeCloseTo(100, 6)
    }
  })

  it('HATCH 边列表路径：弧边圆心（10/20）不混入边界点列，线段顶点正常', () => {
    // 一条边列表路径：线段边 (0,0)-(100,0) + 弧边（圆心 (50,0) 半径 50，0°→180°，圆心码 10/20 在边内）
    const dxf = `0
SECTION
2
ENTITIES
0
HATCH
8
0
10
0
20
0
30
0
210
0
220
0
230
1
2
SOLID
70
1
71
0
91
1
92
1
93
2
72
1
10
0
20
0
11
100
21
0
72
2
10
50
20
0
40
50
50
0
51
180
0
73
1
98
1
10
50
20
50
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const pl = res.entities?.[0]
    expect(pl?.kind).toBe('polyline')
    if (pl?.kind !== 'polyline') return
    // 弧边圆心 (50,0) 不能出现在点列中作为"顶点"（若无区分会被推入）
    // 线段边贡献 2 个顶点；弧边贡献离散点列（不包含圆心）
    const hasCenter = pl.pts.some(([x, y]) => x === 50 && y === 0)
    // 弧从 (100,0) 到 (0,0) 半圆，离散点都在 y>0 或端点，圆心 (50,0) 恰好也在线段端点集之外但
    // 弧离散不产生 (50,0)（半圆中点在 (50,50)）——只有把圆心当顶点混入时才会出现
    // 注意线段边顶点不含 (50,0)，因此 hasCenter 为 false
    expect(hasCenter).toBe(false)
    // 至少包含线段端点 (0,0) 与 (100,0) 以及弧离散点 (50,50)
    expect(pl.pts.some(([x, y]) => x === 0 && y === 0)).toBe(true)
    expect(pl.pts.some(([x, y]) => x === 100 && y === 0)).toBe(true)
    const arcMid = pl.pts.some(([x, y]) => Math.abs(x - 50) < 3 && Math.abs(y - 50) < 3)
    expect(arcMid).toBe(true)
  })

  it('HATCH pathType bit 2（92=2）是多段线边界路径，应产出折线且用 10/20 顶点与 42 bulge 弧段', () => {
    const dxf = `0
SECTION
2
ENTITIES
0
HATCH
8
HATCH_LAYER
62
1
10
0
20
0
30
0
210
0
220
0
230
1
2
SOLID
70
1
71
0
91
1
92
2
72
1
73
1
10
0
20
0
42
1
10
100
20
0
10
100
20
100
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.entityTotal).toBe(1)
    const pl = res.entities?.[0]
    if (pl?.kind !== 'polyline') return
    expect(pl.layer).toBe('HATCH_LAYER')
    expect(pl.color).toBeTruthy()
    // 3 个顶点，第一段 bulge=1 离散成 16 点弧段（含端点），其余两段各 1 点
    expect(pl.pts.length).toBe(19)
    expect(pl.pts[0]).toEqual([0, 0])
    expect(pl.pts[pl.pts.length - 2]).toEqual([100, 100])
    expect(pl.pts[pl.pts.length - 1]).toEqual([0, 0]) // 73=1 闭合回起点
    // bulge 弧段按半径 50 向 -y 方向凸起（bulge 为正时离散方向由弦向量决定）
    const arcMid = pl.pts.some(([x, y]) => Math.abs(x - 50) < 3 && Math.abs(y + 50) < 3)
    expect(arcMid).toBe(true)
  })

  it('HATCH 边列表中非 1/2 的 72 边类型不支持时丢弃该路径', () => {
    const dxf = `0
SECTION
2
ENTITIES
0
HATCH
8
0
10
0
20
0
30
0
210
0
220
0
230
1
2
SOLID
70
1
71
0
91
1
92
1
72
3
10
0
20
0
11
10
21
10
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(false)
  })
})

describe('parseDxfPreview（外部参照 / 图幅识别）', () => {
  it('BLOCK 标记为外部参照时在结果里显式列出', () => {
    const dxf = `0
SECTION
2
BLOCKS
0
BLOCK
2
XREF_A
70
4
10
0
20
0
0
ENDBLK
0
ENDSEC
0
SECTION
2
ENTITIES
0
LINE
8
0
10
0
20
0
11
10
21
10
0
INSERT
8
0
2
XREF_A
10
0
20
0
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.xrefs).toEqual(['XREF_A'])
  })

  it('外部参照按相对路径加载并套用 INSERT 变换', () => {
    const main = `0
SECTION
2
BLOCKS
0
BLOCK
2
XREF_A
70
4
1
xref.dxf
10
0
20
0
0
ENDBLK
0
ENDSEC
0
SECTION
2
ENTITIES
0
INSERT
8
0
2
XREF_A
10
100
20
100
41
1
42
1
0
ENDSEC
0
EOF
`
    const ref = `0
SECTION
2
ENTITIES
0
LINE
8
0
10
0
20
0
11
10
21
0
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(main, {
      resolveXref: localXrefResolver('.', (abs) => (abs.endsWith('xref.dxf') ? ref : null))
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.xrefs).toEqual(['XREF_A'])
    expect(res.xrefsLoaded).toEqual(['XREF_A'])
    expect(res.xrefsMissing ?? []).toEqual([])
    const pl = res.entities?.find((e) => e.kind === 'polyline')
    expect(pl?.kind).toBe('polyline')
    if (pl?.kind === 'polyline') {
      expect(pl.pts[0]).toEqual([100, 100])
      expect(pl.pts[1]).toEqual([110, 100])
    }
  })

  it('外部参照单位与主图不同时按 INSUNITS 比例换算', () => {
    const main = `0
SECTION
2
HEADER
9
$INSUNITS
70
4
0
ENDSEC
0
SECTION
2
BLOCKS
0
BLOCK
2
XREF_M
70
4
1
meter.dxf
10
0
20
0
0
ENDBLK
0
ENDSEC
0
SECTION
2
ENTITIES
0
INSERT
8
0
2
XREF_M
10
100
20
100
41
1
42
1
0
ENDSEC
0
EOF
`
    // 参照文件按米建模：10m 的线在主图（毫米）里应变成 10000mm
    const refMeters = `0
SECTION
2
HEADER
9
$INSUNITS
70
6
0
ENDSEC
0
SECTION
2
ENTITIES
0
LINE
8
0
10
0
20
0
11
10
21
0
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(main, {
      resolveXref: localXrefResolver('.', (abs) => (abs.endsWith('meter.dxf') ? refMeters : null))
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const pl = res.entities?.find((e) => e.kind === 'polyline')
    expect(pl?.kind).toBe('polyline')
    if (pl?.kind === 'polyline') {
      expect(pl.pts[0]).toEqual([100, 100])
      expect(pl.pts[1]).toEqual([10100, 100])
    }
  })

  it('参照文件未声明 INSUNITS 时不按默认毫米缩放', () => {
    const main = `0
SECTION
2
HEADER
9
$INSUNITS
70
4
0
ENDSEC
0
SECTION
2
BLOCKS
0
BLOCK
2
XREF_N
70
4
1
nounit.dxf
10
0
20
0
0
ENDBLK
0
ENDSEC
0
SECTION
2
ENTITIES
0
INSERT
8
0
2
XREF_N
10
100
20
100
41
1
42
1
0
ENDSEC
0
EOF
`
    const refNoUnit = `0
SECTION
2
ENTITIES
0
LINE
8
0
10
0
20
0
11
10
21
0
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(main, {
      resolveXref: localXrefResolver('.', (abs) => (abs.endsWith('nounit.dxf') ? refNoUnit : null))
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const pl = res.entities?.find((e) => e.kind === 'polyline')
    if (pl?.kind === 'polyline') {
      expect(pl.pts[1]).toEqual([110, 100])
    }
  })

  it('外部参照文件缺失时列入 xrefsMissing', () => {
    const main = `0
SECTION
2
BLOCKS
0
BLOCK
2
XREF_A
70
4
1
missing.dxf
10
0
20
0
0
ENDBLK
0
ENDSEC
0
SECTION
2
ENTITIES
0
LINE
8
0
10
0
20
0
11
10
21
10
0
INSERT
8
0
2
XREF_A
10
0
20
0
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(main, { resolveXref: () => null })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.xrefsMissing).toEqual(['XREF_A'])
    expect(res.xrefsLoaded ?? []).toEqual([])
  })

  it('localXrefResolver 拒绝 .. 与绝对路径，只放行同目录树或已授权工作区内的 DXF', () => {
    const resolver = localXrefResolver('C:/work', (abs) => abs)
    expect(resolver('../secret.dxf')).toBeNull()
    expect(resolver('C:/secret.dxf')).toBeNull()
    expect(resolver('sub/x.dwg')).toBeNull()
    expect(resolver('sub/x.dxf')).not.toBeNull()
    // 工作区内的 ../ 引用（项目根下的 xrefs 目录）应放行
    const scoped = localXrefResolver('C:/work/proj/cad', (abs) => abs, ['C:/work/proj'])
    expect(scoped('../xrefs/a.dxf')).not.toBeNull()
    expect(scoped('../../outside/a.dxf')).toBeNull()
  })

  it('INSERT 引用未定义块时列入 unresolvedBlocks，而不是静默少画', () => {
    const dxf = `0
SECTION
2
ENTITIES
0
LINE
8
0
10
0
20
0
11
10
21
10
0
INSERT
8
0
2
MISSING_BLOCK
10
0
20
0
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.unresolvedBlocks).toEqual(['MISSING_BLOCK'])
  })

  it('图框图层上的闭合多段线被识别为图幅', () => {
    const dxf = `0
SECTION
2
ENTITIES
0
LWPOLYLINE
8
图框
90
4
70
1
10
0
20
0
10
1000
20
0
10
1000
20
1000
10
0
20
1000
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.frames).toHaveLength(1)
    expect(res.frames?.[0]).toMatchObject({ name: '图框', minX: 0, minY: 0, maxX: 1000, maxY: 1000 })
  })

  it('普通图层上的闭合多段线不会被误判成图幅', () => {
    const dxf = `0
SECTION
2
ENTITIES
0
LWPOLYLINE
8
0
90
4
70
1
10
0
20
0
10
1000
20
0
10
1000
20
1000
10
0
20
1000
0
ENDSEC
0
EOF
`
    const res = parseDxfPreview(dxf)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.frames).toBeUndefined()
  })
})
