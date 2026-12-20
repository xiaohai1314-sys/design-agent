import { execFile } from 'node:child_process'
import { buildChildEnv, redactSecrets } from '@shared/childEnv'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { z } from 'zod'
import { DynamicStructuredTool } from '../modelAdapter'
import { TOOL_NAMES } from './toolNames'

const execFileAsync = promisify(execFile)

export interface ProjectChangeParams {
  rootDir: string
  profilePath: string
  skillsRoot: string
  pythonExe: string
  signal?: AbortSignal
}

interface ChangeResult {
  schema?: string
  ok?: boolean
  action?: string
  version_id?: string
  affected?: Array<{ path: string; kind: string; reason: string; exists?: boolean }>
  modified?: Array<{ path: string; kind?: string }>
  stale?: string[]
  restored?: string[]
  skipped?: string[]
  warnings?: string[]
  errors?: string[]
  versions?: Array<{ version_id: string; created_at?: string; change?: unknown; modified?: string[]; stale?: string[] }>
  [key: string]: unknown
}

async function runProjectChange(params: ProjectChangeParams, args: string[]): Promise<ChangeResult> {
  const script = join(params.skillsRoot, 'cad', 'scripts', 'project_change.py')
  try {
    const result = await execFileAsync(
      params.pythonExe,
      [script, '--root', params.rootDir, '--profile', params.profilePath, ...args],
      {
        cwd: params.rootDir,
        windowsHide: true,
        encoding: 'utf8',
        signal: params.signal,
        timeout: 120_000,
        maxBuffer: 8 * 1024 * 1024,
        env: buildChildEnv(process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' })
      }
    )
    return JSON.parse(result.stdout.trim()) as ChangeResult
  } catch (error) {
    if (params.signal?.aborted) throw error
    const failure = error as { stdout?: string; stderr?: string; message?: string }
    if (failure.stdout?.trim()) {
      try {
        return JSON.parse(failure.stdout.trim()) as ChangeResult
      } catch {
        /* fallthrough */
      }
    }
    return { ok: false, errors: [redactSecrets(failure.stderr?.trim() || failure.message || '设计变更执行失败')] }
  }
}

function formatResult(result: ChangeResult): string {
  if (result.ok === false) {
    return `设计变更未执行：${(result.errors ?? ['未知错误']).join('；')}`
  }
  const lines: string[] = []
  if (result.action === 'list') {
    const versions = result.versions ?? []
    lines.push(versions.length ? `共有 ${versions.length} 个变更版本：` : '还没有变更版本。')
    for (const version of versions) {
      lines.push(`- ${version.version_id}（${version.created_at ?? '时间未知'}）：修改 ${(version.modified ?? []).join('、') || '无'}；待更新 ${(version.stale ?? []).length} 项`)
    }
    return lines.join('\n')
  }
  if (result.action === 'rollback') {
    const restored = result.restored ?? []
    const skipped = result.skipped ?? []
    const warnings = result.warnings ?? []
    lines.push(`已回滚版本 ${result.version_id}：恢复 ${restored.join('、') || '无文件'}`)
    if (skipped.length) lines.push(`跳过恢复（保留当前内容）：${skipped.join('、')}`)
    if (warnings.length) lines.push(`注意：${warnings.join('；')}`)
    if (restored.length && skipped.length) {
      lines.push('本次回滚部分完成：已恢复上述文件，跳过项保留当前内容，请核对后再决定是否处理。')
    }
    return lines.join('\n')
  }
  const affected = result.affected ?? []
  lines.push(
    result.action === 'apply'
      ? `已应用设计变更并创建版本 ${result.version_id}（受影响 ${affected.length} 项，修改 ${(result.modified ?? []).length} 个源文件）。`
      : `设计变更影响分析（受影响 ${affected.length} 项，尚未修改任何文件）：`
  )
  for (const item of affected) {
    lines.push(`- [${item.kind}] ${item.path} —— ${item.reason}`)
  }
  if (result.warnings?.length) lines.push(`注意：${result.warnings.join('；')}`)
  if (result.action === 'apply') {
    const stale = result.stale ?? []
    if (stale.length) {
      lines.push(`以下旧成果已过期，必须重算后才能按最新版交付：${stale.join('、')}`)
    }
    lines.push('后续请按受影响清单重算工程量、报价、汇报与效果图；需要撤销时调用 action=rollback 并传 version_id。')
  } else {
    lines.push('确认无误后调用 action=apply 应用变更并创建版本备份；可用 action=rollback 回滚。')
  }
  return lines.join('\n')
}

export function createProjectChangeTool(params: ProjectChangeParams): DynamicStructuredTool {
  return new DynamicStructuredTool({
    name: TOOL_NAMES.PROJECT_CHANGE,
    description:
      '项目设计变更联动：预览或应用层高（storey_height_mm，可选 level 指定楼层）与材料（material_change.from/to）变更，列出受影响的平面、整楼、工程量、报价、汇报和效果图；apply 会创建版本备份并更新项目档案/平面数据，rollback 可恢复到指定版本，list 列出变更版本。' +
      '应用后 stale 中的旧成果不能当作最新版交付，必须按清单重算；修改层高时保留非统一层高的矮墙与人工修改。',
    schema: z.object({
      action: z.enum(['preview', 'apply', 'rollback', 'list']).describe('preview 预览影响；apply 应用并建版本；rollback 回滚；list 查看版本'),
      change: z
        .object({
          storey_height_mm: z.number().positive().optional().describe('目标层高 mm'),
          level: z.number().int().optional().describe('只改指定楼层（整楼数据按楼层匹配）；不传表示统一层高'),
          material_change: z
            .object({ from: z.string().min(1), to: z.string().min(1) })
            .optional()
            .describe('材料替换，如 { from: "石材", to: "铝板" }'),
          note: z.string().optional().describe('变更说明')
        })
        .optional()
        .describe('变更内容；preview/apply 需要'),
      version_id: z.string().optional().describe('rollback 时指定版本；apply 时也可指定新版本号')
    }),
    func: async ({ action, change, version_id }) => {
      const args = ['--action', action]
      if (change) args.push('--change', JSON.stringify(change))
      if (version_id) args.push('--version-id', version_id)
      const result = await runProjectChange(params, args)
      return formatResult(result)
    }
  })
}
