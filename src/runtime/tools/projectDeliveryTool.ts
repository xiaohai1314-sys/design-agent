import { execFile } from 'node:child_process'
import { buildChildEnv, redactSecrets } from '@shared/childEnv'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import { TOOL_NAMES } from './toolNames'
import { resolveTarget } from './workspaceTools'

const execFileAsync = promisify(execFile)

export interface ProjectDeliveryToolParams {
  rootDir: string
  skillsRoot: string
  pythonExe: string
  projectProfileFile?: string
  signal?: AbortSignal
}

/**
 * project_delivery：项目自动交付中心。
 * 复用 report-pack 七阶段检查，检查缺件与版本错配/过期旧成果，按约定命名归档并生成交付目录。
 */
export function createProjectDeliveryTool(params: ProjectDeliveryToolParams): DynamicStructuredTool {
  return new DynamicStructuredTool({
    name: TOOL_NAMES.PROJECT_DELIVERY,
    description:
      '项目自动交付中心：检查方案汇报七阶段缺件，识别旧版报价/工程量/汇报引用错配（旧版报价替换当前文件会指出错配文件与重建步骤），' +
      '检查设计变更后未重算的过期旧成果；全部通过后按「<项目名>_<日期>_<版本>/<项目名>_<类别>_<序号>.<扩展名>」自动命名归档，' +
      '生成 delivery-manifest.json 与 交付目录.md。存在阻断项时不归档；dry_run=true 只检查不写文件。' +
      '归档后的正式文件仍用 deliver 交付给用户。',
    schema: z.object({
      report_dir: z.string().optional().describe('汇报工作目录，默认 .design-agent/report'),
      plan: z.string().optional().describe('plan.json 或 building.json 路径，默认 <report_dir>/plan.json'),
      profile: z.string().optional().describe('项目档案路径，默认 <report_dir>/project.json'),
      with_quote: z.boolean().optional().describe('是否要求报价单（quote*.xlsx）'),
      skip: z.array(z.number().int().min(1).max(7)).optional().describe('按用户要求跳过的阶段号'),
      name: z.string().optional().describe('项目名，用于交付命名；默认读取项目档案 name/title'),
      out_dir: z.string().optional().describe('归档根目录，默认工作区下的「交付归档」'),
      version: z.string().optional().describe('版本号，如 v1；不传时自动递增'),
      dry_run: z.boolean().optional().describe('只检查与演练，不写归档目录')
    }),
    func: async ({ report_dir, plan, profile, with_quote, skip, name, out_dir, version, dry_run }) => {
      const rootDir = params.rootDir
      const script = join(params.skillsRoot, 'report-pack', 'scripts', 'project_delivery.py')
      const reportDir = report_dir?.trim()
        ? resolveTarget(rootDir, report_dir.trim(), [])
        : join(rootDir, '.design-agent', 'report')
      const args = ['--root', rootDir, '--report-dir', reportDir]
      if (plan?.trim()) args.push('--plan', resolveTarget(rootDir, plan.trim(), []))
      if (profile?.trim()) args.push('--profile', resolveTarget(rootDir, profile.trim(), []))
      else if (params.projectProfileFile) args.push('--profile', params.projectProfileFile)
      if (with_quote) args.push('--with-quote')
      if (skip && skip.length > 0) args.push('--skip', skip.join(','))
      if (name?.trim()) args.push('--name', name.trim())
      if (out_dir?.trim()) args.push('--out-dir', resolveTarget(rootDir, out_dir.trim(), []))
      if (version?.trim()) args.push('--version', version.trim())
      if (dry_run) args.push('--dry-run')
      try {
        const { stdout, stderr } = await execFileAsync(params.pythonExe, [script, ...args], {
          cwd: rootDir,
          encoding: 'utf8',
          windowsHide: true,
          maxBuffer: 16 * 1024 * 1024,
          timeout: 180000,
          signal: params.signal,
          env: buildChildEnv(process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' })
        })
        return [stdout, stderr].filter(Boolean).join('\n').trim()
      } catch (error) {
        if (params.signal?.aborted) throw error
        const failure = error as { code?: number | string; stdout?: string; stderr?: string; message?: string }
        // 退出码 1 表示「尚不能交付」，脚本已输出完整阻断项与重建步骤，属于正常检查结果
        if (failure.code === 1 && failure.stdout?.trim()) return failure.stdout.trim()
        const text = [failure.stdout ?? '', failure.stderr ?? ''].filter(Boolean).join('\n').trim()
        throw new Error(redactSecrets(text) || failure.message || '项目交付中心执行失败')
      }
    }
  })
}
