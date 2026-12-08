import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  extractKeyFrames,
  keyframeTimes,
  probeVideo,
  resolveFfmpegTools,
  type CommandRunner
} from '../src/runtime/tools/videoProbe'

/**
 * 视频抽帧质检（ffmpeg 可选）：探测与抽帧都通过注入的 run 验证，
 * 不依赖本机是否安装 ffmpeg；缺失时必须整体跳过而不是报错。
 */

const dir = mkdtempSync(join(tmpdir(), 'design-agent-probe-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const FFPROBE_JSON = JSON.stringify({
  streams: [{ width: 1280, height: 720, codec_name: 'h264', duration: '5.2' }],
  format: { duration: '5.2' }
})

describe('keyframeTimes', () => {
  it('按 10% / 50% / 90% 取点', () => {
    expect(keyframeTimes(10)).toEqual([1, 5, 9])
    expect(keyframeTimes(5.2)).toEqual([0.52, 2.6, 4.68])
  })

  it('非法时长返回空数组', () => {
    expect(keyframeTimes(0)).toEqual([])
    expect(keyframeTimes(Number.NaN)).toEqual([])
    expect(keyframeTimes(-3)).toEqual([])
  })
})

describe('resolveFfmpegTools', () => {
  it('探测命令不可用时返回 null（视为未安装）', async () => {
    const run: CommandRunner = async () => ({ ok: false, stdout: '', stderr: 'not found' })
    expect(await resolveFfmpegTools({ run })).toBeNull()
  })

  it('显式路径可用时直接采用', async () => {
    const run: CommandRunner = async () => ({ ok: true, stdout: 'ffmpeg version 6', stderr: '' })
    const tools = await resolveFfmpegTools({
      run,
      ffmpegPath: 'C:/tools/ffmpeg.exe',
      ffprobePath: 'C:/tools/ffprobe.exe'
    })
    expect(tools).toEqual({ ffmpeg: 'C:/tools/ffmpeg.exe', ffprobe: 'C:/tools/ffprobe.exe' })
  })
})

describe('probeVideo', () => {
  it('解析时长/分辨率/编码', async () => {
    const run: CommandRunner = async (cmd) =>
      cmd.endsWith('ffprobe')
        ? { ok: true, stdout: FFPROBE_JSON, stderr: '' }
        : { ok: true, stdout: 'ffmpeg version 6', stderr: '' }
    const info = await probeVideo('C:/v/a.mp4', { run, ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' })
    expect(info).toEqual({ durationSec: 5.2, width: 1280, height: 720, codec: 'h264' })
  })

  it('ffprobe 失败时返回 null，不抛错', async () => {
    const run: CommandRunner = async (cmd) =>
      cmd.endsWith('ffprobe')
        ? { ok: false, stdout: '', stderr: 'boom' }
        : { ok: true, stdout: 'ffmpeg version 6', stderr: '' }
    expect(await probeVideo('C:/v/a.mp4', { run, ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' })).toBeNull()
  })

  it('响应缺宽高时返回 null', async () => {
    const run: CommandRunner = async (cmd) =>
      cmd.endsWith('ffprobe')
        ? { ok: true, stdout: JSON.stringify({ streams: [{}], format: { duration: '3' } }), stderr: '' }
        : { ok: true, stdout: 'ffmpeg version 6', stderr: '' }
    expect(await probeVideo('C:/v/a.mp4', { run, ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' })).toBeNull()
  })
})

describe('extractKeyFrames', () => {
  it('按三个时间点各抽一帧，返回实际存在的文件', async () => {
    const seen: string[][] = []
    const run: CommandRunner = async (cmd, args) => {
      if (cmd.endsWith('ffprobe')) return { ok: true, stdout: FFPROBE_JSON, stderr: '' }
      // 只记录抽帧调用（-ss），忽略可用性探测的 -version
      if (!args.includes('-ss')) return { ok: true, stdout: 'ffmpeg version 6', stderr: '' }
      seen.push(args)
      // 模拟 ffmpeg 落盘：只在输出是 .jpg 时写，避免把 -version 之类的参数当路径
      const out = args[args.length - 1]
      if (out.endsWith('.jpg')) writeFileSync(out, Buffer.from('jpg'))
      return { ok: true, stdout: '', stderr: '' }
    }
    const outDir = join(dir, 'frames')
    const frames = await extractKeyFrames('C:/v/a.mp4', outDir, 5.2, {
      run,
      ffmpegPath: 'ffmpeg',
      ffprobePath: 'ffprobe'
    })
    expect(frames).toHaveLength(3)
    expect(frames[0].endsWith('frame-1.jpg')).toBe(true)
    // -ss 取值与 keyframeTimes 一致
    const ssValues = seen.map((args) => args[args.indexOf('-ss') + 1])
    expect(ssValues).toEqual(['0.52', '2.6', '4.68'])
  })

  it('ffmpeg 缺失时返回空数组，不抛错', async () => {
    const run: CommandRunner = async () => ({ ok: false, stdout: '', stderr: '' })
    const frames = await extractKeyFrames('C:/v/a.mp4', join(dir, 'none'), 5, { run })
    expect(frames).toEqual([])
  })

  it('时长为 0 时不抽帧', async () => {
    const run: CommandRunner = async () => ({ ok: true, stdout: '', stderr: '' })
    expect(await extractKeyFrames('C:/v/a.mp4', join(dir, 'zero'), 0, { run })).toEqual([])
  })
})
