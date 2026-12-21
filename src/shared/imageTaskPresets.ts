/**
 * 画布生成节点（第二批：高清放大 / 图层分解 / 灯光与风格迁移 / 多角度 / 分镜拼图；
 * 可选项 6：多图融合 / 叠加混合 / 通道迁移 / 模型净化 / 一键渲染 / 平面填色 / 家具三视图）
 * 的模式与预设定义：渲染层（节点表单、运行文本）与运行时（direct_image 执行）共用，
 * 避免两边各写一套标签与提示词导致口径漂移。
 */

export type GenerateMode =
  | 'image'
  | 'upscale'
  | 'layerSplit'
  | 'styleTransfer'
  | 'multiAngle'
  | 'storyboard'
  | 'fusion'
  | 'blend'
  | 'channelTransfer'
  | 'modelPurify'
  | 'quickRender'
  | 'planColorize'
  | 'furnitureThreeView'

export interface GenerateModeMeta {
  id: GenerateMode
  /** 工具坞菜单与节点头部用的短标签 */
  label: string
  /** 新建节点时的默认标题 */
  title: string
  /** 节点内的一句话说明 */
  hint: string
  /** 提示词输入框占位文案 */
  placeholder: string
  /** 是否必须连入至少一张参考图才能运行 */
  requiresRef: boolean
  /** 是否允许连入参考图（多角度/风格等可带参考图） */
  allowsRef: boolean
  /** 底部参考图状态提示 */
  refHint: string
}

export const GENERATE_MODE_LIST: GenerateModeMeta[] = [
  {
    id: 'image',
    label: '生图',
    title: '生图节点',
    hint: '按提示词与参考图生成效果图',
    placeholder: '写清画面、材质、光影；把参考图连到本节点左侧即可垫图…',
    requiresRef: false,
    allowsRef: true,
    refHint: '参考图'
  },
  {
    id: 'upscale',
    label: '高清放大',
    title: '高清放大',
    hint: '连入一张图片，本地 2×/4× 高清放大并锐化（不改变画面内容）',
    placeholder: '',
    requiresRef: true,
    allowsRef: true,
    refHint: '底图'
  },
  {
    id: 'layerSplit',
    label: '图层分解',
    title: '图层分解',
    hint: '把底图拆成主体层与背景层，便于分别局部修改',
    placeholder: '可选：说明要拆分的主体（如：沙发与茶几 / 前景绿植）…',
    requiresRef: true,
    allowsRef: true,
    refHint: '底图'
  },
  {
    id: 'styleTransfer',
    label: '风格迁移',
    title: '风格迁移',
    hint: '连入底图；再连入第二张图作风格参考即「风格复刻」',
    placeholder: '补充灯光/风格要求；连入两张图时第 2 张作为风格参考…',
    requiresRef: true,
    allowsRef: true,
    refHint: '底图'
  },
  {
    id: 'multiAngle',
    label: '多角度',
    title: '多角度',
    hint: '基于同一张底图生成多个机位，保持空间、材质与灯光一致',
    placeholder: '可选：补充机位或构图要求…',
    requiresRef: true,
    allowsRef: true,
    refHint: '底图'
  },
  {
    id: 'storyboard',
    label: '分镜拼图',
    title: '分镜拼图',
    hint: '按故事或逐行分镜描述生成多格分镜，并自动拼成一张图',
    placeholder: '写清分镜故事；每行一格分镜描述时按行拆分为各格内容…',
    requiresRef: false,
    allowsRef: true,
    refHint: '参考图'
  },
  {
    id: 'fusion',
    label: '多图融合',
    title: '多图融合',
    hint: '连入 2 张及以上参考图，按提示词把各图元素融合成一张新图',
    placeholder: '可选：说明各参考图要保留 / 融合的内容（如：图1的空间 + 图2的家具 + 图3的配色）…',
    requiresRef: true,
    allowsRef: true,
    refHint: '参考图（至少 2 张）'
  },
  {
    id: 'blend',
    label: '叠加混合',
    title: '叠加混合',
    hint: '以第 1 张为底图，把后续图片按混合模式与不透明度叠加（本地像素混合，不调用生图渠道；异比例图自动等比居中裁切）',
    placeholder: '',
    requiresRef: true,
    allowsRef: true,
    refHint: '图片（第 1 张为底图）'
  },
  {
    id: 'channelTransfer',
    label: '通道迁移',
    title: '通道迁移',
    hint: '以第 1 张为底图，把第 2 张图的色彩 / 明暗通道迁移到底图（本地像素处理；同机位对齐图效果最佳，如白模+效果图 / 日景+夜景；跨构图可选全局色调匹配）',
    placeholder: '',
    requiresRef: true,
    allowsRef: true,
    refHint: '图片（第 1 张底图 + 第 2 张通道源）'
  },
  {
    id: 'modelPurify',
    label: '模型净化',
    title: '模型净化',
    hint: '清理模型 / 白模截图中的标注、尺寸线、文字、水印与杂物，保留几何与视角',
    placeholder: '可选：补充要清理的内容（如：去掉尺寸标注和右侧工具栏）…',
    requiresRef: true,
    allowsRef: true,
    refHint: '底图'
  },
  {
    id: 'quickRender',
    label: '一键渲染',
    title: '一键渲染',
    hint: '把白模 / 线稿 / 草图一键渲染为写实效果图，可选灯光 / 风格预设',
    placeholder: '可选：补充材质、灯光与氛围要求…',
    requiresRef: true,
    allowsRef: true,
    refHint: '底图'
  },
  {
    id: 'planColorize',
    label: '平面填色',
    title: '平面填色',
    hint: '保持平面图线稿、墙线与标注不变，为房间、地面与家具填充配色',
    placeholder: '可选：补充配色或各房间功能色要求…',
    requiresRef: true,
    allowsRef: true,
    refHint: '底图'
  },
  {
    id: 'furnitureThreeView',
    label: '家具三视图',
    title: '家具三视图',
    hint: '基于家具参考图生成正视 / 侧视 / 俯视三视图，并自动拼成三视图版面',
    placeholder: '可选：补充家具材质、比例或细节要求…',
    requiresRef: true,
    allowsRef: true,
    refHint: '底图'
  }
]

export const GENERATE_MODE_MAP: Record<GenerateMode, GenerateModeMeta> = Object.fromEntries(
  GENERATE_MODE_LIST.map((m) => [m.id, m])
) as Record<GenerateMode, GenerateModeMeta>

const GENERATE_MODE_IDS = new Set<string>(GENERATE_MODE_LIST.map((m) => m.id))

export function normalizeGenerateMode(raw: unknown): GenerateMode {
  return typeof raw === 'string' && GENERATE_MODE_IDS.has(raw) ? (raw as GenerateMode) : 'image'
}

export function generateModeMeta(mode: unknown): GenerateModeMeta {
  return GENERATE_MODE_MAP[normalizeGenerateMode(mode)]
}

const TWO_REF_MODES = new Set<GenerateMode>(['fusion', 'blend', 'channelTransfer'])
const ONE_REF_MODES = new Set<GenerateMode>([
  'upscale',
  'layerSplit',
  'styleTransfer',
  'multiAngle',
  'modelPurify',
  'quickRender',
  'planColorize',
  'furnitureThreeView'
])

/** 各生成模式最少需要的参考图张数（渲染层前置校验与主进程校验共用同一口径） */
export function modeMinRefs(mode: unknown): number {
  const m = normalizeGenerateMode(mode)
  return TWO_REF_MODES.has(m) ? 2 : ONE_REF_MODES.has(m) ? 1 : 0
}

// ---------- 灯光 / 风格预设 ----------

export interface StylePreset {
  id: string
  group: 'lighting' | 'style'
  label: string
  prompt: string
}

export const STYLE_PRESETS: StylePreset[] = [
  {
    id: 'day',
    group: 'lighting',
    label: '日景明亮',
    prompt: '调整为白天自然光，光线明亮通透，色温中性偏暖，阴影柔和自然'
  },
  {
    id: 'dusk',
    group: 'lighting',
    label: '黄昏暖光',
    prompt: '调整为黄昏时段，低角度金色暖光斜射入室内，长阴影，氛围温暖'
  },
  {
    id: 'night',
    group: 'lighting',
    label: '夜景灯光',
    prompt: '调整为夜晚，室内开启暖色灯光，窗外夜色，明暗层次丰富'
  },
  {
    id: 'overcast',
    group: 'lighting',
    label: '阴天柔光',
    prompt: '调整为阴天漫射柔光，无强烈直射光，阴影柔和，色彩克制'
  },
  {
    id: 'modern',
    group: 'style',
    label: '现代简约',
    prompt: '整体调整为现代简约风格，线条利落，材质干净，配色克制'
  },
  {
    id: 'newchinese',
    group: 'style',
    label: '新中式',
    prompt: '整体调整为新中式风格，木作格栅、东方意境、雅致配色'
  },
  {
    id: 'wabi',
    group: 'style',
    label: '侘寂',
    prompt: '整体调整为侘寂风格，微水泥与天然材质，低饱和大地色，质朴留白'
  },
  {
    id: 'nordic',
    group: 'style',
    label: '北欧',
    prompt: '整体调整为北欧风格，浅木色、白色基调，明亮温暖，织物柔软'
  },
  {
    id: 'industrial',
    group: 'style',
    label: '工业风',
    prompt: '整体调整为工业风，裸露混凝土与金属，深色调，硬朗质感'
  },
  {
    id: 'luxury',
    group: 'style',
    label: '轻奢',
    prompt: '整体调整为现代轻奢风格，石材金属点缀，精致灯光，高级质感'
  }
]

export function stylePresetById(id: string | undefined): StylePreset | undefined {
  if (!id) return undefined
  return STYLE_PRESETS.find((p) => p.id === id)
}

/**
 * 风格迁移是否具备可执行输入（渲染层前置校验与主进程校验共用同一口径）：
 * 选了灯光/风格预设、填写了提示词，或连入两张参考图（底图 + 风格参考图做风格复刻）任一即可。
 */
export function hasStyleTransferInput(input: {
  prompt?: string
  stylePreset?: string
  refCount: number
}): boolean {
  return (
    Boolean((input.prompt ?? '').trim()) ||
    Boolean(stylePresetById(input.stylePreset)) ||
    input.refCount >= 2
  )
}

// ---------- 多角度预设 ----------

export interface AnglePreset {
  id: string
  label: string
  prompt: string
}

export const ANGLE_PRESETS: AnglePreset[] = [
  { id: 'front', label: '正面', prompt: '正面平视视角，与参考图机位正对主体' },
  { id: 'left45', label: '左侧45°', prompt: '向左旋转约45°的斜侧视角，仍能看清主体正面' },
  { id: 'right45', label: '右侧45°', prompt: '向右旋转约45°的斜侧视角，仍能看清主体正面' },
  { id: 'back', label: '背面', prompt: '从主体背后观察的背面视角' },
  { id: 'top', label: '俯视', prompt: '高机位俯视视角，能看清整体平面布局与空间关系' },
  { id: 'aerial', label: '鸟瞰', prompt: '高处鸟瞰视角，展示建筑或空间与周边环境的关系' }
]

export const DEFAULT_ANGLE_IDS = ['front', 'left45', 'right45', 'top']

export function anglePresetById(id: string): AnglePreset | undefined {
  return ANGLE_PRESETS.find((p) => p.id === id)
}

/** 规范化角度列表：只保留已知 id、去重、保持顺序；空则回落默认四视角 */
export function normalizeAngles(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of list) {
    if (!anglePresetById(id) || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out.length > 0 ? out.slice(0, 6) : [...DEFAULT_ANGLE_IDS]
}

// ---------- 分镜预设 ----------

export const SHOT_CAMERAS = ['远景', '全景', '中景', '特写', '过肩', '俯拍'] as const

export const STORYBOARD_MIN_SHOTS = 1
export const STORYBOARD_MAX_SHOTS = 6

export function clampStoryboardShots(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 4
  return Math.max(STORYBOARD_MIN_SHOTS, Math.min(STORYBOARD_MAX_SHOTS, n))
}

/** 逐行分镜描述拆成 N 格；只有一行时每格共用同一描述（由镜头预设区分） */
export function splitStoryboardLines(prompt: string, shots: number): string[] {
  const text = prompt.trim()
  const lines = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  const out: string[] = []
  for (let i = 0; i < shots; i++) {
    out.push(lines.length >= 2 ? lines[Math.min(i, lines.length - 1)] : text)
  }
  return out
}

// ---------- 运行时提示词组装（渲染层说明文案与运行时共用同一口径） ----------

export function buildStyleTransferPrompt(params: {
  presetId?: string
  userPrompt?: string
  hasStyleRef: boolean
}): string {
  const preset = stylePresetById(params.presetId)
  const user = (params.userPrompt ?? '').trim()
  if (params.hasStyleRef) {
    const extra = [preset ? `风格补充：${preset.prompt}` : '', user ? `补充要求：${user}` : '']
      .filter(Boolean)
      .join('。')
    return [
      '以图1为场景与构图基础，以图2为整体视觉风格参考，严格保持图1的相机视角、空间结构、家具位置与透视关系不变，',
      '把图2的色彩体系、材质质感、光影氛围与表现手法迁移到图1，不要重新设计空间布局',
      extra ? `。${extra}` : ''
    ].join('')
  }
  const main = [preset?.prompt, user].filter(Boolean).join('；')
  return `在参考图基础上调整灯光与风格：${main}。严格保持参考图的相机视角、空间结构、家具位置与透视关系不变，只调整光影、色调、材质质感与氛围，不要新增或删减主要家具与建筑构件。`
}

export function buildLayerSplitPrompts(userPrompt?: string): { subject: string; background: string } {
  const user = (userPrompt ?? '').trim()
  return {
    subject:
      '生成主体层：以参考图为基础，只保留画面中的主体（家具、软装、主要陈设与前景物体），移除墙面、地面、天花与窗外背景；' +
      '主体保持原图位置、比例、透视、材质与光影，背景填充纯白色（#FFFFFF），边缘干净，不要新增或改变主体。' +
      (user ? `拆分范围：${user}。` : ''),
    background:
      '生成背景层：以参考图为基础，移除画面中的可移动家具与软装陈设（沙发、桌椅、灯具、饰品等），' +
      '保留并补全硬装空间：墙体、地面、天花、门窗、固定柜体与窗外环境；保持原图相机视角、透视、尺寸与光影不变，' +
      '移除区域自然补全，不要新增家具。' +
      (user ? `移除范围：${user}。` : '')
  }
}

export function buildMultiAnglePrompt(angleId: string, userPrompt?: string): string {
  const angle = anglePresetById(angleId) ?? ANGLE_PRESETS[0]
  const user = (userPrompt ?? '').trim()
  return (
    `以参考图为基础，保持同一空间/主体的结构、材质、家具陈设、灯光与整体风格完全一致，仅改变相机机位，` +
    `生成${angle.label}视角（${angle.prompt}）。保持空间布局与比例关系不变，不要新增或删除主要家具与建筑构件。` +
    (user ? `补充要求：${user}。` : '')
  )
}

export function buildStoryboardShotPrompt(params: {
  overall: string
  shotIndex: number
  shots: number
  hasRef: boolean
}): string {
  const camera = SHOT_CAMERAS[params.shotIndex % SHOT_CAMERAS.length]
  const lines = splitStoryboardLines(params.overall, params.shots)
  const desc = lines[params.shotIndex] ?? params.overall.trim()
  const consistency = params.hasRef
    ? '以参考图中的空间/主体/风格为准，保持整组分镜之间场景、主体、材质、色彩与光影一致。'
    : '保持整组分镜之间场景、材质、色彩与光影风格统一。'
  return (
    `分镜脚本第 ${params.shotIndex + 1}/${params.shots} 格，镜头：${camera}。画面内容：${desc}。` +
    `${consistency}电影感横幅构图，单幅完整画面，不要出现文字、水印或分格边框。`
  )
}

// ---------- 可选项 6：叠加混合 / 通道迁移参数 ----------

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'softLight'
  | 'darken'
  | 'lighten'

export const BLEND_MODES: { id: BlendMode; label: string }[] = [
  { id: 'normal', label: '正常' },
  { id: 'multiply', label: '正片叠底' },
  { id: 'screen', label: '滤色' },
  { id: 'overlay', label: '叠加' },
  { id: 'softLight', label: '柔光' },
  { id: 'darken', label: '变暗' },
  { id: 'lighten', label: '变亮' }
]

export function normalizeBlendMode(raw: unknown): BlendMode {
  return BLEND_MODES.some((m) => m.id === raw) ? (raw as BlendMode) : 'normal'
}

export function blendModeLabel(id: unknown): string {
  const mode = normalizeBlendMode(id)
  return BLEND_MODES.find((m) => m.id === mode)?.label ?? '正常'
}

/** 不透明度百分比：缺省 50，限制在 0-100 的整数 */
export function clampBlendOpacity(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : 50
  return Math.max(0, Math.min(100, n))
}

export type ChannelTransferMode = 'color' | 'luma' | 'rgb' | 'reinhard'

export const CHANNEL_TRANSFER_MODES: { id: ChannelTransferMode; label: string; hint: string }[] = [
  { id: 'color', label: '色彩通道', hint: '保留底图明暗，迁移通道源图的色相与饱和度（适合同机位对齐图）' },
  { id: 'luma', label: '明度通道', hint: '保留底图颜色，迁移通道源图的明暗与光影分布（适合同机位对齐图）' },
  { id: 'rgb', label: 'RGB 通道', hint: '按强度直接混合通道源图的 RGB 三通道（适合同机位对齐图）' },
  {
    id: 'reinhard',
    label: '全局色调匹配',
    hint: '按整图均值/方差迁移色调（Reinhard），不要求同机位，跨构图也不会出重影'
  }
]

export function normalizeChannelMode(raw: unknown): ChannelTransferMode {
  return CHANNEL_TRANSFER_MODES.some((m) => m.id === raw)
    ? (raw as ChannelTransferMode)
    : 'color'
}

export function channelModeLabel(id: unknown): string {
  const mode = normalizeChannelMode(id)
  return CHANNEL_TRANSFER_MODES.find((m) => m.id === mode)?.label ?? '色彩通道'
}

/** 通道迁移强度百分比：缺省 100，限制在 0-100 的整数 */
export function clampChannelStrength(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : 100
  return Math.max(0, Math.min(100, n))
}

// ---------- 可选项 6：平面填色配色 / 家具三视图 ----------

export interface PlanPalette {
  id: string
  label: string
  prompt: string
}

export const PLAN_PALETTES: PlanPalette[] = [
  {
    id: 'warm',
    label: '暖色系',
    prompt: '以米白、浅木色、暖灰与低饱和橙棕为主，营造温暖舒适的居住氛围'
  },
  {
    id: 'cool',
    label: '冷色系',
    prompt: '以浅灰、雾蓝、青绿与冷白为主，清爽克制、层次分明'
  },
  {
    id: 'morandi',
    label: '莫兰迪',
    prompt: '以低饱和莫兰迪色系（灰粉、豆绿、雾蓝、燕麦色）为主，柔和统一'
  },
  {
    id: 'mono',
    label: '黑白灰',
    prompt: '仅使用黑、白与不同深浅的灰色，用浅灰与深灰区分功能分区'
  }
]

export function planPaletteById(id: string | undefined): PlanPalette | undefined {
  if (!id) return undefined
  return PLAN_PALETTES.find((p) => p.id === id)
}

/** 规范化配色 id：只保留已知预设，否则返回 undefined（自动配色） */
export function normalizePlanPalette(raw: unknown): string | undefined {
  return typeof raw === 'string' && planPaletteById(raw) ? raw : undefined
}

export interface FurnitureView {
  id: 'front' | 'side' | 'top'
  label: string
  prompt: string
}

export const FURNITURE_VIEWS: FurnitureView[] = [
  {
    id: 'front',
    label: '正视图',
    prompt: '从正前方平视家具，展示家具的宽度与高度方向轮廓'
  },
  {
    id: 'side',
    label: '侧视图',
    prompt: '从正侧方平视家具，展示家具的深度与高度方向轮廓，与正视图等高对齐'
  },
  {
    id: 'top',
    label: '俯视图',
    prompt: '从正上方俯视家具，展示家具的宽度与深度方向平面轮廓，与正视图等宽对齐'
  }
]

// ---------- 可选项 6：运行时提示词组装 ----------

export function buildFusionPrompt(params: { refCount: number; userPrompt?: string }): string {
  const user = (params.userPrompt ?? '').trim()
  const refs = Math.max(1, Math.floor(params.refCount) || 1)
  const core =
    refs <= 1
      ? '多图融合：当前仅能送入图1，请以图1为主体与构图基础，围绕图1的画面内容统一光影、色调与材质表现，不要引入不存在的参考元素。'
      : `多图融合：以图1为主体与构图基础，综合图1至图${refs}的画面内容，把各参考图的元素、材质、配色与氛围自然融合成一张完整的新图。`
  return (
    core +
    '保持主体结构、比例与透视合理，统一光影与色调，不要简单并排或拼贴，不要出现明显拼接痕迹、文字或水印。' +
    (user ? `融合要求：${user}。` : '')
  )
}

export function buildModelPurifyPrompt(userPrompt?: string): string {
  const user = (userPrompt ?? '').trim()
  return (
    '模型净化：清理参考图中的一切非模型元素，包括尺寸标注、引线、文字、水印、网格线、坐标轴、软件界面、选中框、辅助线与背景杂物；' +
    '完整保留模型的几何造型、比例、视角、透视与材质结构，补全被标注遮挡的表面，输出干净、光照均匀的模型展示图，不要改变模型造型。' +
    (user ? `补充清理要求：${user}。` : '')
  )
}

export function buildQuickRenderPrompt(params: { presetId?: string; userPrompt?: string }): string {
  const preset = stylePresetById(params.presetId)
  const user = (params.userPrompt ?? '').trim()
  const extra = [preset ? `灯光与风格：${preset.prompt}` : '', user ? `补充要求：${user}` : '']
    .filter(Boolean)
    .join('；')
  const base =
    '一键渲染：把参考图（白模 / 线稿 / 草图）渲染为照片级写实效果图。严格保持参考图的体块、轮廓、相机视角、构图与空间关系不变，' +
    '赋予真实可信的材质（木、石材、金属、玻璃、织物等）、自然的光照与阴影、细腻的环境光遮蔽与反射，画面干净、层次丰富，不要新增或删减主要构件'
  return extra ? `${base}。${extra}。` : `${base}。`
}

export function buildPlanColorizePrompt(params: { paletteId?: string; userPrompt?: string }): string {
  const palette = planPaletteById(params.paletteId)
  const user = (params.userPrompt ?? '').trim()
  const extra = [
    palette ? `配色方案（${palette.label}）：${palette.prompt}` : '',
    user ? `补充要求：${user}` : ''
  ]
    .filter(Boolean)
    .join('；')
  const base =
    '平面填色：把参考平面线稿进行彩色填色。严格保持原有墙体、门窗、家具轮廓、尺寸标注、文字与轴线等线条的位置、粗细与清晰度完全不变，' +
    '不要移动、增删或重绘任何平面构件；只在房间地面、墙体、家具与功能分区内填充协调、低饱和、易于区分的颜色，色块边界干净并贴合原有线条，' +
    '可叠加轻柔的材质纹理与阴影，整体保持平面图可读性'
  return extra ? `${base}。${extra}。` : `${base}。`
}

export function buildFurnitureViewPrompt(
  viewId: string,
  userPrompt?: string,
  hasFrontRef = false
): string {
  const view = FURNITURE_VIEWS.find((v) => v.id === viewId) ?? FURNITURE_VIEWS[0]
  const user = (userPrompt ?? '').trim()
  const refAlign =
    hasFrontRef && view.id === 'side'
      ? '以图1（原家具参考图）的造型、材质与颜色为基础，并严格对照图2（已生成的正视图）对齐总高、座高、腿高、层板高度与纯白底风格，'
      : hasFrontRef && view.id === 'top'
        ? '以图1（原家具参考图）的造型、材质与颜色为基础，并严格对照图2（已生成的正视图）对齐总宽、左右对称结构、细节比例与纯白底风格，'
        : '以参考图中的家具为唯一对象，保持同一造型、尺寸比例、材质与颜色完全一致，'
  return (
    `家具三视图之${view.label}：${refAlign}${view.prompt}。` +
    '正交投影、无透视变形，纯白色背景，居中完整展示整件家具，轮廓清晰、细节准确，不要出现文字、标注、尺寸线、阴影道具或其它物品。' +
    (user ? `补充要求：${user}。` : '')
  )
}
