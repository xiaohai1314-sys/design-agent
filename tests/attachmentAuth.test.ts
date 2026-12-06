import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createImageTools } from '../src/runtime/tools/imageTools'
import { createVideoTools } from '../src/runtime/tools/videoTools'
import { TOOL_NAMES } from '../src/runtime/tools/toolNames'

describe('附件路径授权统一收口', () => {
  let root: string
  let outside: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'auth-root-'))
    outside = mkdtempSync(join(tmpdir(), 'auth-out-'))
    writeFileSync(join(outside, 'attachment.png'), 'x')
    writeFileSync(join(outside, 'secret.png'), 'secret')
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })

  const toolParams = () => ({
    rootDir: root,
    signal: new AbortController().signal,
    requireApproval: async () => {},
    recordToolData: () => {}
  })

  it('imageTools 只放行白名单附件，白名单外的文件被拒绝', async () => {
    const tools = createImageTools({
      ...toolParams(),
      allowedReadPaths: [join(outside, 'attachment.png')],
      imageGenConfig: { enabled: true, baseUrl: '', apiKey: '', model: 'm' },
      waitForImageEdit: async () => ({ action: 'cancel' })
    })
    const askEdit = tools.find((t) => t.name === TOOL_NAMES.ASK_IMAGE_EDIT)!
    await expect(
      askEdit.func(
        { image_path: join(outside, 'secret.png'), hint: 'h' },
        {} as never,
        {} as never
      )
    ).rejects.toThrow('超出当前工作区范围')
  })

  it('videoTools 只放行白名单附件，白名单外的首帧被拒绝', async () => {
    const tools = createVideoTools({
      ...toolParams(),
      allowedReadPaths: [join(outside, 'attachment.png')],
      imageGenConfig: {
        enabled: true,
        baseUrl: 'http://127.0.0.1:1/v1',
        apiKey: 'k',
        model: 'm',
        channels: [
          {
            id: 'c',
            name: 'c',
            enabled: true,
            baseUrl: 'http://127.0.0.1:1/v1',
            apiKey: 'k',
            model: 'm',
            protocol: 'auto',
            video: { enabled: true }
          }
        ]
      }
    })
    const video = tools.find((t) => t.name === TOOL_NAMES.GENERATE_VIDEO)!
    await expect(
      video.func(
        { prompt: 'p', first_frame_image_path: join(outside, 'secret.png') },
        {} as never,
        {} as never
      )
    ).rejects.toThrow('超出当前工作区范围')
  })
})
