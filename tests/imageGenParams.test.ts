import { describe, expect, it } from 'vitest'
import {
  applyImageGenParams,
  extractImageGenParams,
  hasImageGenParams,
  stripImageGenParams
} from '../src/renderer/src/imageGenParams'
import { applyVideoSegment, stripVideoSegment } from '../src/renderer/src/videoPrompt'

describe('imageGenParams · 出图参数段', () => {
  it('apply/strip 幂等且不伤正文', () => {
    const t = applyImageGenParams('海边日落，镜头缓推', {
      size: '1536x1024',
      count: 2,
      seed: 42,
      negative: '模糊、变形'
    })
    expect(hasImageGenParams(t)).toBe(true)
    expect(t).toContain('画幅 1536x1024')
    expect(t).toContain('张数 2')
    expect(t).toContain('Seed 42')
    expect(t).toContain('负向词：模糊、变形')
    expect(applyImageGenParams(t, extractImageGenParams(t))).toBe(t)
    expect(stripImageGenParams(t)).toBe('海边日落，镜头缓推')
  })

  it('extract 从段落读回结构化参数（面板回显用）', () => {
    const t = applyImageGenParams('正文', { size: '1024x1024', count: 3, seed: -7, negative: '过曝' })
    const sel = extractImageGenParams(t)
    expect(sel.size).toBe('1024x1024')
    expect(sel.count).toBe(3)
    expect(sel.seed).toBe(-7)
    expect(sel.negative).toBe('过曝')
  })

  it('空选择等同关闭：不留下空段', () => {
    const t = applyImageGenParams('正文', { count: 1 })
    expect(t).toBe('正文')
    expect(hasImageGenParams(t)).toBe(false)
  })

  it('与视频段共存互不误删', () => {
    const withVideo = applyVideoSegment('木屋')
    const both = applyImageGenParams(withVideo, { size: '1024x1024' })
    expect(both).toContain('「视频生成」')
    expect(both).toContain('「出图参数」')
    expect(stripVideoSegment(both)).toContain('「出图参数」')
    expect(stripImageGenParams(both)).toContain('「视频生成」')
  })

  it('重绘强度：写入两位小数并可读回', () => {
    const t = applyImageGenParams('局部改地毯', { strength: 0.45 })
    expect(t).toContain('重绘强度 0.45')
    expect(extractImageGenParams(t).strength).toBe(0.45)
    // 越界值夹取到 [0,1]
    expect(extractImageGenParams(applyImageGenParams('x', { strength: 1.7 })).strength).toBe(1)
  })
})
