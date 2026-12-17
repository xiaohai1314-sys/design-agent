/**
 * 运行时内置工具名称单一事实来源（Single Source of Truth）。
 * 工具定义、子智能体角色白名单、运行时过滤与校验脚本统一引用此常量，
 * 避免裸字符串拼写偏差或重命名后静默失配。
 */
export const TOOL_NAMES = {
  // 工作区读写与执行（workspaceTools.ts）
  LS: 'ls',
  GLOB: 'glob',
  GREP: 'grep',
  READ_FILE: 'read_file',
  WRITE_FILE: 'write_file',
  EDIT_FILE: 'edit_file',
  EXECUTE: 'execute',
  WRITE_TODOS: 'write_todos',
  REMEMBER: 'remember',
  PROJECT_RULES: 'project_rules',

  // 平面图解析与校核（planTools.ts）
  PLAN_EXTRACT: 'plan_extract',
  PLAN_BUILDING: 'plan_building',
  PLAN_CATALOG: 'plan_catalog',
  PLAN_SCHEMES: 'plan_schemes',
  PLAN_BUDGET: 'plan_budget',
  PLAN_CLASH: 'plan_clash',
  PLAN_EVIDENCE: 'plan_evidence',
  CLIENT_FEEDBACK: 'client_feedback',
  PLAN_CHECK: 'plan_check',
  PLAN_QUANTITY: 'plan_quantity',
  PLAN_FURNISH: 'plan_furnish',
  PLAN_REVISE: 'plan_revise',
  REVIEW_PLAN: 'review_plan',

  // 规范 / 文档 / 灵感 / 联网检索
  RETRIEVE_REGULATION_CHUNKS: 'retrieve_regulation_chunks',
  FETCH_STANDARD_CLAUSES: 'fetch_standard_clauses',
  SUBMIT_REGULATION_EVIDENCE: 'submit_regulation_evidence',
  SEARCH_DOCUMENTS: 'search_documents',
  SEARCH_INSPIRATION: 'search_inspiration',
  WEB_SEARCH: 'web_search',
  WEB_FETCH: 'web_fetch',

  // MCP 延迟按需加载（mcpBridge.ts）
  MCP_TOOLS: 'mcp_tools',
  TOOL_SEARCH: 'tool_search',

  // 子智能体编排（asyncSubagents.ts / index.ts）
  TASK: 'task',
  START_ASYNC_TASK: 'start_async_task',
  CHECK_ASYNC_TASK: 'check_async_task',
  LIST_ASYNC_TASKS: 'list_async_tasks',
  CANCEL_ASYNC_TASK: 'cancel_async_task',

  // 交互 / 交付 / 生图 / 审图 / PPT / 项目画像 / 技能自建
  ASK_USER: 'ask_user',
  DELIVER: 'deliver',
  GENERATE_IMAGE: 'generate_image',
  GENERATE_VIDEO: 'generate_video',
  RESUME_VIDEO_TASKS: 'resume_video_tasks',
  COMPOSE_IMAGE_COMPARE: 'compose_image_compare',
  ESTIMATE_DEPTH: 'estimate_depth',
  GENERATE_MESH_DRAFT: 'generate_mesh_draft',
  CHECK_MODELING_GATE: 'check_modeling_gate',
  AUTO_MODEL_PLAN: 'auto_model_plan',
  CALIBRATE_PERSPECTIVE: 'calibrate_perspective',
  PLAN_DIMENSION_CORRECTION: 'plan_dimension_correction',
  EDIT_IMAGE_WITH_REF: 'edit_image_with_ref',
  RENDER_WITH_STRUCTURE: 'render_with_structure',
  ASK_IMAGE_EDIT: 'ask_image_edit',
  ASK_PERSPECTIVE_CALIBRATION: 'ask_perspective_calibration',
  REVIEW_IMAGE: 'review_image',
  PPT_WORKBENCH: 'ppt_workbench',
  PROJECT_PROFILE: 'project_profile',
  PROJECT_SCHEME: 'project_scheme',
  PROJECT_CHANGE: 'project_change',
  PROJECT_DELIVERY: 'project_delivery',
  SAVE_SKILL: 'save_skill'
} as const

export type BuiltinToolName = (typeof TOOL_NAMES)[keyof typeof TOOL_NAMES]

export const ALL_BUILTIN_TOOL_NAMES: ReadonlySet<BuiltinToolName> = new Set(
  Object.values(TOOL_NAMES)
)

/**
 * 需要用户审批的内置工具（写文件 / 执行命令 / 生成图片）。
 * 自用版不审批 remember：如需恢复，把 TOOL_NAMES.REMEMBER 加回这里即可。
 */
export const APPROVAL_GATED_TOOL_NAMES: ReadonlySet<BuiltinToolName> = new Set([
  TOOL_NAMES.WRITE_FILE,
  TOOL_NAMES.EDIT_FILE,
  TOOL_NAMES.EXECUTE,
  TOOL_NAMES.GENERATE_IMAGE,
  TOOL_NAMES.GENERATE_VIDEO,
  TOOL_NAMES.ESTIMATE_DEPTH,
  TOOL_NAMES.GENERATE_MESH_DRAFT,
  TOOL_NAMES.EDIT_IMAGE_WITH_REF,
  TOOL_NAMES.RENDER_WITH_STRUCTURE
])
