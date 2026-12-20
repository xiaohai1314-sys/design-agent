/**
 * 画布生成节点（第二批：高清放大 / 图层分解 / 灯光与风格迁移 / 多角度 / 分镜拼图）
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
