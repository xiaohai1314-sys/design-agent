import { describe, expect, it, vi } from 'vitest'
import { anchoredPopoverStyle } from '../src/renderer/src/components/PromptTemplatePicker'

const anchor = (rect: Partial<DOMRect>): DOMRect =>
  ({ left: 100, top: 100, bottom: 130, right: 300, width: 200, height: 30, x: 100, y: 100, ...rect }) as DOMRect

describe('anchoredPopoverStyle 弹层夹在视口内', () => {
  it('下方空间充足时向下展开', () => {
    vi.stubGlobal('window', { innerWidth: 1400, innerHeight: 1000 })
    const s = anchoredPopoverStyle(anchor({ left: 500, top: 100, bottom: 130 }), 520, 430)
    expect(s.position).toBe('fixed')
    expect(s.top).toBe(136)
    vi.unstubAllGlobals()
  })

  it('下方空间不足时向上展开，底部不越过锚点', () => {
    vi.stubGlobal('window', { innerWidth: 1400, innerHeight: 800 })
    const s = anchoredPopoverStyle(anchor({ left: 500, top: 700, bottom: 730 }), 560, 520)
    expect(typeof s.top).toBe('number')
    expect(typeof s.maxHeight).toBe('number')
    expect((s.top as number) + (s.maxHeight as number)).toBeLessThanOrEqual(700)
    vi.unstubAllGlobals()
  })

  it('上下都不足时贴顶显示并受 maxHeight 约束', () => {
    vi.stubGlobal('window', { innerWidth: 900, innerHeight: 260 })
    const s = anchoredPopoverStyle(anchor({ left: 100, top: 140, bottom: 170 }), 560, 520)
    expect(s.top).toBe(8)
    expect(s.width).toBe(560)
    expect(s.maxHeight).toBe(126)
    vi.unstubAllGlobals()
  })

  it('窗口很窄时弹层宽度收缩，不横向溢出', () => {
    vi.stubGlobal('window', { innerWidth: 400, innerHeight: 900 })
    const s = anchoredPopoverStyle(anchor({ left: 300, top: 100, bottom: 130 }), 560, 430)
    expect(s.left).toBe(8)
    expect(s.width).toBe(384)
    vi.unstubAllGlobals()
  })
})
