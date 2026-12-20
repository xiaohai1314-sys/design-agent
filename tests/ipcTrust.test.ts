import { describe, expect, it } from 'vitest'
import { pathToFileURL } from 'node:url'
import {
  buildTrustedRendererConfig,
  isTrustedIpcSender,
  isTrustedRendererUrl
} from '../src/shared/ipcTrust'

const RENDERER_FILE = pathToFileURL('F:/design-agengt/out/renderer/index.html').href

describe('isTrustedRendererUrl', () => {
  it('开发模式只信任 dev server 同源页面', () => {
    const config = { devServerUrl: 'http://localhost:5173/' }
    expect(isTrustedRendererUrl('http://localhost:5173/', config)).toBe(true)
    expect(isTrustedRendererUrl('http://localhost:5173/?eyedropper=1', config)).toBe(true)
    expect(isTrustedRendererUrl('http://localhost:5174/', config)).toBe(false)
    expect(isTrustedRendererUrl('https://evil.example.com/', config)).toBe(false)
    expect(isTrustedRendererUrl('file:///F:/design-agengt/out/renderer/index.html', config)).toBe(false)
  })

  it('生产模式只信任打包后的 renderer/index.html（忽略 query 与大小写差异）', () => {
    const config = { rendererFileUrl: RENDERER_FILE }
    expect(isTrustedRendererUrl(RENDERER_FILE, config)).toBe(true)
    expect(isTrustedRendererUrl(`${RENDERER_FILE}?taskWindow=task-1`, config)).toBe(true)
    expect(isTrustedRendererUrl(RENDERER_FILE.toUpperCase(), config)).toBe(
      process.platform === 'win32'
    )
    expect(isTrustedRendererUrl('file:///C:/Windows/System32/evil.html', config)).toBe(false)
    expect(isTrustedRendererUrl('https://evil.example.com/', config)).toBe(false)
    // 远端 SMB/UNC 形式：pathname 相同但 hostname 不同，必须拒绝
    expect(
      isTrustedRendererUrl(
        'file://evil.com/F:/design-agengt/out/renderer/index.html',
        config
      )
    ).toBe(false)
    expect(
      isTrustedRendererUrl(
        'file://evil.com/F:/design-agengt/out/renderer/index.html?taskWindow=1',
        config
      )
    ).toBe(false)
  })

  it('空值、非法 URL 与 about:blank 一律拒绝', () => {
    const config = { devServerUrl: 'http://localhost:5173/', rendererFileUrl: RENDERER_FILE }
    expect(isTrustedRendererUrl(null, config)).toBe(false)
    expect(isTrustedRendererUrl(undefined, config)).toBe(false)
    expect(isTrustedRendererUrl('', config)).toBe(false)
    expect(isTrustedRendererUrl('about:blank', config)).toBe(false)
    expect(isTrustedRendererUrl('not a url', config)).toBe(false)
  })
})

describe('buildTrustedRendererConfig / isTrustedIpcSender', () => {
  it('开发且有 dev URL 时只配 devServerUrl；打包后只配 rendererFileUrl', () => {
    expect(
      buildTrustedRendererConfig({
        packaged: false,
        devServerUrl: 'http://localhost:5173',
        rendererHtmlPath: 'F:/app/out/renderer/index.html'
      })
    ).toEqual({ devServerUrl: 'http://localhost:5173' })

    const prod = buildTrustedRendererConfig({
      packaged: true,
      devServerUrl: 'http://localhost:5173',
      rendererHtmlPath: 'F:/app/out/renderer/index.html'
    })
    expect(prod.devServerUrl).toBeUndefined()
    expect(prod.rendererFileUrl).toContain('renderer/index.html')
  })

  it('senderFrame 缺失或来源不可信时拒绝', () => {
    const config = { rendererFileUrl: RENDERER_FILE }
    expect(isTrustedIpcSender({ senderFrame: { url: RENDERER_FILE } }, config)).toBe(true)
    expect(isTrustedIpcSender({ senderFrame: null }, config)).toBe(false)
    expect(isTrustedIpcSender(null, config)).toBe(false)
    expect(isTrustedIpcSender({ senderFrame: { url: 'https://evil.example.com' } }, config)).toBe(false)
  })
})
