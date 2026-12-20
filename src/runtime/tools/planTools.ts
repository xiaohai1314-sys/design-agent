import { execFile } from 'node:child_process'
import { buildChildEnv, redactSecrets } from '@shared/childEnv'
import { promisify } from 'node:util'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import { editedPlanPath, planStem } from '@shared/planPaths'
import type { PlanReviewAnswer } from '@shared/protocol'
import { loadProjectProfile, resolveStoreyHeight } from '../projectProfile'
import { resolveToolCallId } from './callId'
import { TOOL_NAMES } from './toolNames'
import { resolveTarget } from './workspaceTools'

const execFileAsync = promisify(execFile)
/** 内联进上下文的 JSON 上限，超过就只回路径，让模型自己 read_file */
const MAX_INLINE_JSON = 24 * 1024

interface RunResult {
  code: number
  text: string
}

/**
 * plan 工具组：把 cad 技能里「平面提取 / 楼层合并 / 规范初查 / 工程量」四个脚本封成结构化工具。
 *
 * 和 execute 的区别：参数是类型化的、路径只能在工作区内、输出是解析后的 JSON 摘要而不是一屏文本；
 * 脚本只写 .design-agent/plans 下的派生产物，所以不弹审批。
 */
export function createPlanTools(params: {
  rootDir: string
  pythonExe: string
  skillsRoot: string
  signal?: AbortSignal
  /** 用户上传的附件（桌面/下载目录）只读白名单，允许作为输入文件读取 */
  allowedReadPaths?: string[]
  projectProfileFile?: string
  /** 弹出平面审核框并等用户确认；不给（如子智能体）就不提供 review_plan */
  waitForPlanReview?: (toolCallId: string, planPath: string, prepPath: string, hint: string) => Promise<PlanReviewAnswer>
}): DynamicStructuredTool[] {
  const scriptDir = join(params.skillsRoot, 'cad', 'scripts')
  const plansDir = join(params.rootDir, '.design-agent', 'plans')

  const inside = (value: string | undefined, label: string, allowAttachments = false): string => {
    if (!value?.trim()) throw new Error(`缺少 ${label}`)
    return resolveTarget(
      params.rootDir,
      value.trim(),
      allowAttachments ? (params.allowedReadPaths ?? []) : []
    )
  }

  /** out 只能写派生产物的扩展名：这几个工具不弹审批，不能让它覆盖工作区里的设计文件 */
  const outPathOf = (value: string, allowed: string[]): string => {
    const target = inside(value, 'out', false)
    if (!allowed.some((ext) => target.toLowerCase().endsWith(ext))) {
      throw new Error(`out 只能是 ${allowed.join(' / ')} 文件`)
    }
    return target
  }

  const defaultOut = (input: string, suffix: string): string => join(plansDir, `${basename(input, extname(input))}${suffix}`)

  async function run(script: string, args: string[]): Promise<RunResult> {
    const options = {
      cwd: params.rootDir,
      encoding: 'utf8' as const,
      windowsHide: true,
      maxBuffer: 24 * 1024 * 1024,
      timeout: 300000,
      signal: params.signal,
      env: buildChildEnv(process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' })
    }
    try {
      const { stdout, stderr } = await execFileAsync(params.pythonExe, [join(scriptDir, script), ...args], options)
      return { code: 0, text: [stdout, stderr].filter(Boolean).join('\n').trim() }
    } catch (error) {
      const failure = error as { code?: number | string; stdout?: string; stderr?: string; message?: string }
      const text = [failure.stdout ?? '', failure.stderr ?? ''].filter(Boolean).join('\n').trim()
      // 非数字退出码（ENOENT/ETIMEDOUT 等）不能伪装成 1：1 在部分工具里是「有结果但不满足」的合法码
      return { code: typeof failure.code === 'number' ? failure.code : -1, text: redactSecrets(text) || failure.message || '执行失败' }
    }
  }

  /** 读回脚本产出的 JSON；太大就只给路径。 */
  function loadJson(path: string): Record<string, unknown> | null {
    if (!existsSync(path)) return null
    try {
      if (statSync(path).size > MAX_INLINE_JSON) return null
      return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    } catch {
      return null
    }
  }

  /**
   * 摘要读取：不设大小上限（digest 只取少量字段，24KB 截断会让真实大图的
   * plan.json / building.json 摘要静默变 null，模型侧完全看不到已生成的结果）。
   * 解析失败才回 null。内联进上下文仍由 render 的 data 大小自然控制。
   */
  function loadJsonForDigest(path: string): Record<string, unknown> | null {
    if (!existsSync(path)) return null
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    } catch {
      return null
    }
  }

  const LAYER_FLAGS: Array<[string, string]> = [
    ['wall_layer', '--wall-layer'],
    ['room_layer', '--room-layer'],
    ['door_layer', '--door-layer'],
    ['window_layer', '--window-layer'],
    ['column_layer', '--column-layer'],
    ['axis_layer', '--axis-layer'],
    ['stair_layer', '--stair-layer'],
    ['railing_layer', '--railing-layer'],
    ['ground_layer', '--ground-layer'],
    ['canopy_layer', '--canopy-layer'],
    ['trim_layer', '--trim-layer']
  ]

  function extractArgs(input: Record<string, unknown>): string[] {
    const args: string[] = []
    if (input.frame) args.push('--frame', String(input.frame))
    if (input.bbox) args.push('--bbox=' + String(input.bbox))
    for (const [key, flag] of LAYER_FLAGS) {
      if (typeof input[key] === 'string' && (input[key] as string).trim()) args.push(flag, (input[key] as string).trim())
    }
    if (input.height) args.push('--height', String(input.height))
    if (input.building_type) args.push('--building-type', String(input.building_type))
    if (input.force) args.push('--force')
    return args
  }

  function readPlan(path: string): Record<string, any> | null {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>
    } catch {
      return null
    }
  }

  const isSameFilePath = (a: string, b: string): boolean => {
    const na = resolve(a)
    const nb = resolve(b)
    return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb
  }

  const resolveHeightFor = (targetPath: string, plan: Record<string, any> | null) => {
    // 整楼 building.json 各层自带独立层高，不得用项目档案里的单值层高统一覆盖所有楼层
    if (String(plan?.schema ?? '').startsWith('design-agent/building@')) {
      return { status: 'confirmed' as const, planStatus: 'confirmed' as const, conflict: false }
    }
    const profile = params.projectProfileFile ? loadProjectProfile(params.projectProfileFile) : null
    if (profile?.plan_file && params.projectProfileFile) {
      const boundPath = isAbsolute(profile.plan_file)
        ? profile.plan_file
        : resolve(dirname(params.projectProfileFile), profile.plan_file)
      // 多层项目档案只绑定某一单层平面时，对其他楼层的 plan.json 按该层自身层高计算，不得套用绑定层层高
      if (!isSameFilePath(boundPath, targetPath)) {
        return resolveStoreyHeight(null, plan)
      }
    }
    return resolveStoreyHeight(profile, plan)
  }

  /** 把档案/平面解析出的有效层高与确认状态透传给脚本，保证档案、工程量、规则检查引用同一版参数 */
  const appendHeightArgs = (args: string[], resolved: ReturnType<typeof resolveStoreyHeight>): void => {
    if (resolved.height === undefined) return
    args.push('--storey-height', String(resolved.height), '--height-status', resolved.status)
    if (resolved.source) args.push('--height-source', resolved.source)
  }

  async function revisePlan(target: string, edited: string): Promise<string> {
    const result = await run('plan_revise.py', ['--plan', target, '--edited', edited])
    const report = loadJson(join(dirname(target), `${planStem(target)}.revise.json`))
    return render(result, target, report)
  }

  function digest(plan: Record<string, any>): Record<string, unknown> {
    return {
      schema: plan.schema,
      bounds: plan.bounds,
      storey: plan.storey,
      summary: plan.summary,
      rooms: (plan.rooms ?? []).map((room: any) => ({
        id: room.id,
        name: room.name,
        type: room.type,
        area_m2: room.area_m2,
        confidence: room.confidence
      })),
      failed_checks: (plan.checks ?? []).filter((item: any) => !item.ok),
      assumptions: plan.assumptions,
      warnings: plan.warnings
    }
  }

  function mtimeOf(path: string): number {
    try {
      return statSync(path).mtimeMs
    } catch {
      return 0
    }
  }

  function render(
    result: RunResult,
    outPath: string,
    data: unknown,
    opts?: { allowedNonZeroCodes?: number[]; beforeMtimeMs?: number }
  ): string {
    // 退出码 1/2 不是执行失败：plan_codecheck / plan_furnish 发现不满足项时正常写完
    // 结果文件再以非 0 退出，结果必须照常展示。但只对白名单工具、且必须是本次新写入
    // 的产物（mtime 更新过）才放行——否则脚本崩溃时旧文件会被误报为「输出文件」
    const hasOutput = existsSync(outPath)
    const fresh = hasOutput && (opts?.beforeMtimeMs === undefined || mtimeOf(outPath) > opts.beforeMtimeMs)
    const codeOk =
      (result.code === 0 && hasOutput) ||
      (opts?.allowedNonZeroCodes?.includes(result.code) === true && fresh)
    const parts = codeOk
      ? [result.text, `输出文件：${outPath}`]
      : [result.text, `（脚本退出码 ${result.code}，没有生成结果）`]
    // 失败时磁盘上可能还留着上一次的 JSON：绝不能把它当本轮结果塞给模型
    if (codeOk && data) {
      const json = JSON.stringify(data, null, 1)
      parts.push(
        json.length > MAX_INLINE_JSON ? `${json.slice(0, MAX_INLINE_JSON)}\n…（摘要超长已截断）` : json
      )
    }
    return parts.filter(Boolean).join('\n\n')
  }

  const buildingTypes = ['residential', 'education', 'office', 'medical', 'commercial', 'industrial', 'unknown'] as const

  const extractTool = new DynamicStructuredTool({
    name: TOOL_NAMES.PLAN_EXTRACT,
    description:
      '把 DWG / DXF 平面图提取成结构化 plan.json（墙体、门窗洞口、柱、房间与面积），返回摘要与房间清单。' +
      '施工图里常并排画着各层平面、剖面、立面：先不传 frame 跑一次，仅当其余图幅明确是立剖面或说明时自动选择唯一建筑平面，其他情况按清单逐层传 frame 和独立 out。' +
      '建筑类型建议从项目档案 project.json 的 building_type 传进来，不要每层各猜各的。',
    schema: z.object({
      file: z.string().describe('图纸路径（工作区内，DWG 或 DXF）'),
      frame: z.string().optional().describe('图幅编号，如 "7" 或 "frame-7"；不传时自动选择唯一明确的平面，无法确定时返回图框清单'),
      bbox: z.string().optional().describe('只提取这个范围：x0,y0,x1,y1（与 frame 二选一）'),
      wall_layer: z.string().optional().describe('墙体图层，逗号分隔；自动识别不对时指定'),
      room_layer: z.string().optional().describe('房间轮廓图层（闭合多段线），指定后房间面积比从房间名推断可靠'),
      door_layer: z.string().optional().describe('门图层，逗号分隔'),
      window_layer: z.string().optional().describe('窗图层，逗号分隔'),
      column_layer: z.string().optional().describe('柱图层，逗号分隔'),
      axis_layer: z.string().optional().describe('轴线图层，逗号分隔'),
      stair_layer: z.string().optional().describe('楼梯图层，逗号分隔'),
      railing_layer: z.string().optional().describe('栏杆 / 阳台栏板图层，逗号分隔'),
      ground_layer: z.string().optional().describe('室外场地 / 台阶 / 坡道 / 散水图层，逗号分隔'),
      canopy_layer: z.string().optional().describe('入口雨篷 / 挑板看线图层，逗号分隔'),
      trim_layer: z.string().optional().describe('平面外附装饰壁柱 / 翼墙图层，逗号分隔'),
      height: z.number().optional().describe('层高 mm，默认 2800'),
      building_type: z.enum(buildingTypes).optional().describe('建筑类型，写进 plan.json，规范初查按它选规则库'),
      force: z.boolean().optional().describe('输出文件已人工审核过时也覆盖（人工修改会丢失）；只在用户明确要求重新识别时用'),
      out: z.string().optional().describe('输出到 .design-agent/plans，指定图幅时默认文件名含图幅编号；必须以 .plan.json 结尾')
    }),
    func: async (input) => {
      const source = inside(input.file, 'file', true)
      const frameTag = input.frame ? '.' + input.frame.replace(/[^\w-]/g, '_') : ''
      const outPath = input.out ? outPathOf(input.out, ['.plan.json']) : defaultOut(source, frameTag + '.plan.json')
      const profile = params.projectProfileFile ? loadProjectProfile(params.projectProfileFile) : null
      const profileHeight = resolveStoreyHeight(profile, null).height
      const height = input.height ?? (typeof profileHeight === 'number' && profileHeight > 0 ? profileHeight : undefined)
      const args = [source, '--out', outPath, ...extractArgs({ ...input, height })]
      const result = await run('plan_extract.py', args)
      const plan = loadJsonForDigest(outPath)
      return render(result, outPath, plan ? digest(plan) : null)
    }
  })

  const buildingTool = new DynamicStructuredTool({
    name: TOOL_NAMES.PLAN_BUILDING,
    description:
      '把施工图里的各层平面合并成 building.json（逐层标高、层高、每层完整 plan 及外立面构造校准），供建模时按层堆叠。' +
      'auto=true 按图名认层号（一层 / 二层 / 负一层 / 十一层 / 屋顶层），并自动扫描同图里的立面图 / 剖面图校准真实层高、女儿墙高、外窗窗台高与腰线；' +
      '也可通过 heights 逐层指定层高（如 "1=4500,2=4200,default=3600"），或通过 elev_files 传入独立立面/剖面 DWG/DXF。',
    schema: z.object({
      file: z.string().describe('图纸路径（工作区内）'),
      auto: z.boolean().optional().describe('按图名自动认层号'),
      levels: z.array(z.string()).optional().describe('显式指定，如 ["1=frame-5","2=frame-9","roof=frame-8"]'),
      storey: z.number().optional().describe('统一层高 mm；不传时优先从立面/剖面标高链读取，再退回平面默认值'),
      heights: z.string().optional().describe('逐层指定层高 mm，如 "1=4500,2=4200,default=3600"'),
      elev_frames: z.array(z.string()).optional().describe('同图里的立面/剖面图幅编号，如 ["frame-3","frame-6"]'),
      elev_files: z.array(z.string()).optional().describe('独立的立面/剖面图纸路径列表（工作区内）'),
      no_auto_elev: z.boolean().optional().describe('禁用同图立面/剖面自动扫描'),
      wall_layer: z.string().optional().describe('墙体图层，透传给提取'),
      building_type: z.enum(buildingTypes).optional().describe('建筑类型，写进每一层'),
      out: z.string().optional().describe('输出路径，默认 .design-agent/plans/<图名>.building.json；必须以 .building.json 结尾')
    }),
    func: async ({ file, auto, levels, storey, heights, elev_frames, elev_files, no_auto_elev, wall_layer, building_type, out }) => {
      const source = inside(file, 'file', true)
      const outPath = out ? outPathOf(out, ['.building.json']) : defaultOut(source, '.building.json')
      const args = [source, '--out', outPath]
      if (auto) args.push('--auto')
      for (const level of levels ?? []) args.push('--level', level)
      if (storey) args.push('--storey', String(storey))
      if (heights?.trim()) args.push('--heights', heights.trim())
      for (const ef of elev_frames ?? []) args.push('--elev-frame', ef)
      for (const efile of elev_files ?? []) args.push('--elev-file', inside(efile, 'elev_files', true))
      if (no_auto_elev) args.push('--no-auto-elev')
      if (wall_layer) args.push('--wall-layer', wall_layer)
      if (building_type) args.push('--building-type', building_type)
      const result = await run('plan_building.py', args)
      const building = loadJsonForDigest(outPath)
      const data = building
        ? {
            storey: building.storey,
            elevation_info: building.elevation_info,
            floors: (building.floors as any[] | undefined)?.map((floor) => ({
              level: floor.level,
              name: floor.name,
              height: floor.height,
              elevation: floor.elevation,
              alignment: floor.alignment,
              summary: floor.plan?.summary
            })),
            assumptions: building.assumptions,
            warnings: building.warnings
          }
        : null
      return render(result, outPath, data)
    }
  })

  const checkTool = new DynamicStructuredTool({
    name: TOOL_NAMES.PLAN_CHECK,
    description:
      '按单层 plan.json 做规范初查（房间面积、门洞宽高、层高净高、外窗防护、直接采光），返回问题清单。' +
      '不接受 building.json：多层要对每层的 plan.json 分别调用。' +
      '建筑类型是项目级设置：优先用 building_type 参数，其次用 plan.json 里记的，最后才按房间名猜。' +
      '退出码 0 = 通过或只有需注意；1 = 有不满足项；2 = 没有判定（规则库不覆盖这个建筑类型，或房间没识别全）。' +
      '结论只作初查，正式出结论前要用 retrieve_regulation_chunks 核对现行条文。',
    schema: z.object({
      plan: z.string().describe('单层 plan.json 路径（工作区内）'),
      building_type: z.enum(buildingTypes).optional().describe('建筑类型；不传则用 plan.json 里记的，再没有就按房间名猜'),
      ceiling_height: z.number().optional().describe('吊顶后净高 mm，默认按层高计'),
      rules: z.string().optional().describe('规则 JSON 路径，默认住宅规则库'),
      region: z.string().optional().describe('地区名，套用规则库 regions 里的地方覆盖；规则库未声明该地区时会报错，不要臆造地方限值'),
      mandatory_only: z.boolean().optional().describe('只判强条口径（level=must）的规则')
    }),
    func: async ({ plan, building_type, ceiling_height, rules, region, mandatory_only }) => {
      const target = inside(plan, 'plan')
      if (/\.building\.json$/i.test(target)) {
        return '规范初查只接受单层 plan.json。building.json 里每层的平面在 floors[].plan，请先用 plan_extract 按层提取（或从 building.json 拆出），再逐层调用 plan_check。'
      }
      // 不再硬编码 --no-image：report-pack 约定需要初查标注图，默认让脚本自行产出
      const resolvedHeight = resolveHeightFor(target, loadJsonForDigest(target))
      const args = ['--plan', target]
      appendHeightArgs(args, resolvedHeight)
      if (building_type) args.push('--building-type', building_type)
      if (ceiling_height) args.push('--ceiling-height', String(ceiling_height))
      if (rules) args.push('--rules', inside(rules, 'rules', true))
      if (region) args.push('--region', region)
      if (mandatory_only) args.push('--mandatory-only')
      const outPath = target.replace(/\.plan\.json$|\.json$/, '.codecheck.md')
      const before = mtimeOf(outPath)
      const result = await run('plan_codecheck.py', args)
      const report = loadJsonForDigest(target.replace(/\.plan\.json$|\.json$/, '.codecheck.json'))
      // 退出码 1=有不满足项、2=规则库不覆盖：都算正常产出，但必须是本次新写的报告
      return render(result, outPath, report, { allowedNonZeroCodes: [1, 2], beforeMtimeMs: before })
    }
  })

  const quantityTool = new DynamicStructuredTool({
    name: TOOL_NAMES.PLAN_QUANTITY,
    description:
      '按 plan.json 计算装修工程量（地面、墙面、顶棚、踢脚线、防水、门窗表、墙体体积），可套单价表出报价。' +
      '默认写 .xlsx（报价单 / 房间明细 / 工程量汇总三张表，金额是公式）；out 用 .quote.json 结尾时返回结构化工程量。' +
      '不传 prices 时会自动套用用户在设置里维护的全局单价库；全局库也没有时只算工程量，并在回复里说明没有可用单价表。',
    schema: z.object({
      plan: z.string().describe('plan.json 或 building.json 路径（工作区内）'),
      prices: z.string().optional().describe('单价表 JSON 路径（工作区内）；不传则用全局造价单价库'),
      ceiling_height: z.number().optional().describe('吊顶后净高 mm，默认按层高计'),
      out: z
        .string()
        .optional()
        .describe('输出路径，默认 .design-agent/plans/<图名>.quote.xlsx；只能用 .xlsx 或 .quote.json 结尾（.quote.json 时返回工程量 JSON）')
    }),
    func: async ({ plan, prices, ceiling_height, out }) => {
      const target = inside(plan, 'plan')
      const outPath = out
        ? outPathOf(out, ['.xlsx', '.quote.json'])
        : defaultOut(target.replace(/\.(?:plan|building)\.json$/i, ''), '.quote.xlsx')
      const targetDoc = loadJsonForDigest(target)
      const resolvedHeight = resolveHeightFor(target, targetDoc)
      const args = ['--plan', target, '--out', outPath]
      appendHeightArgs(args, resolvedHeight)
      let priceSource: string | undefined
      if (prices) {
        priceSource = inside(prices, 'prices', true)
      } else {
        // 用户没有指定项目单价表时，回退到设置页维护的全局造价单价库
        const globalLibrary = process.env.DESIGN_AGENT_PRICE_LIBRARY || ''
        if (globalLibrary && existsSync(globalLibrary)) priceSource = globalLibrary
      }
      if (priceSource) args.push('--prices', priceSource)
      if (ceiling_height) args.push('--ceiling-height', String(ceiling_height))
      const result = await run('plan_quantity.py', args)
      const data = outPath.toLowerCase().endsWith('.json') ? loadJson(outPath) : null
      let priceNote = ''
      // 失败时不能宣称「已套用单价库」：那是上一轮成功时的状态描述
      if (result.code === 0 && !prices && priceSource) {
        const meta = loadJsonForDigest(priceSource) as { region?: string; effectiveDate?: string } | null
        const tag = [meta?.region, meta?.effectiveDate].filter(Boolean).join(' ')
        priceNote = `已套用全局造价单价库${tag ? `（${tag}）` : ''}：${priceSource.replace(/\\/g, '/')}（可在「设置 → 记忆与资料」更新）`
      }
      return [priceNote, render(result, outPath, data)].filter(Boolean).join('\n\n')
    }
  })

  const furnishTool = new DynamicStructuredTool({
    name: TOOL_NAMES.PLAN_FURNISH,
    description:
      '按 plan.json 校验家具布置，输出 DXF 和问题清单：穿墙、出房间、家具重叠、挡门（洞口前 门宽×门宽 的通行区）、无效缝隙（离墙 500mm 以内又贴不上）。' +
      '只校验和出图，不生成布置方案——布置要先有家具清单（schema design-agent/furniture@1）。' +
      '退出码 0 = 没有不满足项；1 = 有不满足项，清单里逐条列出。',
    schema: z.object({
      plan: z.string().describe('单层 plan.json 路径（工作区内）'),
      furniture: z.string().describe('家具清单 JSON 路径（工作区内）'),
      out: z.string().optional().describe('输出 DXF，默认 .design-agent/plans/<图名>.furnish.dxf；必须以 .dxf 结尾'),
      min_passage: z.number().optional().describe('通行净宽 mm，默认 500'),
      tol: z.number().optional().describe('贴边容差 mm，默认 5')
    }),
    func: async ({ plan, furniture, out, min_passage, tol }) => {
      const target = inside(plan, 'plan')
      if (/\.building\.json$/i.test(target)) {
        return '家具校验只接受单层 plan.json，请对每层的 plan.json 分别调用。'
      }
      const outPath = out ? outPathOf(out, ['.dxf']) : defaultOut(target.replace(/\.plan\.json$/, ''), '.furnish.dxf')
      const args = ['--plan', target, '--furniture', inside(furniture, 'furniture', true), '--out', outPath]
      if (min_passage) args.push('--min-passage', String(min_passage))
      if (tol) args.push('--tol', String(tol))
      const before = mtimeOf(outPath)
      const result = await run('plan_furnish.py', args)
      // 退出码 1=有不满足项但清单照常写出：只放行本次新写的产物
      return render(result, outPath, loadJsonForDigest(outPath.replace(/\.dxf$/i, '.json')), {
        allowedNonZeroCodes: [1],
        beforeMtimeMs: before
      })
    }
  })

  const reviseTool = new DynamicStructuredTool({
    name: TOOL_NAMES.PLAN_REVISE,
    description:
      '把人工审核改过的 plan.json 合进来：按改过的墙重算房间轮廓、柱区段、扣柱、楼梯踏步与洞口、屋面，输出修订记录（人改了什么、连带变了什么）。' +
      '通常 review_plan 确认后会自动调用；只有在提示「编辑后的平面保存在 …edited.json」时才需要手动调。',
    schema: z.object({
      plan: z.string().describe('审核前的 plan.json 路径（工作区内），合入结果覆盖它'),
      edited: z.string().describe('编辑框交回的 .edited.json 路径（工作区内）')
    }),
    func: async ({ plan, edited }) => revisePlan(inside(plan, 'plan'), inside(edited, 'edited'))
  })

  const catalogTool = new DynamicStructuredTool({
    name: TOOL_NAMES.PLAN_CATALOG,
    description:
      '扫描一个或多个图纸文件/项目目录，按文件内容去重并生成项目图纸目录：列出每个图框的来源、图名、图种（平面/立面剖面/目录说明/未知）、楼层、修订号、图号、比例、日期与自动选择理由。' +
      '用户提供项目文件夹或多份 DWG/DXF 时，先调用它建立目录，再按目录中的平面图框逐张 plan_extract；单张损坏图纸只记入目录错误，不中断整批扫描。',
    schema: z.object({
      paths: z.array(z.string()).min(1).describe('图纸文件或目录路径（工作区内，或用户附件文件；支持 DWG/DXF）'),
      with_entities: z.boolean().optional().describe('统计每个图框的图元数与主要图层（大图较慢）'),
      recursive: z.boolean().optional().describe('目录是否递归扫描，默认 true'),
      out: z.string().optional().describe('目录 JSON 输出路径，默认 .design-agent/plans/drawing-catalog.json；必须以 .json 结尾')
    }),
    func: async ({ paths, with_entities, recursive, out }) => {
      const inputs = paths.map((path) => inside(path, 'paths', true))
      const outPath = out ? outPathOf(out, ['.json']) : join(plansDir, 'drawing-catalog.json')
      const args = [...inputs, '--out', outPath]
      if (with_entities) args.push('--with-entities')
      if (recursive === false) args.push('--no-recursive')
      const result = await run('plan_catalog.py', args)
      const catalog = loadJsonForDigest(outPath)
      if (result.code === 0 && catalog && (catalog.summary as Record<string, any> | undefined)?.files_found === 0) {
        return `未在指定路径找到 DWG/DXF 图纸：${inputs.join('、')}`
      }
      const data = catalog
        ? {
            schema: catalog.schema,
            summary: catalog.summary,
            files: (catalog.files as any[] | undefined)?.map((file) => ({
              path: file.path,
              name: file.name,
              duplicate_of: file.duplicate_of,
              error: file.error,
              units: file.units,
              selection: file.selection,
              frames: (file.frames as any[] | undefined)?.map((frame) => ({
                index: frame.index,
                frame: frame.frame,
                label: frame.label,
                kind: frame.kind,
                floor: frame.floor,
                revision: frame.revision,
                drawing_no: frame.drawing_no,
                scale: frame.scale,
                date: frame.date,
                auto_selected: frame.auto_selected
              }))
            }))
          }
        : null
      return render(result, outPath, data)
    }
  })

  const tools: DynamicStructuredTool[] = [
    extractTool,
    buildingTool,
    catalogTool,
    checkTool,
    quantityTool,
    furnishTool,
    reviseTool
  ]

  const waitForPlanReview = params.waitForPlanReview
  if (waitForPlanReview) {
    tools.push(
      new DynamicStructuredTool({
        name: TOOL_NAMES.REVIEW_PLAN,
        description:
          '弹出平面审核框，让用户在识别结果上直接改：删 / 加 / 拖墙、改墙厚，门窗互改、改尺寸、挪位置，加删柱，改房间名、拖房间轮廓，改楼梯单双跑和方向，或改图层用途后重新识别。' +
          '用户点确认后自动合入（重算房间、柱、楼梯洞、屋面），返回修订记录，再按修订后的 plan.json 继续算量、初查或建模。' +
          '要精确建模、或 plan_extract 的结果有警告 / 低置信度房间时，在建模和算量之前调用；用户取消则 plan.json 不变。只接受单层 plan.json，多层逐层审核后用 plan_building 合并（会自动用审核过的平面）。',
        schema: z.object({
          plan: z.string().describe('单层 plan.json 路径（工作区内）'),
          hint: z.string().optional().describe('显示在审核框顶部的提示，例如「重点看楼梯间和走廊两侧的门」')
        }),
        func: async ({ plan, hint }, runManager, config) => {
          const target = inside(plan, 'plan')
          if (!/\.json$/i.test(target) || /\.building\.json$/i.test(target)) {
            return '平面审核只接受单层 plan.json；多层请先逐层 plan_extract 再分别审核。'
          }
          if (!existsSync(target)) return `找不到 ${target}`
          const baseCallId = resolveToolCallId(runManager, config)
          const prepPath = join(dirname(target), 'review', `${planStem(target)}.review.json`)
          const notes: string[] = []
          // 重提失败时不能直接 return 结束挂起：Agent 模式的弹窗还开着，运行时只发 tool-result
          // 而不再发 ask_plan_review/done，前端会以 submitting=true 永久死锁。带着错误 hint 再弹一轮，
          // 让用户改图层映射重试或取消。
          let retryHint = ''
          // 用户可能改图层用途后要求重新识别，最多来回几轮
          for (let round = 0; round < 5; round += 1) {
            // 逐轮换 id：多轮重提共用同一 callId 会让防串轮判定把上一轮迟到的回答
            // 误配到本轮（checkpoint 恢复场景尤其如此），每轮 id 不同才能丢掉迟到答复
            const roundCallId = round === 0 ? baseCallId : `${baseCallId}#r${round + 1}`
            const prep = await run('plan_review_prep.py', ['--plan', target])
            if (prep.code !== 0 || !existsSync(prepPath)) {
              return `审核准备失败，未弹出审核框：\n${prep.text}`
            }
            const answer = await waitForPlanReview(
              roundCallId,
              target,
              prepPath,
              retryHint || hint?.trim() || '核对识别出的墙、门窗、柱、房间和楼梯，改好后点确认'
            )
            retryHint = ''
            if (answer.action === 'cancel') {
              return [...notes, '用户取消了平面审核，plan.json 未改动。请询问用户是按自动识别结果继续，还是先修改图纸。'].join('\n')
            }
            if (answer.action === 'reextract') {
              const current = readPlan(target) ?? {}
              const source = (current.source ?? {}) as Record<string, any>
              const input: Record<string, unknown> = {
                frame: source.frame,
                bbox: Array.isArray(source.bbox) && !source.frame ? source.bbox.join(',') : undefined,
                height: current.storey?.height,
                building_type: current.building_type,
                force: true
              }
              for (const [role, names] of Object.entries(answer.layers)) {
                if (names.length > 0) input[`${role}_layer`] = names.join(',')
              }
              if (!source.file) return '原图路径不在 plan.json 里，无法重新识别。'
              const result = await run('plan_extract.py', [String(source.file), '--out', target, ...extractArgs(input)])
              if (result.code !== 0) {
                // 不结束挂起：把失败信息作为 hint 带回下一轮审核框，plan.json 仍是上一版
                retryHint = `按图层重新识别失败，plan.json 保持上一版，可调整图层映射后重试或点取消：\n${result.text.slice(0, 500)}`
                continue
              }
              notes.push(`已按用户指定的图层重新识别（${Object.entries(answer.layers).filter(([, v]) => v.length).map(([k, v]) => `${k}=${v.join(',')}`).join('；')}）。`)
              continue
            }
            const edited = editedPlanPath(target)
            writeFileSync(edited, JSON.stringify(answer.plan, null, 1) + '\n', 'utf8')
            const merged = await revisePlan(target, edited)
            return [...notes, '用户已确认平面审核，修改已合入 plan.json：', merged, '后续算量、初查、建模都用这份 plan.json；人工改过的构件带 manual 标记，不要再按图纸重新识别覆盖。'].join('\n\n')
          }
          return [...notes, '重新识别次数过多，已停止。请和用户确认图层设置。'].join('\n')
        }
      })
    )
  }

  return tools
}
