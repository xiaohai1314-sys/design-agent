import { describe, expect, it } from 'vitest'
import { isClashReportPath, resolveClashGlbPath } from '../src/shared/clashReport'

describe('碰撞检查报告路径工具', () => {
  it('识别默认碰撞报告文件名（兼容 Windows 分隔符）', () => {
    expect(isClashReportPath('.design-agent/report/clash-check.json')).toBe(true)
    expect(isClashReportPath('C:\\proj\\.design-agent\\report\\CLASH-CHECK.JSON')).toBe(true)
    expect(isClashReportPath('.design-agent/report/clash-model.glb')).toBe(false)
    expect(isClashReportPath('clash-check.md')).toBe(false)
  })

  it('优先使用报告记录的 glb 路径', () => {
    expect(
      resolveClashGlbPath('C:\\proj\\.design-agent\\report\\clash-check.json', {
        glb: 'C:\\proj\\out\\mep.glb'
      })
    ).toBe('C:\\proj\\out\\mep.glb')
  })

  it('未记录 glb 时回退到报告同目录 clash-model.glb', () => {
    expect(resolveClashGlbPath('C:\\proj\\.design-agent\\report\\clash-check.json')).toBe(
      'C:\\proj\\.design-agent\\report\\clash-model.glb'
    )
    expect(resolveClashGlbPath('/proj/.design-agent/report/clash-check.json', { glb: '  ' })).toBe(
      '/proj/.design-agent/report/clash-model.glb'
    )
    expect(resolveClashGlbPath('clash-check.json')).toBe('clash-model.glb')
  })
})
