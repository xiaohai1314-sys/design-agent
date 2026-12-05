import { describe, expect, it } from 'vitest'
import {
  VIEWPORT_CAPTURE_HOSTS,
  buildViewportCaptureTaskText
} from '../src/renderer/src/viewportCapture'

describe('viewportCapture · 视口截取任务文本', () => {
  it('三宿主齐备、写明前置条件并声明连接器名', () => {
    expect(VIEWPORT_CAPTURE_HOSTS.map((h) => h.id)).toEqual(['blender', 'sketchup', 'multicad'])
    for (const h of VIEWPORT_CAPTURE_HOSTS) {
      expect(h.requirement).toContain('连接器')
      expect(h.connectorName).toBe(h.id === 'multicad' ? 'multicad' : h.id)
    }
  })

  it('Blender 文本指定视口截图工具并要求 deliver', () => {
    const t = buildViewportCaptureTaskText('blender')
    expect(t).toContain('get_viewport_screenshot')
    expect(t).toContain('deliver')
  })

  it('SketchUp 文本走 eval_ruby + write_image', () => {
    const t = buildViewportCaptureTaskText('sketchup')
    expect(t).toContain('sketchup__eval_ruby')
    expect(t).toContain('write_image')
    expect(t).toContain('deliver')
  })

  it('multicad 文本走 manage_session 的 screenshot/export_view', () => {
    const t = buildViewportCaptureTaskText('multicad')
    expect(t).toContain('manage_session')
    expect(t).toContain('screenshot')
    expect(t).toContain('deliver')
  })

  it('三家都明确禁止桌面/全屏截图冒充，失败须如实说明', () => {
    for (const id of ['blender', 'sketchup', 'multicad'] as const) {
      const t = buildViewportCaptureTaskText(id)
      expect(t).toContain('禁止使用桌面截图')
      expect(t).toContain('不要交付替代图片')
    }
  })
})
