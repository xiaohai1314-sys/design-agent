import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import type { ImageGenConfig } from '@shared/protocol'
import type { GenerateVideoToolData } from '@shared/videoTypes'
import { resolveToolCallId } from './callId'
import { mimeForExt } from './imageChannelExec'
import { compressImageUnderLimit } from './imageResize'
import { TOOL_NAMES } from './toolNames'
import {
  pollVideoTaskOnce,
  resolveVideoProtocol,
  runVideoGeneration,
  VideoRemoteTaskFailedError,
  type VideoProgressEvent
} from './videoChannelExec'
import {
  pendingVideoTasks,
  resolveResumeChannel,
  upsertVideoTaskLedger,
  videoCapableChannels
} from './videoTaskLedger'
import { extractKeyFrames, probeVideo, type VideoProbeDeps } from './videoProbe'
import { resolveTarget, type ApprovalGate } from './workspaceTools'

const MAX_VIDEO_FRAME_BYTES = 6 * 1024 * 1024
/** 单次 resume_video_tasks 最多续查的任务数：每个任务一次远端轮询，防止工具长时间阻塞 */
const MAX_RESUME_TASKS = 5

/** 三帧视觉质检的系统提示：要结论，不要完整转述 */
export const VIDEO_FRAME_QC_SYSTEM = `你负责检查 AI 生成视频的关键帧。只描述画面里真实可见的内容，不做设计建议。
判断重点：是否全黑 / 全白 / 严重过曝、明显畸变或穿模、主体缺失、文字乱码、严重重复元素。
先用「正常」或「异常：原因」给结论，再用一句话描述画面。`
export const VIDEO_FRAME_QC_INSTRUCTION = '检查这一帧视频画面，先给结论，再一句话描述。'

function encodeFrameDataUrl(filePath: string): string {
  const raw = readFileSync(filePath)
  const mime = mimeForExt(filePath)
  const compressed = compressImageUnderLimit(raw, mime, MAX_VIDEO_FRAME_BYTES, 2048)
  const final = compressed ?? { buf: raw, mime }
  return `data:${final.mime};base64,${final.buf.toString('base64')}`
}

/** 三帧视觉质检：失败只降级为提示，绝不影响已出片的交付 */
export async function describeFrames(
  frames: string[],
  describeFrame: ((imagePath: string) => Promise<string>) | undefined,
  signal: AbortSignal
): Promise<string> {
  if (!describeFrame || frames.length === 0 || signal.aborted) return ''
  const verdicts: string[] = []
  let failed = 0
  for (const [i, frame] of frames.entries()) {
    try {
      const verdict = (await describeFrame(frame)).replace(/\s+/g, ' ').trim()
      if (verdict) verdicts.push(`第 ${i + 1} 帧：${verdict.slice(0, 120)}`)
      else failed += 1
    } catch {
      failed += 1
    }
  }
  let note = ''
  if (verdicts.length > 0) note += `；视觉质检：${verdicts.join('；')}`
  if (failed > 0) note += `；${failed} 帧质检失败，未给结论`
  return note
}

/**
 * 出片后质检（ffmpeg 可选）：
 * 探测时长/分辨率并抽首/中/尾三帧落盘；ffmpeg 缺失时整体跳过，绝不影响出片结果。
 */
async function runVideoQuality(
  filePath: string,
  rootDir: string,
  safeName: string,
  deps?: VideoProbeDeps
): Promise<{ available: boolean; info: Awaited<ReturnType<typeof probeVideo>>; frames: string[] }> {
  const info = await probeVideo(filePath, deps)
  if (!info) return { available: false, info: null, frames: [] }
  const frames = await extractKeyFrames(
    filePath,
    join(rootDir, 'renders', '.video_frames', safeName),
    info.durationSec,
    deps
  )
  return { available: true, info, frames }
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
  /** 轮询进度推送到前端（工具卡运行态展示）；同时用于把进度回写台账 */
  onProgress?: (callId: string, ev: VideoProgressEvent) => void
  /** 三帧视觉质检：调用方已按开关与视觉模型可用性决定是否传入 */
  describeFrame?: (imagePath: string) => Promise<string>
}): DynamicStructuredTool[] {
  // 与生图总开关解耦（同深度/3D 口径），与 videoCapableChannels / 前端入口保持单一来源
  const channels = videoCapableChannels(params.imageGenConfig)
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
      seed: z
        .number()
        .int()
        .optional()
        .describe('可选：随机种子（仅 Runway / Veo / Wan / Vidu 等支持 seed 的厂商生效，其余忽略）'),
      camera: z
        .enum(['zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'tilt-up', 'tilt-down'])
        .optional()
        .describe('可选：运镜（仅可灵 camera_control 口径生效，其余厂商忽略）'),
      video_name: z.string().optional().describe('输出视频文件名（不含扩展名）')
    }),
    func: async (
      {
        prompt,
        first_frame_image_path,
        last_frame_image_path,
        duration_seconds,
        ratio,
        resolution,
        seed,
        camera,
        video_name
      },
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
            seed,
            camera,
            signal: params.signal,
            onProgress: (ev) => {
              activeTaskId = ev.taskId
              activePollUrl = ev.pollUrl
              // 运行中的工具卡展示远端进度（不再只在结束时才可见）
              params.onProgress?.(callId, ev)
              // 每次轮询都回写台账：续查时能看到远端最新状态与已轮询次数
              upsertVideoTaskLedger(params.rootDir, {
                taskId: ev.taskId,
                channelName: channel.name,
                channelId: channel.id,
                preset: proto?.preset,
                model: proto?.model || channel.model,
                pollUrl: ev.pollUrl,
                prompt: prompt.slice(0, 300),
                status: 'pending',
                createdAt,
                updatedAt: new Date().toISOString(),
                ...(ev.phase === 'polling'
                  ? { lastStatus: ev.status, pollCount: ev.pollCount }
                  : {})
              })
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
            channelId: channel.id,
            preset: proto?.preset,
            model,
            pollUrl: activePollUrl,
            prompt: prompt.slice(0, 300),
            status: 'succeeded',
            createdAt,
            updatedAt: new Date().toISOString(),
            videoPath: outPath
          })
          const qc = await runVideoQuality(outPath, params.rootDir, safeName)
          let qcNote = qc.available
            ? `；质检：${qc.info ? `${qc.info.width}×${qc.info.height} / ${qc.info.durationSec.toFixed(1)}s` : '已读取视频'}` +
              (qc.frames.length > 0 ? `，已抽 ${qc.frames.length} 帧（${join(params.rootDir, 'renders', '.video_frames', safeName).replace(/\\/g, '/')}）` : '')
            : '；未检测到 ffmpeg，已跳过抽帧质检'
          // 视觉质检是显式开启的额外模型调用：失败只降级为提示，绝不影响已出片的交付
          qcNote += await describeFrames(qc.frames, params.describeFrame, params.signal)
          params.recordToolData(callId, {
            kind: 'generate_video',
            prompt,
            videoPath: outPath,
            firstFramePath,
            channelName: channel.name,
            model
          })
          // 参数是否真正生效要如实说：不支持的厂商静默忽略会让用户以为设置了
          const ignored: string[] = []
          if (seed !== undefined && !proto?.seedField) ignored.push('seed')
          if (camera && !proto?.cameraField) ignored.push('运镜')
          const ignoredNote = ignored.length
            ? `；该渠道不支持 ${ignored.join('、')}，已忽略`
            : ''
          return `视频已生成并保存至：${outPath.replace(/\\/g, '/')}（${buf.byteLength} bytes，出视频渠道：${channel.name} / ${model}${ignoredNote}${qcNote}）。如需作为最终成果展示给用户，请调用 deliver 工具交付该路径。`
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          const cancelled = params.signal.aborted
          const timeout = /轮询超时/.test(msg)
          // 只有远端明确返回终态失败才算 failed；本地网络抖动、轮询超时、下载失败等
          // 都可能意味着远端任务仍在运行并已扣费，必须记为 interrupted 留给 resume_video_tasks
          const remoteTaskFailed = err instanceof VideoRemoteTaskFailedError
          if (activeTaskId) {
            upsertVideoTaskLedger(params.rootDir, {
              taskId: activeTaskId,
              channelName: channel.name,
              channelId: channel.id,
              preset: proto?.preset,
              model: proto?.model || channel.model,
              pollUrl: activePollUrl,
              prompt: prompt.slice(0, 300),
              status: cancelled || timeout || !remoteTaskFailed ? 'interrupted' : 'failed',
              createdAt,
              updatedAt: new Date().toISOString(),
              error: msg.slice(0, 200)
            })
          }
          if (cancelled) throw err
          // 任务已经提交到远端后，任何本地中断都不能再切下一渠道重复提交
          if (activeTaskId && !remoteTaskFailed) {
            throw new Error(
              `视频任务已提交到「${channel.name}」（任务 id ${activeTaskId}），但后续轮询/取回中断：${msg}。为避免重复提交和重复扣费，本次未继续尝试其他渠道；请稍后调用 resume_video_tasks 续查该任务。`
            )
          }
          failures.push(`${channel.name}：${msg}`)
        }
      }
      throw new Error(
        `已依次尝试全部 ${channels.length} 个视频渠道仍未生成（${failures.join('；')}）。请如实告知用户检查视频渠道配置（视频协议的端点与字段路径），不要用图片顶替。`
      )
    }
  })

  // 续查工具：读取台账（renders/.video_tasks.json），对 pending / interrupted 的远端任务
  // 各轮询一次；已完成则下载落盘并回写台账。重启、断网、轮询超时后靠它找回已扣费的任务。
  const resumeTool = new DynamicStructuredTool({
    name: TOOL_NAMES.RESUME_VIDEO_TASKS,
    description:
      '续查之前中断/超时的视频任务（本工作区 renders/.video_tasks.json 台账）：逐个向远端查询一次状态，已完成的任务自动下载到 renders/ 并返回路径，仍在生成中的返回当前状态，失败或过期的返回原因。用户问起“上次的视频好了吗”、或重启后需要找回已提交的视频时调用。不要用 generate_video 重新提交相同提示词——那会重复扣费。',
    schema: z.object({
      task_id: z
        .string()
        .optional()
        .describe('可选：只续查指定任务 id；缺省续查全部未完成任务（单次最多 5 个）')
    }),
    func: async ({ task_id }, runManager, config) => {
      const callId = resolveToolCallId(runManager, config)
      const all = pendingVideoTasks(params.rootDir)
      const targets = task_id ? all.filter((t) => t.taskId === task_id) : all
      if (targets.length === 0) {
        return task_id
          ? `台账里没有任务 ${task_id} 的未完成记录（可能已成功、已失败或超过 24 小时）。`
          : '当前没有需要续查的视频任务（台账里没有 24 小时内的 pending/interrupted 记录）。'
      }

      const lines: string[] = []
      const recovered: Array<{
        path: string
        channelName: string
        model: string
        prompt: string
      }> = []
      for (const task of targets.slice(0, MAX_RESUME_TASKS)) {
        // 优先按渠道 id 匹配（渠道改名后仍能找回）；旧台账无 channelId 时回退按名匹配
        const channel = resolveResumeChannel(task, channels)
        if (!channel) {
          lines.push(
            `- ${task.taskId}：当前配置里找不到同名视频渠道「${task.channelName}」，无法续查；请在设置里恢复该渠道后重试。`
          )
          continue
        }
        try {
          const res = await pollVideoTaskOnce({
            channel,
            taskId: task.taskId,
            pollUrl: task.pollUrl,
            signal: params.signal
          })
          const nowIso = new Date().toISOString()
          if (res.state === 'pending') {
            upsertVideoTaskLedger(params.rootDir, {
              ...task,
              status: 'pending',
              updatedAt: nowIso,
              lastStatus: res.rawStatus
            })
            lines.push(
              `- ${task.taskId}（${channel.name}）：仍在生成中（远端状态 ${res.rawStatus || '未知'}），稍后再续查。`
            )
          } else if (res.state === 'failed') {
            upsertVideoTaskLedger(params.rootDir, {
              ...task,
              status: 'failed',
              updatedAt: nowIso,
              error: res.message.slice(0, 200)
            })
            lines.push(`- ${task.taskId}（${channel.name}）：远端任务失败（${res.message}）。`)
          } else if (res.state === 'result_missing') {
            // 远端已完成但取不到结果地址：保留 interrupted 以便修正协议配置后再次续查
            upsertVideoTaskLedger(params.rootDir, {
              ...task,
              status: 'interrupted',
              updatedAt: nowIso,
              error: res.message.slice(0, 200)
            })
            lines.push(
              `- ${task.taskId}（${channel.name}）：远端任务已完成但未取到视频地址（${res.message}），请核对渠道视频协议的 resultField / downloadPath 配置后再次续查。`
            )
          } else {
            const ext = videoExtFromMagic(res.buf)
            if (!ext) throw new Error('下载内容不是有效的视频文件（可能是错误页或非视频响应）')
            const resumeName = `video_resume_${task.taskId}`
              .replace(/[<>:"/\\|?*]/g, '_')
              .slice(0, 60)
            const outPath = join(params.rootDir, 'renders', `${resumeName}.${ext}`)
            mkdirSync(dirname(outPath), { recursive: true })
            writeFileSync(outPath, res.buf)
            upsertVideoTaskLedger(params.rootDir, {
              ...task,
              status: 'succeeded',
              updatedAt: nowIso,
              videoPath: outPath,
              error: undefined
            })
            const rq = await runVideoQuality(outPath, params.rootDir, resumeName)
            const rqNote = await describeFrames(rq.frames, params.describeFrame, params.signal)
            lines.push(
              `- ${task.taskId}（${channel.name}）：已完成，已保存至 ${outPath.replace(/\\/g, '/')}（${res.buf.byteLength} bytes${rq.frames.length ? `，已抽 ${rq.frames.length} 帧` : ''}${rqNote}）。`
            )
            recovered.push({
              path: outPath,
              channelName: channel.name,
              model: res.model,
              prompt: task.prompt
            })
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          lines.push(`- ${task.taskId}（${task.channelName}）：续查出错（${msg}）。`)
        }
      }

      if (targets.length > MAX_RESUME_TASKS) {
        lines.push(`- 另有 ${targets.length - MAX_RESUME_TASKS} 个未完成任务本次未处理，可再次调用续查。`)
      }
      if (recovered.length > 0) {
        params.recordToolData(callId, {
          kind: 'generate_video',
          prompt: recovered[0].prompt,
          videoPath: recovered[0].path,
          videos: recovered.map((r) => ({
            videoPath: r.path,
            channelName: r.channelName,
            model: r.model
          })),
          channelName: recovered[0].channelName,
          model: recovered[0].model
        })
      }
      const tail =
        recovered.length > 0
          ? '\n如需展示给用户，请调用 deliver 交付上述视频路径。'
          : '\n如果用户需要，稍后可再次调用 resume_video_tasks 续查。'
      return `续查结果：\n${lines.join('\n')}${tail}`
    }
  })

  return [tool, resumeTool]
}
