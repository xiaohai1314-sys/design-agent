import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import type { ImageGenConfig } from '@shared/protocol'
import type { GenerateVideoToolData } from '@shared/videoTypes'
import { resolveImageChannels } from '@shared/imageChannels'
import { resolveToolCallId } from './callId'
import { mimeForExt } from './imageChannelExec'
import { compressImageUnderLimit } from './imageResize'
import { TOOL_NAMES } from './toolNames'
import { resolveVideoProtocol, runVideoGeneration } from './videoChannelExec'
import { resolveTarget, type ApprovalGate } from './workspaceTools'

const MAX_VIDEO_FRAME_BYTES = 6 * 1024 * 1024

interface PersistedVideoTask {
  taskId: string
  channelName: string
  preset?: string
  model: string
  pollUrl: string
  prompt: string
  status: 'pending' | 'succeeded' | 'failed' | 'interrupted'
  createdAt: string
  updatedAt: string
  videoPath?: string
  error?: string
}

function upsertVideoTaskLedger(rootDir: string, entry: PersistedVideoTask): void {
  try {
    const ledgerPath = join(rootDir, 'renders', '.video_tasks.json')
    mkdirSync(dirname(ledgerPath), { recursive: true })
    let list: PersistedVideoTask[] = []
    if (existsSync(ledgerPath)) {
      const parsed = JSON.parse(readFileSync(ledgerPath, 'utf8'))
      if (Array.isArray(parsed)) list = parsed as PersistedVideoTask[]
    }
    const idx = list.findIndex((x) => x.taskId === entry.taskId && x.pollUrl === entry.pollUrl)
    if (idx >= 0) list[idx] = { ...list[idx], ...entry }
    else list.unshift(entry)
    writeFileSync(ledgerPath, JSON.stringify(list.slice(0, 50), null, 2), 'utf8')
  } catch {
    // 台账落盘失败不阻断视频主流程
  }
}

function encodeFrameDataUrl(filePath: string): string {
  const raw = readFileSync(filePath)
  const mime = mimeForExt(filePath)
  const compressed = compressImageUnderLimit(raw, mime, MAX_VIDEO_FRAME_BYTES, 2048)
  const final = compressed ?? { buf: raw, mime }
  return `data:${final.mime};base64,${final.buf.toString('base64')}`
}

function resolveVideoLocalFile(
  rootDir: string,
  input: string,
  allowedReadPaths: string[] = []
): string {
  return resolveTarget(rootDir, input.trim(), allowedReadPaths)
}

/** 按文件魔数识别视频格式：ftyp(MP4/MOV/M4V)、EBML(WebM)、RIFF/AVI；识别不了返回 null */
function videoExtFromMagic(buf: Buffer): 'mp4' | 'webm' | 'mov' | 'avi' | null {
  if (buf.length < 12) return null
  if (buf.toString('latin1', 4, 8) === 'ftyp') {
    const brand = buf.toString('latin1', 8, 12)
    return brand.startsWith('qt') ? 'mov' : 'mp4'
  }
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm'
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'AVI ') return 'avi'
  return null
}

/**
 * 视频生成工具（功能三）：generate_video。
 * 只走显式启用了视频协议（channel.video.enabled）的生图渠道，按配置顺序降级；
 * 执行为「提交 → 轮询 → 下载文件」异步任务（videoChannelExec），在既有工具/回合
 * 体系内完成轮询（工具调用本身阻塞到任务完成或超时），不另起进程外方案。
 * 没有任何渠道启用视频协议时不注册本工具，智能体也就不会误调用。
 */
export function createVideoTools(params: {
  rootDir: string
  imageGenConfig?: ImageGenConfig
  signal: AbortSignal
  /** 本轮用户上传附件（只读白名单） */
  allowedReadPaths?: string[]
  requireApproval: ApprovalGate
  recordToolData: (toolCallId: string, data: GenerateVideoToolData) => void
}): DynamicStructuredTool[] {
  const channels = resolveImageChannels(params.imageGenConfig).filter(
    (c) => c.enabled && resolveVideoProtocol(c) !== null
  )
  if (channels.length === 0) return []

  const tool = new DynamicStructuredTool({
    name: TOOL_NAMES.GENERATE_VIDEO,
    description:
      '图生视频 / 文生视频工具：通过已启用视频协议的生图渠道提交异步视频任务（提交→轮询→取回文件），把视频保存到工作区 renders/ 下。支持首帧图（first_frame_image_path）、尾帧图（last_frame_image_path）、时长（duration_seconds）、画幅比例（ratio）与分辨率（resolution，实际生效项取决于所选厂商/渠道）。视频生成耗时较长（通常数分钟）。若全部视频渠道失败，请如实告知用户，不要用图片或脚本代替。',
    schema: z.object({
      prompt: z
        .string()
        .min(1)
        .describe('视频提示词（画面内容、镜头运动、节奏与氛围）'),
      first_frame_image_path: z
        .string()
        .optional()
        .describe('可选：首帧图本机路径（图生视频）；不传则为文生视频'),
      last_frame_image_path: z.string().optional().describe('可选：尾帧图本机路径（支持的厂商才生效）'),
      duration_seconds: z.number().int().min(1).max(60).optional().describe('可选：视频时长（秒）'),
      ratio: z.string().optional().describe('可选：画幅比例，如 16:9、9:16、1:1'),
      resolution: z.string().optional().describe('可选：分辨率，如 1080p / 720p'),
      video_name: z.string().optional().describe('输出视频文件名（不含扩展名）')
    }),
    func: async (
      { prompt, first_frame_image_path, last_frame_image_path, duration_seconds, ratio, resolution, video_name },
      runManager,
      config
    ) => {
      const callId = resolveToolCallId(runManager, config)
      let firstFramePath: string | undefined
      let firstFrameDataUrl: string | undefined
      if (first_frame_image_path) {
        firstFramePath = resolveVideoLocalFile(params.rootDir, first_frame_image_path, params.allowedReadPaths)
        if (!existsSync(firstFramePath)) {
          throw new Error(`首帧图不存在：${firstFramePath}`)
        }
        firstFrameDataUrl = encodeFrameDataUrl(firstFramePath)
      }
      let lastFrameDataUrl: string | undefined
      if (last_frame_image_path) {
        const p = resolveVideoLocalFile(params.rootDir, last_frame_image_path, params.allowedReadPaths)
        if (!existsSync(p)) throw new Error(`尾帧图不存在：${p}`)
        lastFrameDataUrl = encodeFrameDataUrl(p)
      }
      // 用户可能连扩展名一起传（video_name: 'a.mp4'）：先剥掉再拼，避免 a.mp4.mp4
      const safeName = (video_name || `video_${Date.now()}`)
        .replace(/\.(mp4|webm|mov|m4v)$/i, '')
        .replace(/[<>:"/\\|?*]/g, '_')
      await params.requireApproval(
        TOOL_NAMES.GENERATE_VIDEO,
        { video_name: `${safeName}.mp4`, prompt },
        callId
      )
      const failures: string[] = []
      for (const channel of channels) {
        const proto = resolveVideoProtocol(channel)
        let activeTaskId = ''
        let activePollUrl = ''
        const createdAt = new Date().toISOString()
        try {
          const { buf, model, taskId } = await runVideoGeneration({
            channel,
            prompt,
            firstFrameDataUrl,
            lastFrameDataUrl,
            duration: duration_seconds,
            ratio,
            resolution,
            signal: params.signal,
            onProgress: (ev) => {
              activeTaskId = ev.taskId
              activePollUrl = ev.pollUrl
              if (ev.phase === 'submitted') {
                upsertVideoTaskLedger(params.rootDir, {
                  taskId: ev.taskId,
                  channelName: channel.name,
                  preset: proto?.preset,
                  model: proto?.model || channel.model,
                  pollUrl: ev.pollUrl,
                  prompt: prompt.slice(0, 300),
                  status: 'pending',
                  createdAt,
                  updatedAt: createdAt
                })
              }
            }
          })
          // 校验文件魔数：结果地址返回 HTML 错误页时不能当 .mp4 存下来
          const ext = videoExtFromMagic(buf)
          if (!ext) {
            throw new Error('下载内容不是有效的视频文件（可能是错误页或非视频响应）')
          }
          const outPath = join(params.rootDir, 'renders', `${safeName}.${ext}`)
          mkdirSync(dirname(outPath), { recursive: true })
          writeFileSync(outPath, buf)
          upsertVideoTaskLedger(params.rootDir, {
            taskId,
            channelName: channel.name,
            preset: proto?.preset,
            model,
            pollUrl: activePollUrl,
            prompt: prompt.slice(0, 300),
            status: 'succeeded',
            createdAt,
            updatedAt: new Date().toISOString(),
            videoPath: outPath
          })
          params.recordToolData(callId, {
            kind: 'generate_video',
            prompt,
            videoPath: outPath,
            firstFramePath,
            channelName: channel.name,
            model
          })
          return `视频已生成并保存至：${outPath.replace(/\\/g, '/')}（${buf.byteLength} bytes，出视频渠道：${channel.name} / ${model}）。如需作为最终成果展示给用户，请调用 deliver 工具交付该路径。`
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          const cancelled = params.signal.aborted
          const timeout = /轮询超时/.test(msg)
          if (activeTaskId) {
            upsertVideoTaskLedger(params.rootDir, {
              taskId: activeTaskId,
              channelName: channel.name,
              preset: proto?.preset,
              model: proto?.model || channel.model,
              pollUrl: activePollUrl,
              prompt: prompt.slice(0, 300),
              // 远端任务可能仍在运行：本地取消/超时不能谎报 failed
              status: cancelled || timeout ? 'interrupted' : 'failed',
              createdAt,
              updatedAt: new Date().toISOString(),
              error: msg.slice(0, 200)
            })
          }
          if (cancelled) throw err
          failures.push(`${channel.name}：${msg}`)
        }
      }
      throw new Error(
        `已依次尝试全部 ${channels.length} 个视频渠道仍未生成（${failures.join('；')}）。请如实告知用户检查视频渠道配置（视频协议的端点与字段路径），不要用图片顶替。`
      )
    }
  })
  return [tool]
}
