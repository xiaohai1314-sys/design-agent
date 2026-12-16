import { describe, expect, it } from 'vitest'
import {
  IMAGE_TASK_ROUTES,
  preferredImageTool,
  resolveImageTaskRoute
} from '../src/runtime/imageRouting'

describe('IMAGE_TASK_ROUTES 静态一致性', () => {
  it('featureCode 与标题都唯一', () => {
    const codes = IMAGE_TASK_ROUTES.map((r) => r.featureCode)
    const titles = IMAGE_TASK_ROUTES.map((r) => r.title)
    expect(new Set(codes).size).toBe(codes.length)
    expect(new Set(titles).size).toBe(titles.length)
  })

  it('tool 取值合法；preferRole 与 tool 匹配或为 structure（结构强相关任务）', () => {
    for (const r of IMAGE_TASK_ROUTES) {
      expect(['generate', 'edit', 'either']).toContain(r.tool)
      if (r.preferRole) {
        // structure 角色可服务 generate 与 edit 两类结构强相关任务（平立剖转效果图/精准渲染/填彩）
        expect(['generate', 'edit', 'structure']).toContain(r.preferRole)
        if (r.preferRole !== 'structure') expect(r.preferRole).toBe(r.tool)
        expect(r.tool).not.toBe('either')
      }
    }
    // 结构强相关任务必须声明 structure，防止后续改动把角色退回普通 generate/edit
    const structural = IMAGE_TASK_ROUTES.filter((r) => ['B2.4', 'B4.3', 'B4.8'].includes(r.featureCode))
    expect(structural).toHaveLength(3)
    for (const r of structural) expect(r.preferRole).toBe('structure')
  })

  it('需要用户底图的渲染/布局卡片走图生图路由，不误标为文生图', () => {
    for (const code of ['B2.2', 'B2.5', 'B2.7']) {
      const route = resolveImageTaskRoute({ featureCode: code })
      expect(route?.tool, code).toBe('edit')
      expect(route?.preferRole, code).toBe('edit')
    }
    const precise = resolveImageTaskRoute({ featureCode: 'B4.3' })
    expect(precise?.tool).toBe('edit')
    expect(precise?.preferRole).toBe('structure')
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

  it('preferredImageTool 按路由 tool 映射到具体工具名', () => {
    expect(preferredImageTool(resolveImageTaskRoute({ featureCode: 'B2.7' }))).toBe(
      'edit_image_with_ref'
    )
    expect(preferredImageTool(resolveImageTaskRoute({ featureCode: 'B4.1' }))).toBe(
      'generate_image'
    )
    expect(preferredImageTool(resolveImageTaskRoute({ featureCode: 'B4.6' }))).toBeNull()
    expect(preferredImageTool(undefined)).toBeNull()
  })
})
