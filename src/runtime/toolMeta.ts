import { basename } from 'node:path'
import { TOOL_NAMES } from './tools/toolNames'

/** 100% 对齐原版 agent-runtime U1s 工具中文名称对照表 */
const TOOL_LABELS: Readonly<Record<string, string>> = {
  [TOOL_NAMES.LS]: '浏览目录',
  [TOOL_NAMES.GLOB]: '匹配文件',
  [TOOL_NAMES.GREP]: '搜索内容',
  [TOOL_NAMES.READ_FILE]: '读取文件',
  [TOOL_NAMES.WRITE_FILE]: '生成/写入文件',
  [TOOL_NAMES.EDIT_FILE]: '编辑文件',
  [TOOL_NAMES.EXECUTE]: '执行命令',
  [TOOL_NAMES.WRITE_TODOS]: '制定计划',
  [TOOL_NAMES.GENERATE_IMAGE]: '生成图片',
  [TOOL_NAMES.GENERATE_VIDEO]: '生成视频',
  [TOOL_NAMES.RESUME_VIDEO_TASKS]: '续查视频任务',
  [TOOL_NAMES.COMPOSE_IMAGE_COMPARE]: '图像比对合成',
  [TOOL_NAMES.AUTO_MODEL_PLAN]: '自动建模与实测验收',
  [TOOL_NAMES.CALIBRATE_PERSPECTIVE]: '透视定标',
  [TOOL_NAMES.PLAN_DIMENSION_CORRECTION]: '尺寸修正计划',
  [TOOL_NAMES.ESTIMATE_DEPTH]: '深度估计',
  [TOOL_NAMES.GENERATE_MESH_DRAFT]: '网格毛坯生成',
  [TOOL_NAMES.CHECK_MODELING_GATE]: '建模交付闸门',
  [TOOL_NAMES.EDIT_IMAGE_WITH_REF]: '图生图/参考改图',
  [TOOL_NAMES.RETRIEVE_REGULATION_CHUNKS]: '规范检索',
  [TOOL_NAMES.FETCH_STANDARD_CLAUSES]: '核验规范条文',
  [TOOL_NAMES.SEARCH_DOCUMENTS]: '文档检索',
  [TOOL_NAMES.SAVE_SKILL]: '沉淀技能',
  [TOOL_NAMES.SUBMIT_REGULATION_EVIDENCE]: '规范证据登记',
  [TOOL_NAMES.SEARCH_INSPIRATION]: '灵感/素材搜索',
  [TOOL_NAMES.WEB_SEARCH]: '联网检索',
  [TOOL_NAMES.WEB_FETCH]: '网页正文抓取',
  [TOOL_NAMES.PPT_WORKBENCH]: 'PPT 工作台',
  [TOOL_NAMES.DELIVER]: '交付成品',
  [TOOL_NAMES.ASK_IMAGE_EDIT]: '图片标注',
  [TOOL_NAMES.REVIEW_PLAN]: '平面人工审核',
  [TOOL_NAMES.PLAN_REVISE]: '合入审核修改',
  [TOOL_NAMES.ASK_USER]: '需求澄清',
  [TOOL_NAMES.REMEMBER]: '标记项目记忆',
  [TOOL_NAMES.PROJECT_RULES]: '项目规则库',
  [TOOL_NAMES.PROJECT_PROFILE]: '项目档案',
  [TOOL_NAMES.PROJECT_SCHEME]: '方案分支',
  [TOOL_NAMES.PROJECT_CHANGE]: '设计变更联动',
  [TOOL_NAMES.PROJECT_DELIVERY]: '项目自动交付中心',
  [TOOL_NAMES.PLAN_SCHEMES]: '多方案生成与评估',
  [TOOL_NAMES.PLAN_BUDGET]: '限额设计核对',
  [TOOL_NAMES.PLAN_CLASH]: '跨专业碰撞检查',
  [TOOL_NAMES.PLAN_EVIDENCE]: '构件证据台账',
  [TOOL_NAMES.CLIENT_FEEDBACK]: '客户意见整改',
  [TOOL_NAMES.REVIEW_IMAGE]: '审查效果图',
  [TOOL_NAMES.TASK]: '子任务',
  [TOOL_NAMES.START_ASYNC_TASK]: '启动后台子任务',
  [TOOL_NAMES.CHECK_ASYNC_TASK]: '查询后台子任务',
  [TOOL_NAMES.LIST_ASYNC_TASKS]: '列出后台子任务',
  [TOOL_NAMES.CANCEL_ASYNC_TASK]: '取消后台子任务'
}

export function splitMcpToolName(name: string): { server: string; tool: string } | null {
  const idx = name.indexOf('__')
  if (idx <= 0 || idx + 2 >= name.length) return null
  return { server: name.slice(0, idx), tool: name.slice(idx + 2) }
}

export function toolLabel(name: string): string {
  if (name === TOOL_NAMES.MCP_TOOLS) return '检索连接器'
  if (name === TOOL_NAMES.TOOL_SEARCH) return '加载工具'
  const mcp = splitMcpToolName(name)
  if (mcp) return `${mcp.server}#执行 ${mcp.tool}`
  return TOOL_LABELS[name] ?? name
}

function strOf(val: unknown): string {
  return typeof val === 'string' ? val : ''
}

function singleLine(val: unknown): string {
  return strOf(val).replace(/\s+/g, ' ').trim()
}

function shortPathLabel(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return basename(trimmed) || trimmed
}

export function toolDelta(name: string, args?: Record<string, unknown>): string | undefined {
  const a = args ?? {}
  if (name === TOOL_NAMES.MCP_TOOLS) return '检索中'
  if (name === TOOL_NAMES.TOOL_SEARCH) return '加载中'
  if (splitMcpToolName(name)) return '执行中'

  switch (name) {
    case TOOL_NAMES.READ_FILE:
    case TOOL_NAMES.WRITE_FILE:
    case TOOL_NAMES.EDIT_FILE:
      return shortPathLabel(strOf(a.file_path ?? a.path))
    case TOOL_NAMES.LS:
      return shortPathLabel(strOf(a.path)) || '当前工作区'
    case TOOL_NAMES.GLOB:
      return singleLine(a.pattern) || undefined
    case TOOL_NAMES.GREP:
      return singleLine(a.pattern ?? a.query) || undefined
    case TOOL_NAMES.GENERATE_IMAGE:
    case TOOL_NAMES.EDIT_IMAGE_WITH_REF:
      return singleLine(a.image_name) || singleLine(a.prompt).slice(0, 30) || undefined
    case TOOL_NAMES.GENERATE_VIDEO:
      return singleLine(a.video_name) || singleLine(a.prompt).slice(0, 30) || undefined
    case TOOL_NAMES.RESUME_VIDEO_TASKS:
      return singleLine(a.task_id) || '全部未完成任务'
    case TOOL_NAMES.COMPOSE_IMAGE_COMPARE:
      return singleLine(a.out_name) || singleLine(a.mode) || undefined
    case TOOL_NAMES.CALIBRATE_PERSPECTIVE:
      return shortPathLabel(strOf(a.evidence_pack)) || undefined
    case TOOL_NAMES.PLAN_DIMENSION_CORRECTION:
      return shortPathLabel(strOf(a.dimensions_json)) || undefined
    case TOOL_NAMES.ESTIMATE_DEPTH:
      return singleLine(a.out_name) || singleLine(a.image_path) || undefined
    case TOOL_NAMES.GENERATE_MESH_DRAFT:
      return singleLine(a.out_name) || singleLine(a.prompt).slice(0, 30) || undefined
    case TOOL_NAMES.CHECK_MODELING_GATE:
      return singleLine(a.job_dir) || undefined
    case TOOL_NAMES.RETRIEVE_REGULATION_CHUNKS:
      return singleLine(a.query) || undefined
    case TOOL_NAMES.FETCH_STANDARD_CLAUSES: {
      const keys = Array.isArray(a.clause_keys) ? a.clause_keys : []
      return keys.length > 0 ? `${keys.length} 条` : undefined
    }
    case TOOL_NAMES.SEARCH_DOCUMENTS:
      return singleLine(a.query) || singleLine(a.action) || undefined
    case TOOL_NAMES.SUBMIT_REGULATION_EVIDENCE:
      return singleLine(a.question_type) || undefined
    case TOOL_NAMES.REVIEW_PLAN:
    case TOOL_NAMES.PLAN_REVISE:
      return shortPathLabel(strOf(a.plan))
    case TOOL_NAMES.SEARCH_INSPIRATION:
      return singleLine(a.query) || undefined
    case TOOL_NAMES.WEB_SEARCH:
      return singleLine(a.query) || undefined
    case TOOL_NAMES.PPT_WORKBENCH:
      return singleLine(a.action) + (a.slideId ? ` · ${singleLine(a.slideId)}` : '')
    case TOOL_NAMES.START_ASYNC_TASK:
      return singleLine(a.description) || undefined
    case TOOL_NAMES.CHECK_ASYNC_TASK:
    case TOOL_NAMES.CANCEL_ASYNC_TASK:
      return singleLine(a.task_id) || undefined
    case TOOL_NAMES.EXECUTE:
      return singleLine(a.description) || singleLine(a.command) || undefined
    case TOOL_NAMES.DELIVER: {
      const items = Array.isArray(a.items) ? a.items : []
      return items.length > 0 ? `共 ${items.length} 项成品` : undefined
    }
    case TOOL_NAMES.WRITE_TODOS: {
      const todos = Array.isArray(a.todos) ? a.todos : []
      return todos.length > 0 ? `${todos.length} 个步骤` : undefined
    }
    case TOOL_NAMES.TASK:
      return singleLine(a.description) || undefined
    default:
      return undefined
  }
}

export function approvalDelta(name: string, args?: Record<string, unknown>): string | undefined {
  if (name === TOOL_NAMES.EXECUTE) {
    return singleLine(args?.command) || undefined
  }
  return toolDelta(name, args)
}
