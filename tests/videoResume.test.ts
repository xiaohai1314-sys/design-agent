import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ImageGenChannel } from '../src/shared/protocol'
import { pollVideoTaskOnce } from '../src/runtime/tools/videoChannelExec'
import {
  buildVideoResumeHint,
  pendingVideoTasks,
  readVideoTaskLedger,
  resolveResumeChannel,
  upsertVideoTaskLedger,
  videoTaskLedgerPath,
  type PersistedVideoTask
} from '../src/runtime/tools/videoTaskLedger'

function channel(partial: Partial<ImageGenChannel> = {}): ImageGenChannel {
  return {
    id: 'c1',
    name: '渠道1',
    enabled: true,
    baseUrl: 'https://relay.example.com',
    apiKey: 'sk-test',
    model: 'img-model',
    protocol: 'auto',
    video: { enabled: true, model: 'kling-v1' },
    ...partial
  }
}

const MP4_MAGIC = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0])

function taskEntry(partial: Partial<PersistedVideoTask> = {}): PersistedVideoTask {
  const now = new Date().toISOString()
  return {
    taskId: 't-1',
    channelName: '渠道1',
    model: 'kling-v1',
    pollUrl: 'https://relay.example.com/v1/videos/t-1',
    prompt: '海边日落',
    status: 'pending',
    createdAt: now,
    updatedAt: now,
    ...partial
  }
}

const dirs: string[] = []
function tempRoot(): string {
  const d = mkdtempSync(join(tmpdir(), 'video-ledger-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('videoTaskLedger · 台账读写与续查筛选', () => {
  it('upsert 按 taskId+pollUrl 去重合并，read 原样取回', () => {
    const root = tempRoot()
    expect(readVideoTaskLedger(root)).toEqual([])
    upsertVideoTaskLedger(root, taskEntry())
    upsertVideoTaskLedger(root, taskEntry({ lastStatus: 'processing', pollCount: 3 }))
    const list = readVideoTaskLedger(root)
    expect(list).toHaveLength(1)
    expect(list[0].pollCount).toBe(3)
    expect(list[0].lastStatus).toBe('processing')
  })

  it('pendingVideoTasks 只取 pending/interrupted，且忽略 24 小时前的陈账', () => {
    const root = tempRoot()
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
    upsertVideoTaskLedger(root, taskEntry({ taskId: 'p1', status: 'pending' }))
    upsertVideoTaskLedger(root, taskEntry({ taskId: 'i1', status: 'interrupted' }))
    upsertVideoTaskLedger(root, taskEntry({ taskId: 's1', status: 'succeeded' }))
    upsertVideoTaskLedger(root, taskEntry({ taskId: 'f1', status: 'failed' }))
    upsertVideoTaskLedger(root, taskEntry({ taskId: 'old1', status: 'pending', updatedAt: old }))
    expect(pendingVideoTasks(root).map((t) => t.taskId).sort()).toEqual(['i1', 'p1'])
  })

  it('完成记录达到容量后仍可续查在途任务', () => {
    const root = tempRoot()
    upsertVideoTaskLedger(root, taskEntry({ taskId: 'pending' }))
    for (let i = 0; i < 55; i++) upsertVideoTaskLedger(root, taskEntry({ taskId: String(i), status: 'succeeded' }))
    expect(pendingVideoTasks(root).map(t => t.taskId)).toEqual(['pending'])
    expect(readVideoTaskLedger(root)).toHaveLength(51)
  })

  it('损坏/半写台账不抛错，按空台账处理', () => {
    const root = tempRoot()
    const p = videoTaskLedgerPath(root)
    mkdirSync(join(root, 'renders'), { recursive: true })
    writeFileSync(p, '{"taskId": "broken"', 'utf8')
    expect(readVideoTaskLedger(root)).toEqual([])
  })
})

describe('pollVideoTaskOnce · 重启后续查远端任务', () => {
  it('远端仍在生成 → pending', async () => {
    const calls: string[] = []
    const fetchFn = (async (url: string) => {
      calls.push(String(url))
      return new Response(JSON.stringify({ status: 'processing' }), { status: 200 })
    }) as unknown as typeof fetch
    const res = await pollVideoTaskOnce({
      channel: channel(),
      taskId: 't-1',
      pollUrl: 'https://relay.example.com/v1/videos/t-1',
      signal: new AbortController().signal,
      deps: { fetchFn }
    })
    expect(res.state).toBe('pending')
    expect(calls).toEqual(['https://relay.example.com/v1/videos/t-1'])
  })

  it('远端已完成 → 下载结果并返回视频字节', async () => {
    const calls: string[] = []
    const fetchFn = (async (url: string) => {
      calls.push(String(url))
      if (String(url).endsWith('/videos/t-1')) {
        return new Response(
          JSON.stringify({ status: 'succeeded', video_url: 'https://relay.example.com/out.mp4' }),
          { status: 200 }
        )
      }
      return new Response(MP4_MAGIC, { status: 200 })
    }) as unknown as typeof fetch
    const res = await pollVideoTaskOnce({
      channel: channel(),
      taskId: 't-1',
      pollUrl: 'https://relay.example.com/v1/videos/t-1',
      signal: new AbortController().signal,
      deps: { fetchFn }
    })
    expect(res.state).toBe('success')
    if (res.state === 'success') {
      expect(res.buf.subarray(4, 8).toString('latin1')).toBe('ftyp')
      expect(res.taskId).toBe('t-1')
    }
    expect(calls[1]).toBe('https://relay.example.com/out.mp4')
  })

  it('远端失败 → failed 带原因', async () => {
    const fetchFn = (async () =>
      new Response(JSON.stringify({ status: 'failed', error: { message: 'boom' } }), {
        status: 200
      })) as unknown as typeof fetch
    const res = await pollVideoTaskOnce({
      channel: channel(),
      taskId: 't-1',
      signal: new AbortController().signal,
      deps: { fetchFn }
    })
    expect(res.state).toBe('failed')
    if (res.state === 'failed') expect(res.message).toContain('boom')
  })

  it('远端已完成但缺结果地址 → result_missing（保留任务待修正配置后续查）', async () => {
    const fetchFn = (async () =>
      new Response(JSON.stringify({ status: 'completed' }), { status: 200 })) as unknown as typeof fetch
    const res = await pollVideoTaskOnce({
      channel: channel(),
      taskId: 't-1',
      signal: new AbortController().signal,
      deps: { fetchFn }
    })
    expect(res.state).toBe('result_missing')
  })

  it('台账轮询地址与当前渠道不同源 → 拒绝（防 API Key 被带出）', async () => {
    const fetchFn = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch
    await expect(
      pollVideoTaskOnce({
        channel: channel(),
        taskId: 't-1',
        pollUrl: 'https://evil.example.net/v1/videos/t-1',
        signal: new AbortController().signal,
        deps: { fetchFn }
      })
    ).rejects.toThrow(/不同源/)
  })
})

/** 合法 ImageGenConfig：normalizeImageGenConfig 会把平铺字段镜像到 channels[0]，必须一起给 */
function imageConfig(partial: Partial<ImageGenChannel> = {}): never {
  const ch = channel(partial)
  return {
    enabled: true,
    baseUrl: ch.baseUrl,
    apiKey: ch.apiKey,
    model: ch.model,
    editModel: '',
    defaultSize: '1024x1024',
    channels: [ch]
  } as never
}

describe('buildVideoResumeHint · 轮次开始注入的续查提醒', () => {
  it('没有视频渠道或没有未完成任务时不注入', () => {
    const root = tempRoot()
    expect(buildVideoResumeHint(root, undefined)).toBe('')
    upsertVideoTaskLedger(root, taskEntry())
    expect(buildVideoResumeHint(root, imageConfig({ video: { enabled: false } }))).toBe('')
  })

  it('有视频渠道且有未完成任务 → 提醒先续查、不要重复提交', () => {
    const root = tempRoot()
    upsertVideoTaskLedger(root, taskEntry({ taskId: 'task-abc' }))
    const hint = buildVideoResumeHint(root, imageConfig())
    expect(hint).toContain('task-abc')
    expect(hint).toContain('resume_video_tasks')
    expect(hint).toContain('重复扣费')
  })

  it('关闭生图总开关但备用视频渠道启用时仍能注入续查提醒', () => {
    const root = tempRoot()
    upsertVideoTaskLedger(root, taskEntry({ taskId: 'task-decoupled', channelId: 'v-backup' }))
    const cfg = {
      enabled: false,
      baseUrl: '',
      apiKey: '',
      model: '',
      channels: [
        channel({ id: 'primary', enabled: false, video: { enabled: false } }),
        channel({ id: 'v-backup', enabled: true, video: { enabled: true, model: 'kling-v1' } })
      ]
    } as never
    const hint = buildVideoResumeHint(root, cfg)
    expect(hint).toContain('task-decoupled')
  })
})

describe('resolveResumeChannel · 续查按渠道 id 优先', () => {
  it('渠道改名后按 channelId 仍能找回', () => {
    const renamed = channel({ id: 'c1', name: '新名字' })
    const task = taskEntry({ channelId: 'c1', channelName: '旧名字' })
    expect(resolveResumeChannel(task, [renamed])?.id).toBe('c1')
  })

  it('旧台账无 channelId 时回退按名匹配', () => {
    const c = channel({ id: 'c1', name: '渠道1' })
    const task = taskEntry({ channelName: '渠道1' })
    expect(resolveResumeChannel(task, [c])?.id).toBe('c1')
  })

  it('id 与名都对不上时返回 undefined', () => {
    const task = taskEntry({ channelId: 'c9', channelName: '不存在' })
    expect(resolveResumeChannel(task, [channel({ id: 'c1', name: '渠道1' })])).toBeUndefined()
  })

  it('channelId 随台账持久化', () => {
    const root = tempRoot()
    upsertVideoTaskLedger(root, taskEntry({ channelId: 'c1' }))
    expect(readVideoTaskLedger(root)[0].channelId).toBe('c1')
  })
})
