import { describe, expect, it } from 'vitest'
import {
  buildPreviewHeaders,
  normalizePreviewRoot,
  parsePreviewPath,
  previewHostForRoot,
  previewUrlFor
} from '../src/shared/previewOrigin'
import { isPathWithinRoot } from '../src/shared/workspacePaths'

describe('previewOrigin 分源', () => {
  it('同一预览 root 的文件共享一个 host，不同 root host 不同', () => {
    const root = 'C:/work/project-a'
    const a = previewUrlFor(`${root}/index.html`, root)
    const a2 = previewUrlFor(`${root}/assets/style.css`, root)
    const b = previewUrlFor('C:/work/project-b/index.html', 'C:/work/project-b')
    expect(new URL(a).host).toBe(new URL(a2).host)
    expect(new URL(a).host).not.toBe(new URL(b).host)
    expect(new URL(a).host).toMatch(/^d[0-9a-f]{12}$/)
  })

  it('Windows 大小写与分隔符差异不影响 host', () => {
    expect(previewHostForRoot('C:\\Work\\Project\\')).toBe(previewHostForRoot('c:/work/project'))
    expect(normalizePreviewRoot('C:\\Work\\Project\\')).toBe('c:/work/project')
  })

  it('URL 可解析回 root 与 file，特殊字符不破坏结构', () => {
    const p = 'C:/work/a#b/报 告?.html'
    const u = new URL(previewUrlFor(p, 'C:/work/a#b'))
    const parsed = parsePreviewPath(u.pathname)
    expect(parsed).not.toBeNull()
    expect(parsed!.root).toBe('c:/work/a#b')
    expect(parsed!.file).toBe(p)
    expect(isPathWithinRoot(parsed!.root, parsed!.file)).toBe(true)
  })

  it('跨 root 的路径被 isPathWithinRoot 拒绝', () => {
    // 构造一个「root A 的 host + 指向 root B 的文件」的越权 URL
    const file = 'C:/work/project-b/secret.html'
    const rootA = 'C:/work/project-a'
    const encodedRoot = encodeURIComponent(rootA)
    const encodedFile = encodeURI(file)
    const u = new URL(
      `agent-preview://${previewHostForRoot(rootA)}/__root__/${encodedRoot}/${encodedFile}`
    )
    const parsed = parsePreviewPath(u.pathname)!
    expect(u.host).toBe(previewHostForRoot(parsed.root))
    expect(isPathWithinRoot(parsed.root, parsed.file)).toBe(false)
  })

  it('传入的 rootDir 不包含文件时回退到文件父目录，避免跨目录预览 403', () => {
    // 右侧文件树当前目录是子目录（如 renders/），预览目标却是父目录的交付物
    const file = 'C:/work/project/report.html'
    const staleBrowseDir = 'C:/work/project/renders'
    const u = new URL(previewUrlFor(file, staleBrowseDir))
    const parsed = parsePreviewPath(u.pathname)!
    expect(parsed.root).toBe('c:/work/project')
    expect(isPathWithinRoot(parsed.root, parsed.file)).toBe(true)
  })

  it('格式不对的 pathname 返回 null', () => {
    expect(parsePreviewPath('/C:/foo.html')).toBeNull()
    expect(parsePreviewPath('/__root__/')).toBeNull()
  })

  it('仅本应用渲染源下的 GLB/GLTF 输出 CORS 头，HTML 与第三方源不放开', () => {
    expect(buildPreviewHeaders('model/gltf-binary', 'http://localhost:5173')['access-control-allow-origin']).toBe(
      'http://localhost:5173'
    )
    expect(buildPreviewHeaders('model/gltf-binary', 'null')['access-control-allow-origin']).toBe('null')
    expect(buildPreviewHeaders('model/gltf-binary', 'file://')['access-control-allow-origin']).toBe('file://')
    expect(buildPreviewHeaders('model/gltf-binary', 'https://evil.example')['access-control-allow-origin']).toBeUndefined()
    expect(buildPreviewHeaders('text/html; charset=utf-8', 'http://localhost:5173')['access-control-allow-origin']).toBeUndefined()
  })
})
