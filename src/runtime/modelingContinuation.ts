import { resolve } from 'node:path'
import { TOOL_NAMES } from './tools/toolNames'
import { isModelArtifact } from './modelingRoute'

/** Bounded continuation after the automatic model tool; ordinary chat never enters this state. */
export class ModelingContinuation {
  private pending = new Map<string, { ready: boolean; blockers: string[]; input?: string }>()
  private nudges = 0
  constructor(private rootDir = process.cwd()) {}

  get active(): boolean { return this.pending.size > 0 }

  private key(path: string): string {
    const absolute = resolve(this.rootDir, path.trim().replace(/^\/(?=[a-z]:[\\/])/i, ''))
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute
  }

  incomplete(): string {
    return ['自动建模尚未交付。', ...[...this.pending].map(([path, report]) =>
      path + ' ' + (report.ready ? '网格验收通过，尚未完成交付。' : report.blockers.slice(0, 5).join('，'))
    )].join('\n')
  }

  failed(name: string, args: Record<string, unknown>, error: string): void {
    if (name === TOOL_NAMES.AUTO_MODEL_PLAN && typeof args.plan_path === 'string') {
      this.record(name, args, { inputPath: args.plan_path, blockers: [error] })
    }
    if (name === TOOL_NAMES.DELIVER && Array.isArray(args.items)) {
      for (const item of args.items) {
        const report = typeof item?.path === 'string' && this.pending.get(this.key(item.path))
        if (report) {
          report.ready = false
          report.blockers = [error.slice(0, 600)]
        }
      }
    }
  }

  record(name: string, args: Record<string, unknown>, data: unknown): void {
    if (name === TOOL_NAMES.AUTO_MODEL_PLAN && data && typeof data === 'object') {
      const report = data as { modelPath?: string; jobDir?: string; inputPath?: string; readyToDeliver?: boolean; blockers?: string[] }
      const input = report.inputPath && this.key(report.inputPath)
      if (input) {
        for (const [path, old] of this.pending) if (old.input === input) this.pending.delete(path)
      }
      const key = report.modelPath ?? report.jobDir ?? input
      if (key) this.pending.set(this.key(key), {
        input,
        ready: report.readyToDeliver === true,
        blockers: Array.isArray(report.blockers) ? report.blockers : ['缺少建模验收结果']
      })
    }
    if (name === TOOL_NAMES.DELIVER && Array.isArray(args.items)) {
      for (const item of args.items as Array<{ path?: string; replaces_plan_path?: string }>) {
        if (item.path) this.pending.delete(this.key(item.path))
        if (item.replaces_plan_path && item.path && isModelArtifact(item.path)) {
          const input = this.key(item.replaces_plan_path)
          for (const [path, report] of this.pending) {
            if (!report.ready && report.input === input) this.pending.delete(path)
          }
        }
      }
    }
  }

  next(): string | null {
    if (!this.pending.size || this.nudges >= 2) return null
    this.nudges++
    const ready = [...this.pending].filter(([, report]) => report.ready).map(([path]) => path)
    const failed = [...this.pending].filter(([, report]) => !report.ready)
    return [
      '（系统建模续跑）用户要求自动完成，当前建模任务还没有交付结果。',
      ...(ready.length ? [`这些模型数值验收已通过，请立即调用 deliver：${JSON.stringify(ready)}。`] : []),
      ...failed.map(([path, report]) => `${path} 未通过：${report.blockers.slice(0, 12).join('；')}。请定点修源数据后重调 auto_model_plan，或切换宿主建模并完整验收。`),
      '不要仅回复计划或询问是否继续；若确因缺关键输入、宿主不可用或两轮未收敛而无法完成，请明确报告具体阻断和未完成状态，不得声称交付。'
    ].join('\n')
  }
}
