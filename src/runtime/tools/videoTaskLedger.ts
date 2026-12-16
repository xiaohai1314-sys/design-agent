import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ImageGenChannel, ImageGenConfig } from '@shared/protocol'
import { resolveVideoChannels } from '@shared/imageChannels'
import { resolveVideoProtocol } from './videoChannelExec'

/**
 * 视频任务台账（renders/.video_tasks.json）：提交成功即落一条，轮询进度与终态持续回写。
 * 断网 / 关窗 / 轮询超时后，resume_video_tasks 依此续查远端任务，避免已扣费的任务失联。
 */
export interface PersistedVideoTask {
  taskId: string
  channelName: string
  /** 提交时的渠道 id：续查优先按 id 匹配，渠道改名后仍能找回（旧台账无此字段则回退按名匹配） */
  channelId?: string
  preset?: string
  model: string
  pollUrl: string
  prompt: string
  status: 'pending' | 'succeeded' | 'failed' | 'interrupted'
  createdAt: string
  updatedAt: string
  videoPath?: string
  error?: string
  /** 最近一次轮询的远端状态（续查时展示与判断用） */
  lastStatus?: string
  /** 已轮询次数（续查时展示） */
  pollCount?: number
}

export const VIDEO_TASK_LEDGER_MAX_ENTRIES = 50
/** 续查只找回最近 24 小时内的未完成任务：更早的远端任务多数已过期，也避免每次续查都扫陈账 */
export const VIDEO_TASK_RESUME_MAX_AGE_MS = 24 * 60 * 60 * 1000

export function videoTaskLedgerPath(rootDir: string): string {
  return join(rootDir, 'renders', '.video_tasks.json')
}

function isValidEntry(x: unknown): x is PersistedVideoTask {
  if (!x || typeof x !== 'object') return false
  const t = x as Record<string, unknown>
  return typeof t.taskId === 'string' && t.taskId.length > 0 && typeof t.pollUrl === 'string'
}

export function readVideoTaskLedger(rootDir: string): PersistedVideoTask[] {
  try {
    const p = videoTaskLedgerPath(rootDir)
    if (!existsSync(p)) return []
    const parsed = JSON.parse(readFileSync(p, 'utf8'))
    return Array.isArray(parsed) ? parsed.filter(isValidEntry) : []
  } catch {
    return []
  }
}

/** 临时文件 + rename 原子替换：进程在写入中途被杀时，台账不会留下半截 JSON */
function writeVideoTaskLedger(rootDir: string, list: PersistedVideoTask[]): void {
  const p = videoTaskLedgerPath(rootDir)
  mkdirSync(dirname(p), { recursive: true })
  const tmp = `${p}.${process.pid}.tmp`
  // 远端可能仍在处理的任务保留原任务号，历史容量仅限制已终结记录。
  let finished = 0
  const retained = list.filter(t =>
    t.status === 'pending' || t.status === 'interrupted' || ++finished <= VIDEO_TASK_LEDGER_MAX_ENTRIES
  )
  writeFileSync(tmp, JSON.stringify(retained, null, 2), 'utf8')
  renameSync(tmp, p)
}

export function upsertVideoTaskLedger(rootDir: string, entry: PersistedVideoTask): void {
  try {
    const list = readVideoTaskLedger(rootDir)
    const idx = list.findIndex((x) => x.taskId === entry.taskId && x.pollUrl === entry.pollUrl)
    if (idx >= 0) list[idx] = { ...list[idx], ...entry }
    else list.unshift(entry)
    writeVideoTaskLedger(rootDir, list)
  } catch {
    // 台账落盘失败不阻断视频主流程
  }
}

/** 需要续查的任务：pending（远端仍在跑）/ interrupted（本地中断或轮询超时，远端可能仍在跑） */
export function pendingVideoTasks(
  rootDir: string,
  maxAgeMs: number = VIDEO_TASK_RESUME_MAX_AGE_MS
): PersistedVideoTask[] {
  const now = Date.now()
  return readVideoTaskLedger(rootDir).filter((t) => {
    if (t.status !== 'pending' && t.status !== 'interrupted') return false
    const ts = Date.parse(t.updatedAt || t.createdAt || '')
    return !Number.isFinite(ts) || now - ts <= maxAgeMs
  })
}

/** 续查时定位渠道：优先按 id（渠道改名后仍能找回），旧台账无 id 时回退按名匹配 */
export function resolveResumeChannel(
  task: PersistedVideoTask,
  channels: readonly ImageGenChannel[]
): ImageGenChannel | undefined {
  if (task.channelId) {
    const byId = channels.find((c) => c.id === task.channelId)
    if (byId) return byId
  }
  return channels.find((c) => c.name === task.channelName)
}

/** 当前配置里可用的视频渠道（与 createVideoTools 的注册判定同一口径，与生图总开关解耦） */
export function videoCapableChannels(config?: ImageGenConfig): ReturnType<typeof resolveVideoChannels> {
  return resolveVideoChannels(config).filter((c) => resolveVideoProtocol(c) !== null)
}

/**
 * 轮次开始时注入系统提示的续查提醒：有未完成视频任务时，让智能体先续查而不是重新提交。
 * 没有视频渠道（本轮视频工具会被裁掉/不注册）时返回空串，避免提示模型调用不存在的工具。
 */
export function buildVideoResumeHint(rootDir: string, imageGenConfig?: ImageGenConfig): string {
  if (videoCapableChannels(imageGenConfig).length === 0) return ''
  const pending = pendingVideoTasks(rootDir)
  if (pending.length === 0) return ''
  const list = pending
    .slice(0, 5)
    .map(
      (t) =>
        `${t.taskId}（${t.channelName}，${t.status === 'interrupted' ? '本地中断' : '生成中'}${
          t.lastStatus ? `，远端 ${t.lastStatus}` : ''
        }）`
    )
    .join('；')
  return `\n\n# 未完成的视频任务\n本工作区台账里有 ${pending.length} 个未完成的视频任务：${list}。用户问起视频进度、或需要找回上次中断的视频时，先调用 resume_video_tasks 续查（不要重新提交 generate_video，避免重复扣费）；续查到已完成的任务后按用户需要调用 deliver 交付。`
}
