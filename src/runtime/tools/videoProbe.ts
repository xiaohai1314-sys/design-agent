import { execFile } from 'node:child_process'
import { buildChildEnv, redactSecrets } from '@shared/childEnv'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 视频抽帧质检（ffmpeg 可选依赖）：
 * - ffmpeg/ffprobe 存在时：探测时长/分辨率/编码，并抽取首/中/尾三帧供人工或视觉模型复核；
 * - 不存在时：整体跳过，不阻断出片（打包未带 ffmpeg 也不能因此失败）。
 *
 * 所有外部调用都可注入 `run`，便于单测不依赖本机 ffmpeg。
 */

export interface CommandResult {
  ok: boolean
  stdout: string
  stderr: string
}

export type CommandRunner = (cmd: string, args: string[]) => Promise<CommandResult>

export interface VideoProbeDeps {
  run?: CommandRunner
  ffmpegPath?: string
  ffprobePath?: string
}

export interface VideoProbeInfo {
  durationSec: number
  width: number
  height: number
  codec?: string
}

const defaultRun: CommandRunner = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 30_000, maxBuffer: 4 * 1024 * 1024, env: buildChildEnv(process.env) }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })

/** 常见安装位置（Windows/macOS/Linux），仅在 PATH 未命中时兜底 */
const FALLBACK_FFMPEG = [
  'C:/ffmpeg/bin/ffmpeg.exe',
  'C:/Program Files/ffmpeg/bin/ffmpeg.exe',
  '/usr/local/bin/ffmpeg',
  '/opt/homebrew/bin/ffmpeg',
  '/usr/bin/ffmpeg'
]

let cachedTools: { ffmpeg: string; ffprobe: string } | null | undefined

/**
 * 定位 ffmpeg/ffprobe：显式路径 → 环境变量 → PATH → 常见安装位置。
 * 用 `-version` 实测可用性，避免「文件存在但跑不起来」。
 */
export async function resolveFfmpegTools(
  deps: VideoProbeDeps = {}
): Promise<{ ffmpeg: string; ffprobe: string } | null> {
  if (!deps.run && !deps.ffmpegPath && !deps.ffprobePath && cachedTools !== undefined) return cachedTools
  const run = deps.run ?? defaultRun
  // checkExists：只有兜底安装位置需要先确认文件存在；显式路径/环境变量/PATH 一律实测
  const candidates: Array<{ ffmpeg: string; ffprobe: string; checkExists: boolean }> = []
  if (deps.ffmpegPath && deps.ffprobePath) {
    candidates.push({ ffmpeg: deps.ffmpegPath, ffprobe: deps.ffprobePath, checkExists: false })
  }
  const envFfmpeg = process.env.FFMPEG_PATH?.trim()
  const envFfprobe = process.env.FFPROBE_PATH?.trim()
  if (envFfmpeg && envFfprobe) {
    candidates.push({ ffmpeg: envFfmpeg, ffprobe: envFfprobe, checkExists: false })
  }
  candidates.push({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', checkExists: false })
  for (const base of FALLBACK_FFMPEG) {
    const dir = base.slice(0, base.lastIndexOf('/'))
    const exe = base.slice(base.lastIndexOf('/') + 1)
    candidates.push({
      ffmpeg: base,
      ffprobe: `${dir}/${exe.replace('ffmpeg', 'ffprobe')}`,
      checkExists: true
    })
  }
  for (const cand of candidates) {
    if (cand.checkExists && !existsSync(cand.ffmpeg)) continue
    const probe = await run(cand.ffmpeg, ['-version'])
    if (!probe.ok) continue
    const result = { ffmpeg: cand.ffmpeg, ffprobe: cand.ffprobe }
    if (!deps.run && !deps.ffmpegPath && !deps.ffprobePath) cachedTools = result
    return result
  }
  if (!deps.run && !deps.ffmpegPath && !deps.ffprobePath) cachedTools = null
  return null
}

/** 抽帧时间点：10% / 50% / 90%，避开片头片尾的黑场 */
export function keyframeTimes(durationSec: number): number[] {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return []
  return [0.1, 0.5, 0.9].map((ratio) => Math.round(durationSec * ratio * 100) / 100)
}

/** 用 ffprobe 读时长/分辨率/编码；失败返回 null（不阻断出片） */
export async function probeVideo(
  filePath: string,
  deps: VideoProbeDeps = {}
): Promise<VideoProbeInfo | null> {
  const tools = await resolveFfmpegTools(deps)
  if (!tools) return null
  const run = deps.run ?? defaultRun
  const res = await run(tools.ffprobe, [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=width,height,codec_name,duration',
    '-show_entries',
    'format=duration',
    '-of',
    'json',
    filePath
  ])
  if (!res.ok) return null
  try {
    const json = JSON.parse(res.stdout) as {
      streams?: Array<{ width?: number; height?: number; codec_name?: string; duration?: string }>
      format?: { duration?: string }
    }
    const stream = json.streams?.[0]
    const durationSec = Number(json.format?.duration ?? stream?.duration ?? 0)
    if (!stream?.width || !stream?.height) return null
    return {
      durationSec: Number.isFinite(durationSec) ? durationSec : 0,
      width: stream.width,
      height: stream.height,
      codec: stream.codec_name
    }
  } catch {
    return null
  }
}

/** 抽 3 帧到 outDir，返回实际生成的文件路径（按时间点顺序） */
export async function extractKeyFrames(
  filePath: string,
  outDir: string,
  durationSec: number,
  deps: VideoProbeDeps = {}
): Promise<string[]> {
  const tools = await resolveFfmpegTools(deps)
  if (!tools) return []
  const times = keyframeTimes(durationSec)
  if (times.length === 0) return []
  const run = deps.run ?? defaultRun
  mkdirSync(outDir, { recursive: true })
  const frames: string[] = []
  for (let i = 0; i < times.length; i++) {
    const out = join(outDir, `frame-${i + 1}.jpg`)
    const res = await run(tools.ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      String(times[i]),
      '-i',
      filePath,
      '-frames:v',
      '1',
      '-q:v',
      '3',
      '-y',
      out
    ])
    if (res.ok && existsSync(out)) frames.push(out)
  }
  return frames
}
