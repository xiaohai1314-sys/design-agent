import { describe, expect, it } from 'vitest'
import { parseDxfPreview } from '../src/main/cadParse'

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
    // 镜像块里的弧应被展开成 polyline 点列（而不是带 startAngle 的 arc）
    const kinds = res.entities?.map((e) => e.kind) ?? []
    expect(kinds).not.toContain('arc')
    const pl = res.entities?.[0]
    if (pl?.kind !== 'polyline') return
    // 镜像 sx=-1：弧采样点 x 全部翻转到负半边
    expect(pl.pts.every(([x]) => x <= 0)).toBe(true)
    // 起点仍在 y≈0（角度 0 的采样点 (100,0) → (-100,0)）
    expect(pl.pts[0][1]).toBeCloseTo(0, 5)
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
})
