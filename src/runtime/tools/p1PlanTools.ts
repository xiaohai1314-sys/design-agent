import { execFile } from 'node:child_process'
import { buildChildEnv, redactSecrets } from '@shared/childEnv'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import { TOOL_NAMES } from './toolNames'
import { resolveTarget } from './workspaceTools'

const execFileAsync = promisify(execFile)

export interface P1PlanToolParams {
  rootDir: string
  skillsRoot: string
  pythonExe: string
  projectProfileFile?: string
  allowedReadPaths?: string[]
  signal?: AbortSignal
}

function makeRunner(params: P1PlanToolParams) {
  const scriptDir = join(params.skillsRoot, 'cad', 'scripts')
  const reportsDir = join(params.rootDir, '.design-agent', 'report')
  const plansDir = join(params.rootDir, '.design-agent', 'plans')
  const inside = (value: string | undefined, label: string, allowAttachments = false): string => {
    if (!value?.trim()) throw new Error(`缺少 ${label}`)
    return resolveTarget(params.rootDir, value.trim(), allowAttachments ? (params.allowedReadPaths ?? []) : [])
  }
  const outPathOf = (value: string | undefined, fallback: string, allowedExts: string[]): string => {
    const target = value?.trim() ? inside(value, 'out') : fallback
    if (!allowedExts.some((ext) => target.toLowerCase().endsWith(ext))) {
      throw new Error(`out 只能是 ${allowedExts.join(' / ')} 文件`)
    }
    return target
  }
  async function run(script: string, args: string[]): Promise<string> {
    try {
      const { stdout, stderr } = await execFileAsync(
        params.pythonExe,
        [join(scriptDir, script), ...args],
        {
          cwd: params.rootDir,
          encoding: 'utf8',
          windowsHide: true,
          maxBuffer: 24 * 1024 * 1024,
          timeout: 300000,
          signal: params.signal,
          env: buildChildEnv(process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' })
        }
      )
      return [stdout, stderr].filter(Boolean).join('\n').trim()
    } catch (error) {
      if (params.signal?.aborted) throw error
      const failure = error as { code?: number | string; stdout?: string; stderr?: string; message?: string }
      const text = [failure.stdout ?? '', failure.stderr ?? ''].filter(Boolean).join('\n').trim()
      // 退出码 1 表示「检查完成但存在不满足项/无可推荐方案」，脚本已输出完整结果，不是执行失败
      if (failure.code === 1 && failure.stdout?.trim()) return failure.stdout.trim()
      throw new Error(redactSecrets(text) || failure.message || `${script} 执行失败`)
    }
  }
  return { inside, outPathOf, run, reportsDir, plansDir }
}

export function createP1PlanTools(params: P1PlanToolParams): DynamicStructuredTool[] {
  const { inside, outPathOf, run, reportsDir, plansDir } = makeRunner(params)

  const schemesTool = new DynamicStructuredTool({
    name: TOOL_NAMES.PLAN_SCHEMES,
    description:
      '多方案自动生成与评估：按同一份任务书（硬约束 + 指标权重）从基准平面自动生成多套候选方案（或评估已有候选平面），' +
      '先检查硬约束（面积上下限、房间数、必需功能、层高、预算上限），再按指标排序，输出推荐方案、取舍说明与淘汰原因。' +
      '任务书 JSON 格式见 cad 技能 plan_schemes.py 说明；用户要求「做几套方案对比/多方案选型」时使用，' +
      '不能用缺价或残缺报价宣称满足预算。',
    schema: z.object({
      brief: z.string().describe('任务书 JSON 路径（design-agent/scheme-brief@1）'),
      base_plan: z.string().optional().describe('基准 plan.json；配合任务书 variants 自动生成候选方案'),
      candidates: z.array(z.string()).optional().describe('额外候选 plan.json 路径（也可写在任务书 candidates 中）'),
      out_dir: z.string().optional().describe('自动生成候选平面的输出目录，默认 .design-agent/plans/schemes'),
      out: z.string().optional().describe('评估报告 JSON 输出路径，默认 .design-agent/report/scheme-evaluation.json')
    }),
    func: async ({ brief, base_plan, candidates, out_dir, out }) => {
      const briefPath = inside(brief, 'brief', true)
      const outPath = outPathOf(out, join(reportsDir, 'scheme-evaluation.json'), ['.json'])
      const outDir = out_dir?.trim() ? inside(out_dir, 'out_dir') : join(plansDir, 'schemes')
      const args = ['--brief', briefPath, '--out', outPath, '--out-dir', outDir]
      if (base_plan?.trim()) args.push('--base-plan', inside(base_plan, 'base_plan'))
      for (const plan of candidates ?? []) {
        args.push('--candidate', inside(plan, 'candidates', true))
      }
      const text = await run('plan_schemes.py', args)
      return [text, `- 评估报告：${outPath.replace(/\\/g, '/')}`].filter(Boolean).join('\n')
    }
  })

  const budgetTool = new DynamicStructuredTool({
    name: TOOL_NAMES.PLAN_BUDGET,
    description:
      '限额设计：按平面工程量与单价表核对项目预算（budget 或项目档案 budget.total），报价完整且不超预算才算满足；' +
      '超预算时给出材料/工艺替代项、节省金额与影响；报价缺项、无单价或零价时状态为 incomplete，' +
      '不得宣称满足预算。替代项可来自单价表的 alternatives 字段或 alternatives 文件。',
    schema: z.object({
      plan: z.string().describe('plan.json 或 building.json 路径（工作区内）'),
      prices: z.string().optional().describe('单价表 JSON 路径；不传时使用项目档案同目录单价库或仅提示缺单价'),
      budget: z.number().positive().optional().describe('预算限额（元）；不传时读取 profile 的 budget.total'),
      profile: z.string().optional().describe('项目档案 project.json 路径；不传时使用当前项目档案'),
      alternatives: z.string().optional().describe('替代项 JSON 路径（design-agent/budget-alternatives@1）'),
      out: z.string().optional().describe('报告 JSON 输出路径，默认 .design-agent/report/budget-check.json')
    }),
    func: async ({ plan, prices, budget, profile, alternatives, out }) => {
      const planPath = inside(plan, 'plan')
      const outPath = outPathOf(out, join(reportsDir, 'budget-check.json'), ['.json'])
      const args = ['--plan', planPath, '--out', outPath]
      if (prices?.trim()) args.push('--prices', inside(prices, 'prices', true))
      if (budget !== undefined) args.push('--budget', String(budget))
      if (profile?.trim()) args.push('--profile', inside(profile, 'profile', true))
      else if (params.projectProfileFile && existsSync(params.projectProfileFile)) args.push('--profile', params.projectProfileFile)
      if (alternatives?.trim()) args.push('--alternatives', inside(alternatives, 'alternatives', true))
      const text = await run('plan_budget.py', args)
      return [text, `- 核对报告：${outPath.replace(/\\/g, '/')}`].filter(Boolean).join('\n')
    }
  })

  const clashTool = new DynamicStructuredTool({
    name: TOOL_NAMES.PLAN_CLASH,
    description:
      '跨专业碰撞检查：检查梁与风管、管线与洞口等跨专业构件的空间冲突（输入 design-agent/clash-model@1 构件 JSON），' +
      '每条冲突带构件编号、楼层、重叠坐标中心/包围盒与可定位视图；传 previous 上次报告时区分新增 / 仍存在 / 已消除。' +
      '默认检查 beam:duct 与 pipe:opening 两组，可用 rules 追加或调整；同时导出可在 3D 预览点击构件回查碰撞的 GLB 白模。',
    schema: z.object({
      model: z.string().describe('构件模型 JSON 路径（design-agent/clash-model@1）'),
      previous: z.string().optional().describe('上次检查报告 JSON，用于复检差异'),
      rules: z.string().optional().describe('碰撞配对，如 beam:duct,pipe:opening'),
      min_volume: z.number().optional().describe('最小重叠体积 mm³，默认 1'),
      out: z.string().optional().describe('报告 JSON 输出路径，默认 .design-agent/report/clash-check.json'),
      glb: z.string().optional().describe('碰撞三维白模 GLB 输出路径，默认 .design-agent/report/clash-model.glb')
    }),
    func: async ({ model, previous, rules, min_volume, out, glb }) => {
      const modelPath = inside(model, 'model', true)
      const outPath = outPathOf(out, join(reportsDir, 'clash-check.json'), ['.json'])
      const glbPath = glb?.trim()
        ? outPathOf(glb, join(reportsDir, 'clash-model.glb'), ['.glb'])
        : join(reportsDir, 'clash-model.glb')
      const args = ['--model', modelPath, '--out', outPath, '--glb', glbPath]
      if (previous?.trim()) args.push('--previous', inside(previous, 'previous', true))
      if (rules?.trim()) args.push('--rules', rules.trim())
      if (min_volume !== undefined) args.push('--min-volume', String(min_volume))
      const text = await run('clash_check.py', args)
      return [text, `- 检查报告：${outPath.replace(/\\/g, '/')}`, `- 三维白模：${glbPath.replace(/\\/g, '/')}`].filter(Boolean).join('\n')
    }
  })

  const feedbackTool = new DynamicStructuredTool({
    name: TOOL_NAMES.CLIENT_FEEDBACK,
    description:
      '客户意见自动整改：把聊天截图/纪要/PDF 批注中提取出的意见（items 数组或 input 文件）转成可定位修改项，' +
      '自动合并重复意见、把同一位置同一对象的互斥要求单列（不自动合并），生成整改前后对照表与台账 JSON。' +
      '位置会按 plan.json 的房间名匹配到房间编号与坐标；PDF 批注保留 page/rect。聊天截图/PDF 原文先用 read_file/文档工具或视觉模型读取后填入 items。',
    schema: z.object({
      items: z
        .array(
          z.object({
            source: z.enum(['chat', 'chat_screenshot', 'minutes', 'pdf_annotation', 'site', 'other']).optional(),
            text: z.string().min(1).describe('意见原文'),
            location: z.string().optional().describe('明确的位置/房间名；不传时从原文解析'),
            before: z.string().optional().describe('整改前现状描述'),
            after: z.string().optional().describe('整改后要求描述'),
            page: z.number().int().optional().describe('PDF 批注页码'),
            rect: z.array(z.number()).optional().describe('PDF 批注矩形 [x,y,w,h]'),
            file: z.string().optional().describe('来源文件路径'),
            status: z.string().optional().describe('整改状态，默认 pending')
          })
        )
        .optional()
        .describe('意见列表；与 input 二选一'),
      input: z.string().optional().describe('意见 JSON 或纯文本路径（每行一条）；与 items / pdf_files 可组合'),
      pdf_files: z.array(z.string()).optional().describe('PDF 批注文件路径列表；自动读取批注内容、页码、矩形与作者'),
      plan: z.string().optional().describe('plan.json 路径，用于把意见定位到房间与坐标'),
      out: z.string().optional().describe('台账 JSON 输出路径，默认 .design-agent/report/client-feedback.json'),
      report: z.string().optional().describe('Markdown 对照表输出路径，默认 .design-agent/report/客户意见整改对照表.md')
    }),
    func: async ({ items, input, plan, pdf_files, out, report }) => {
      if ((!items || items.length === 0) && !input?.trim() && (!pdf_files || pdf_files.length === 0)) {
        throw new Error('需要提供 items、input 或 pdf_files')
      }
      const outPath = outPathOf(out, join(reportsDir, 'client-feedback.json'), ['.json'])
      const reportPath = report?.trim()
        ? resolveTarget(params.rootDir, report.trim(), [])
        : join(reportsDir, '客户意见整改对照表.md')
      if (!reportPath.toLowerCase().endsWith('.md')) throw new Error('report 必须是 .md 文件')
      const args = ['--out', outPath, '--report', reportPath]
      if (items && items.length > 0) {
        const inputPath = join(reportsDir, 'client-feedback.input.json')
        mkdirSync(reportsDir, { recursive: true })
        writeFileSync(inputPath, JSON.stringify({ items }, null, 2), 'utf8')
        args.push('--input', inputPath)
      } else if (input?.trim()) {
        args.push('--input', inside(input, 'input', true))
      }
      for (const pdf of pdf_files ?? []) {
        args.push('--pdf', inside(pdf, 'pdf_files', true))
      }
      if (plan?.trim()) args.push('--plan', inside(plan, 'plan'))
      const text = await run('client_feedback.py', args)
      return text
    }
  })

  const evidenceTool = new DynamicStructuredTool({
    name: TOOL_NAMES.PLAN_EVIDENCE,
    description:
      '构件证据台账：为每个门窗洞口汇总平面、门窗表、立面校准的来源、楼层/所在墙/沿墙范围与宽高窗台取值，' +
      '标出平面与门窗表尺寸冲突、漏项、数量不符与表外洞口；结果可回查模型中的窗来自哪份资料。' +
      'plan.json 已内嵌 opening_evidence 时可直接使用；给 source 会重新解析图纸里的门窗表。',
    schema: z.object({
      plan: z.string().describe('plan.json 或 building.json 路径（工作区内）'),
      source: z.string().optional().describe('含门窗表的 DWG/DXF 路径；不给时使用 plan 内嵌 opening_evidence'),
      frame: z.string().optional().describe('门窗表图幅编号（如 frame-3）'),
      tolerance: z.number().optional().describe('尺寸容差 mm，默认 20'),
      out: z.string().optional().describe('证据 JSON 输出路径，默认 .design-agent/report/component-evidence.json')
    }),
    func: async ({ plan, source, frame, tolerance, out }) => {
      const planPath = inside(plan, 'plan')
      const outPath = outPathOf(out, join(reportsDir, 'component-evidence.json'), ['.json'])
      const args = ['--plan', planPath, '--out', outPath]
      if (source?.trim()) args.push('--source', inside(source, 'source', true))
      if (frame?.trim()) args.push('--frame', frame.trim())
      if (tolerance !== undefined) args.push('--tolerance', String(tolerance))
      const text = await run('plan_evidence.py', args)
      return [text, `- 证据台账：${outPath.replace(/\\/g, '/')}`].filter(Boolean).join('\n')
    }
  })

  return [schemesTool, budgetTool, clashTool, feedbackTool, evidenceTool]
}
