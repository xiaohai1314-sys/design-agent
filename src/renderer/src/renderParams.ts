/**
* 渲染器参数（借鉴建筑学长网页画布「渲染器」面板的形态，按本仓参数集落地）：
* 5 类渲染共用一套参数骨架，选项点选 + 自定义文本，拼成确定性中文参数串。
* 参数串与手写提示词分开存放、发送时拼接（画布节点存 renderSelection、运行时拼；
* 对话输入框以定界段托管在文本末尾，可整段替换/移除，不叠加）。
*/

export type RenderCategoryId = 'architecture' | 'interior' | 'landscape' | 'planning' | 'other'

export interface RenderParamDef {
key: string
label: string
options: string[]
}

export interface RenderCategoryDef {
id: RenderCategoryId
label: string
params: RenderParamDef[]
}

/** 一次参数选择：类别 + 各参数键的取值（选项原文或用户自定义文本） */
export interface RenderParamSelection {
category: RenderCategoryId
values: Record<string, string>
}

const PARAM_TIME: RenderParamDef = {
key: 'time',
label: '场景时间',
options: ['清晨6点', '上午9点', '正午12点', '午后15点', '黄昏18点', '夜晚21点']
}
const PARAM_LIGHTING: RenderParamDef = {
key: 'lighting',
label: '环境光影',
options: [
'明亮自然光',
'柔和自然光',
'柔和阳光',
'均匀天光',
'柔和逆光',
'侧逆光',
'清冷自然光',
'晨间柔光',
'雾感天光',
'丁达尔光影',
'雨后初晴',
'朦胧高光',
'黄金时刻',
'蓝调时刻',
'落日余晖',
'静谧深夜'
]
}
const PARAM_WEATHER: RenderParamDef = {
key: 'weather',
label: '自然天气',
options: ['晴朗', '多云', '阴天', '小雨', '暴雨', '雪天', '雾天', '雨后初晴']
}
const PARAM_SEASON: RenderParamDef = {
key: 'season',
label: '环境季节',
options: ['春季', '夏季', '秋季', '冬季']
}
const PARAM_FOG: RenderParamDef = {
key: 'fog',
label: '雾气浓度',
options: ['无雾', '轻微薄雾', '中等雾气', '浓雾']
}
const PARAM_PEOPLE: RenderParamDef = {
key: 'people',
label: '室外人物',
options: ['无人物', '少量人物点缀', '适中人流', '繁华人流']
}
const PARAM_CAMERA: RenderParamDef = {
key: 'camera',
label: '相机设备',
options: ['全画幅相机', '手机摄影', '无人机航拍', '移轴镜头']
}
const PARAM_APERTURE: RenderParamDef = {
key: 'aperture',
label: '光圈选择',
options: ['f/1.8 大光圈虚化', 'f/2.8', 'f/5.6', 'f/8 全景深', 'f/11 深景深']
}
const PARAM_ATMOSPHERE: RenderParamDef = {
key: 'atmosphere',
label: '画面氛围',
options: ['温馨', '清冷', '高级感', '烟火气', '静谧', '宏大壮阔', '浪漫']
}
const PARAM_MATERIAL: RenderParamDef = {
key: 'material',
label: '材质细节',
options: ['写实纹理', '质感细腻', '高清细节', '粗糙原始质感']
}

/** 景观：植物配置与场地类型是区分于通用项的专属字段 */
const PARAM_LANDSCAPE_TYPE: RenderParamDef = {
key: 'landscapeType',
label: '景观类型',
options: ['公园绿地', '居住区景观', '商业广场', '滨水景观', '校园景观', '屋顶花园', '庭院景观']
}
const PARAM_PLANTING: RenderParamDef = {
key: 'planting',
label: '植物配置',
options: ['草坪为主', '乔灌结合', '多层混植', '四季有景', '低维护植物']
}

/** 规划：尺度、视角与表现手法 */
const PARAM_PLAN_SCALE: RenderParamDef = {
key: 'planScale',
label: '规划尺度',
options: ['总平面图', '片区鸟瞰', '城市肌理', '街区尺度', '场地概念']
}
const PARAM_PLAN_VIEW: RenderParamDef = {
key: 'planView',
label: '表现视角',
options: ['正鸟瞰', '斜鸟瞰', '轴测', '人视', '局部放大']
}
const PARAM_PLAN_STYLE: RenderParamDef = {
key: 'planStyle',
label: '图纸风格',
options: ['写实模型', '分析图风格', '黑白线稿', '彩色总平', '概念拼贴']
}

/** 其他：用途由用户自己指定，避免与前三类的专属字段混淆 */
const PARAM_OTHER_TYPE: RenderParamDef = {
key: 'otherType',
label: '渲染用途',
options: ['产品展示', '概念示意', '汇报插图', '社交媒体', '竞赛展板', '其他']
}
const PARAM_OTHER_NOTE: RenderParamDef = {
key: 'otherNote',
label: '特别要求',
options: ['保持简洁', '突出主体', '强调材质', '偏艺术化', '严格写实']
}

const COMMON_PARAMS: RenderParamDef[] = [
PARAM_TIME,
PARAM_LIGHTING,
PARAM_WEATHER,
PARAM_SEASON,
PARAM_FOG,
PARAM_PEOPLE,
PARAM_CAMERA,
PARAM_APERTURE,
PARAM_ATMOSPHERE,
PARAM_MATERIAL
]

export const RENDER_CATEGORIES: RenderCategoryDef[] = [
{
id: 'architecture',
label: '建筑渲染',
params: [
{
key: 'buildingType',
label: '建筑类型',
options: [
'住宅建筑',
'别墅建筑',
'办公建筑',
'商业建筑',
'校园建筑',
'酒店建筑',
'展览建筑',
'医院建筑',
'体育建筑',
'工业建筑',
'乡村建筑',
'其他建筑'
]
},
...COMMON_PARAMS,
{
key: 'plants',
label: '植物数量',
options: ['无植物', '少量点缀', '适中', '丰富茂盛']
}
]
},
{
id: 'interior',
label: '室内渲染',
params: [
{
key: 'interiorStyle',
label: '室内风格',
options: ['现代简约', '新中式', '意式', '侘寂', '奶油风', '工业风']
},
...COMMON_PARAMS
]
},
{
id: 'landscape',
label: '景观渲染',
params: [PARAM_LANDSCAPE_TYPE, PARAM_PLANTING, ...COMMON_PARAMS]
},
{
id: 'planning',
label: '规划渲染',
params: [PARAM_PLAN_SCALE, PARAM_PLAN_VIEW, PARAM_PLAN_STYLE, ...COMMON_PARAMS]
},
{
id: 'other',
label: '其他渲染',
params: [PARAM_OTHER_TYPE, PARAM_OTHER_NOTE, ...COMMON_PARAMS]
}
]

export function renderCategoryDef(id: RenderCategoryId): RenderCategoryDef {
return RENDER_CATEGORIES.find((c) => c.id === id)?? RENDER_CATEGORIES[0]
}

export function emptyRenderSelection(
category: RenderCategoryId = 'architecture'
): RenderParamSelection {
return { category, values: {}}
}

/** 已选参数个数（非空取值） */
export function countRenderSelection(selection: RenderParamSelection): number {
return Object.values(selection.values).filter((v) => typeof v === 'string' && v.trim()).length
}

/**
* 把选择拼成确定性中文参数串：按类别定义的参数顺序输出「标签：取值」，
* 以「；」连接；无任何选择时返回空串。
*/
export function composeRenderParams(selection: RenderParamSelection): string {
const def = renderCategoryDef(selection.category)
const parts: string[] = []
for (const param of def.params) {
const value = selection.values[param.key]?.trim()
if (value) parts.push(`${param.label}：${value}`)
}
return parts.join('；')
}

/** 校验/清洗外部来的选择对象（收藏读取、识别回填共用）：未知类别回落建筑类，未知键丢弃 */
export function sanitizeRenderSelection(raw: unknown): RenderParamSelection {
if (!raw || typeof raw!== 'object') return emptyRenderSelection()
const obj = raw as { category?: unknown; values?: unknown}
const category = RENDER_CATEGORIES.some((c) => c.id === obj.category)
? (obj.category as RenderCategoryId)
: 'architecture'
const def = renderCategoryDef(category)
const knownKeys = new Set(def.params.map((p) => p.key))
const values: Record<string, string> = {}
if (obj.values && typeof obj.values === 'object') {
for (const [k, v] of Object.entries(obj.values as Record<string, unknown>)) {
if (knownKeys.has(k) && typeof v === 'string' && v.trim()) values[k] = v.trim()
}
}
return { category, values}
}

// ---------- 对话输入框的参数段托管（定界段：替换而非叠加，可整段移除） ----------

export const RENDER_SEGMENT_MARKER = '「渲染参数」'

/** 从文本末尾的参数段里取出参数串；没有参数段返回 null */
export function extractRenderSegment(text: string): string | null {
const idx = text.lastIndexOf(RENDER_SEGMENT_MARKER)
if (idx < 0) return null
const seg = text.slice(idx + RENDER_SEGMENT_MARKER.length).trim()
return seg || null
}

/** 移除文本中的参数段（连同它前面的换行），返回剩余正文 */
export function stripRenderSegment(text: string): string {
const idx = text.lastIndexOf(RENDER_SEGMENT_MARKER)
if (idx < 0) return text
return text.slice(0, idx).replace(/\s+$/, '')
}

/** 把参数串以定界段形式附加到文本末尾；已有参数段先整段替换，segment 为空则只移除 */
export function applyRenderSegment(text: string, segment: string): string {
const base = stripRenderSegment(text)
const seg = segment.trim()
if (!seg) return base
return base? `${base}\n${RENDER_SEGMENT_MARKER}${seg}`: `${RENDER_SEGMENT_MARKER}${seg}`
}

// ---------- 参考图识别参数（视觉模型反推 → JSON → 回填面板） ----------

/**
 * 识别任务的固定指令：附一张用户自己的参考图，要求模型只返回一个 JSON 对象，
 * 键限于该类参数定义（英文 key），值限于选项原文或简短自由文本。
 */
export function buildRecognitionInstruction(category: RenderCategoryId): string {
  const def = renderCategoryDef(category)
  const lines = def.params.map(
    (p) => `- ${p.key}（${p.label}）：可选值 ${p.options.join(' / ')}`
  )
  return [
    '请只分析我附带的这张参考图，反推出它的渲染参数。',
    `参数类别：${def.label}。逐项判断下表参数，图中判断不了的项直接省略，不要编造。`,
    ...lines,
    '输出要求：只输出一个 JSON 对象，不要任何解释、不要代码围栏。键用上表英文 key，值用可选值原文；可选值都不贴切时可用不超过 8 个字的自由文本。',
    '示例：{"time":"黄昏18点","lighting":"丁达尔光影","weather":"晴朗"}'
  ].join('\n')
}

/**
 * 解析模型回复为参数选择（容错）：剥 markdown 代码围栏、截取首个 JSON 对象、
 * 键接受英文 key 或中文标签、值只收非空字符串（选项或自由文本），
 * 未知键/非法值丢弃；没有任何有效项时返回 null。
 */
export function parseRecognitionJson(
  text: string,
  category: RenderCategoryId
): RenderParamSelection | null {
  if (!text?.trim()) return null
  const unfenced = text.replace(/```(?:json)?/gi, '')
  const start = unfenced.indexOf('{')
  const end = unfenced.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(unfenced.slice(start, end + 1))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const obj = parsed as Record<string, unknown>
  const source =
    obj.values && typeof obj.values === 'object'
      ? (obj.values as Record<string, unknown>)
      : obj
  const def = renderCategoryDef(category)
  const keyByAlias = new Map<string, string>()
  for (const p of def.params) {
    keyByAlias.set(p.key.toLowerCase(), p.key)
    keyByAlias.set(p.label, p.key)
  }
  const values: Record<string, string> = {}
  for (const [rawKey, rawVal] of Object.entries(source)) {
    const key = keyByAlias.get(rawKey) ?? keyByAlias.get(rawKey.toLowerCase())
    if (!key || typeof rawVal !== 'string') continue
    const v = rawVal.trim()
    if (v) values[key] = v
  }
  if (Object.keys(values).length === 0) return null
  return sanitizeRenderSelection({ category, values })
}

// ---------- 收藏（本地存储，与画布同法走 localStorage） ----------

export interface RenderParamFavorite {
name: string
selection: RenderParamSelection
}

const FAVORITES_KEY = 'design-agent:render-param-favorites:v1'

export function loadRenderParamFavorites(): RenderParamFavorite[] {
try {
const raw = localStorage.getItem(FAVORITES_KEY)
if (!raw) return []
const parsed = JSON.parse(raw) as unknown
if (!Array.isArray(parsed)) return []
return parsed
.filter(
(f): f is RenderParamFavorite =>
Boolean(f) && typeof f === 'object' && typeof (f as RenderParamFavorite).name === 'string'
)
.map((f) => ({ name: f.name, selection: sanitizeRenderSelection(f.selection)}))
} catch {
return []
}
}

export function saveRenderParamFavorites(list: RenderParamFavorite[]): void {
try {
localStorage.setItem(FAVORITES_KEY, JSON.stringify(list))
} catch {
// 忽略存储配额或隐私模式异常
}
}
