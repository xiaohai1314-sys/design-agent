import { describe, expect, it } from 'vitest'
import {
  CLIP_DEFAULT_BASE,
  CLIP_HF_MIRROR_BASE,
  CLIP_MODEL_FILES,
  CLIP_MODEL_ID,
  CLIP_MODEL_TOTAL_BYTES,
  CLIP_VECTOR_DIM,
  clipDownloadUrl,
  resolveClipMirrorBase
} from '../src/shared/clipModel'

describe('clipModel 常量表', () => {
  it('模型 ID / 维度 / 下载基址稳定', () => {
    expect(CLIP_MODEL_ID).toBe('chinese-clip-vit-base-patch16')
    expect(CLIP_VECTOR_DIM).toBe(512)
    expect(CLIP_DEFAULT_BASE).toMatch(/^https:\/\//)
    expect(CLIP_DEFAULT_BASE.endsWith('/')).toBe(false)
  })

  it('必需文件齐全，且 SHA-256 / 大小格式合法', () => {
    expect(CLIP_MODEL_FILES.length).toBeGreaterThan(0)
    expect(CLIP_MODEL_FILES.some((f) => f.required)).toBe(true)
    for (const f of CLIP_MODEL_FILES) {
      expect(f.name).toMatch(/^[\w.\-]+$/)
      expect(f.expectedBytes).toBeGreaterThan(0)
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(f.url.startsWith(CLIP_DEFAULT_BASE)).toBe(true)
    }
  })

  it('总字节数等于各文件之和', () => {
    const sum = CLIP_MODEL_FILES.reduce((s, f) => s + f.expectedBytes, 0)
    expect(CLIP_MODEL_TOTAL_BYTES).toBe(sum)
  })

  it('镜像地址替换默认源，尾斜杠被去掉', () => {
    const spec = CLIP_MODEL_FILES[0]
    expect(clipDownloadUrl(spec.url)).toBe(spec.url)
    const mirrored = clipDownloadUrl(spec.url, 'https://mirror.example.com/clip/')
    expect(mirrored).toBe(spec.url.replace(CLIP_DEFAULT_BASE, 'https://mirror.example.com/clip'))
    expect(mirrored).not.toContain('huggingface.co')
  })

  it('resolveClipMirrorBase 正确解析内置镜像、自定义前缀并拒绝非 https', () => {
    expect(resolveClipMirrorBase('huggingface')).toBeUndefined()
    expect(resolveClipMirrorBase('hf-mirror')).toBe(CLIP_HF_MIRROR_BASE)
    expect(resolveClipMirrorBase('custom', 'https://my-mirror.local/')).toBe(
      'https://my-mirror.local/Xenova/chinese-clip-vit-base-patch16/resolve/main'
    )
    expect(resolveClipMirrorBase('custom', 'https://my-mirror.local/repo/resolve/main/')).toBe(
      'https://my-mirror.local/repo/resolve/main'
    )
    expect(() => resolveClipMirrorBase('custom', 'http://example.com')).toThrow(/https/)
    expect(() => resolveClipMirrorBase('custom', 'file:///etc/passwd')).toThrow(/https/)
  })
})
