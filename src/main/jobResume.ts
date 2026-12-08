import type { CalibrationBuildPayload } from '@shared/ipc'
import type { JobRecord } from '@shared/jobs'
import type { JobReport } from './jobManager'
import type { MainIpcDeps } from './ipc/types'
import {
  cancelClipModelDownload,
  downloadClipModel,
  rebuildInspirationIndex
} from './inspirationModelService'

/** 支持启动续跑的任务类型（输入已持久化在账本 input 里；视频任务有自己的续查工具） */
const RESUMABLE_KINDS = new Set([
  'inspiration-rebuild',
  'clip-download',
  'calibration-build',
  'regulation-corpus-update',
  'skill-sync'
])

const RESUME_DELAY_MS = 5000

/**
 * 启动续跑：应用起来 5 秒后（不抢首帧与首轮配置加载）扫描账本，
 * 把上次退出时中断、且持久化了 input 的任务重新执行。
 * 没有 input 的旧记录保持 interrupted，JobDock 如实展示「上次未完成」。
 */
export function scheduleJobResume(deps: MainIpcDeps): void {
  const timer = setTimeout(() => {
    void resumeInterruptedJobs(deps)
  }, RESUME_DELAY_MS)
  timer.unref?.()
}

export async function resumeInterruptedJobs(deps: MainIpcDeps): Promise<void> {
  for (const job of deps.jobManager.list()) {
    if (job.status !== 'interrupted' || !RESUMABLE_KINDS.has(job.kind)) continue
    if (job.input === undefined) continue
    await runResumedJob(deps, job).catch(() => undefined)
  }
}

async function runResumedJob(deps: MainIpcDeps, job: JobRecord): Promise<void> {
  const jm = deps.jobManager
  const input = (job.input ?? {}) as Record<string, unknown>
  // 续跑的任务重新可取消：取消后按 cancelled 落定，而不是误报 failed
  let cancelled = false
  const resumed = jm.resume(job.id, {
    cancellable:
      job.kind === 'clip-download' ||
      job.kind === 'calibration-build' ||
      job.kind === 'regulation-corpus-update'
  })
  if (!resumed) return
  const report = (p: JobReport): void => jm.report(job.id, p)

  try {
    switch (job.kind) {
      case 'inspiration-rebuild': {
        const result = await rebuildInspirationIndex({
          folder: String(input.folder ?? ''),
          clipModelDir: input.clipModelDir ? String(input.clipModelDir) : undefined,
          onProgress: (p) => {
            const total = p.total ?? 0
            const done = p.done ?? 0
            const step =
              p.phase === 'scan'
                ? '扫描灵感库目录…'
                : p.phase === 'write'
                  ? '写入索引…'
                  : `计算图文向量 ${done}/${total || '?'}`
            report({ step, progress: total > 0 ? (done / total) * 100 : undefined })
          }
        })
        if (!result.ok) throw new Error(result.error ?? '灵感库索引重建失败')
        break
      }
      case 'clip-download': {
        jm.registerCanceller(job.id, () => {
          cancelled = true
          cancelClipModelDownload()
        })
        await downloadClipModel(
          {
            modelDir: String(input.modelDir ?? ''),
            mirror: input.mirror as 'huggingface' | 'hf-mirror' | 'custom' | undefined,
            customUrl: typeof input.customUrl === 'string' ? input.customUrl : undefined
          },
          (p) => report({ step: `下载 ${p.file}`, progress: p.overallRatio * 100 })
        )
        break
      }
      case 'calibration-build': {
        jm.registerCanceller(job.id, () => {
          cancelled = true
          deps.calibrationService.cancelAll()
        })
        report({ step: '正在续跑校准构建…' })
        const result = await deps.calibrationService.build(
          input.payload as CalibrationBuildPayload,
          String(input.workRoot ?? '')
        )
        jm.finish(job.id, 'succeeded', { artifactPath: result.outputPath })
        return
      }
      case 'regulation-corpus-update': {
        const service = deps.regulationCorpusService
        if (!service) throw new Error('语料服务未初始化')
        // 续跑没有 track 的 controller：本地建一个，取消时中止下载并如实落 cancelled
        const controller = new AbortController()
        jm.registerCanceller(job.id, () => {
          cancelled = true
          controller.abort()
        })
        const result = await service.update(
          typeof input.manifestUrl === 'string' ? input.manifestUrl : undefined,
          {
            signal: controller.signal,
            onProgress: (p) =>
              report({
                step:
                  p.phase === 'download'
                    ? `下载语料 ${p.done}/${p.total}${p.file ? `：${p.file}` : ''}`
                    : `替换语料文件 ${p.done}/${p.total}`,
                progress: p.total > 0 ? (p.done / p.total) * 100 : undefined
              })
          }
        )
        if (!result.ok) throw new Error(result.error ?? '语料更新失败')
        break
      }
      case 'skill-sync': {
        const service = deps.skillSyncService
        if (!service) throw new Error('技能同步服务未初始化')
        const state = await service.syncNow()
        if (state.status === 'error') throw new Error(state.error ?? '技能同步失败')
        break
      }
      default:
        return
    }
    jm.finish(job.id, cancelled ? 'cancelled' : 'succeeded')
  } catch (err) {
    jm.finish(job.id, cancelled ? 'cancelled' : 'failed', {
      error: err instanceof Error ? err.message : String(err)
    })
  }
}
