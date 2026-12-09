import { describe, expect, it, vi } from 'vitest'
import { describeFrames } from '../src/runtime/tools/videoTools'

/** 视觉质检是可选开关：任何失败都只能降级成提示，不能把已经出好的视频判失败 */
describe('describeFrames（出片三帧视觉质检）', () => {
  const signal = new AbortController().signal

  it('逐帧给出结论并带序号', async () => {
    const fn = vi.fn(async (path: string) => `正常（${path}）`)
    const note = await describeFrames(['a.jpg', 'b.jpg', 'c.jpg'], fn, signal)
    expect(note).toContain('视觉质检：第 1 帧：正常（a.jpg）')
    expect(note).toContain('第 3 帧')
    expect(fn).toHaveBeenCalledTimes(3)
  })

  it('单帧失败只记失败数，其余帧结论保留', async () => {
    const fn = vi.fn(async (path: string) => {
      if (path === 'b.jpg') throw new Error('超时')
      return '正常'
    })
    const note = await describeFrames(['a.jpg', 'b.jpg', 'c.jpg'], fn, signal)
    expect(note).toContain('第 1 帧：正常')
    expect(note).toContain('1 帧质检失败')
  })

  it('未开启 / 无帧 / 已取消时不做任何调用', async () => {
    const fn = vi.fn(async () => '正常')
    expect(await describeFrames(['a.jpg'], undefined, signal)).toBe('')
    expect(await describeFrames([], fn, signal)).toBe('')
    const aborted = new AbortController()
    aborted.abort()
    expect(await describeFrames(['a.jpg'], fn, aborted.signal)).toBe('')
    expect(fn).not.toHaveBeenCalled()
  })

  it('视觉模型返回空内容时算失败，不写空结论', async () => {
    const fn = vi.fn(async () => '   ')
    const note = await describeFrames(['a.jpg'], fn, signal)
    expect(note).toBe('；1 帧质检失败，未给结论')
  })
})
