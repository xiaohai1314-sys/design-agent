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
})
