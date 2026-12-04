import { describe, expect, it } from 'vitest'
import { IMAGE_TASK_ROUTES, resolveImageTaskRoute } from '../src/runtime/imageRouting'

describe('IMAGE_TASK_ROUTES 静态一致性', () => {
  it('featureCode 与标题都唯一', () => {
    const codes = IMAGE_TASK_ROUTES.map((r) => r.featureCode)
    const titles = IMAGE_TASK_ROUTES.map((r) => r.title)
    expect(new Set(codes).size).toBe(codes.length)
    expect(new Set(titles).size).toBe(titles.length)
  })

  it('tool 取值合法；preferRole 与 tool 匹配（generate↔generate / edit↔edit，either 无偏好）', () => {
    for (const r of IMAGE_TASK_ROUTES) {
      expect(['generate', 'edit', 'either']).toContain(r.tool)
      if (r.preferRole) {
        expect(r.preferRole).toBe(r.tool)
      }
    }
  })
})

describe('resolveImageTaskRoute', () => {
  it('featureCode 精确命中', () => {
    expect(resolveImageTaskRoute({ featureCode: 'B4.3' })?.title).toBe('精准渲染')
    expect(resolveImageTaskRoute({ featureCode: 'B2.6' })?.tool).toBe('edit')
  })

  it('无 featureCode 时按标题兜底（旧会话恢复轮）', () => {
    expect(resolveImageTaskRoute({ toolTitle: '平立剖填彩' })?.featureCode).toBe('B4.8')
  })

  it('featureCode 优先于标题', () => {
    // 两个都给且互相矛盾时以 code 为准
    expect(resolveImageTaskRoute({ featureCode: 'B4.3', toolTitle: '平面布局' })?.featureCode).toBe('B4.3')
  })

  it('未命中（目录外任务/空白）返回 undefined，走默认降级链', () => {
    expect(resolveImageTaskRoute({ featureCode: 'B6.4' })).toBeUndefined()
    expect(resolveImageTaskRoute({ toolTitle: '材料清单' })).toBeUndefined()
    expect(resolveImageTaskRoute({})).toBeUndefined()
    expect(resolveImageTaskRoute({ featureCode: '  ' })).toBeUndefined()
  })

  it('前后空白被 trim 后仍能命中', () => {
    expect(resolveImageTaskRoute({ featureCode: ' B4.1 ' })?.title).toBe('概念意象图制作')
    expect(resolveImageTaskRoute({ toolTitle: ' 更换氛围 ' })?.featureCode).toBe('B4.7')
  })
})
