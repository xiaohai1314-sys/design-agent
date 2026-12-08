/**
* 画布点选局部改（功能二）的纯逻辑：选区模型（归一化坐标）、选区包围盒、
* 渠道协议 → 编辑策略判定、任务文本组装、裁剪贴回的绘制参数换算。
*
* 两种落法（不伪造打通）：
* - mask：渠道走 /images edits 且能带 mask 参数 → 运行时把 mask 一并提交，
* 结果是整图编辑，交付物直接落新节点；
* - crop：渠道只有图生图能力 → 裁剪选区小图 → 图生图编辑 → 按原坐标贴回原图合成，
* 合成图落新节点；
* - unsupported：渠道协议两条路都走不通（如 ComfyUI 工作流渠道），UI 明示并禁用。
*
* 策略在发起前按「运行时同款降级链」预判（predictLocalEditStrategy）：用与运行时
* 相同的 resolveImageChannels + sortChannelsForRole('edit') 解析出实际会命中的
* 首个编辑渠道，再按该渠道协议定策略——预判不支持 mask 就直接走 crop 并在
* 确认界面明示，不再等跑完才发现 mask 被吞。残余边界：同一渠道内 /images 与
* /chat 互为兜底，若预判为 mask 的渠道其 /images/edits 端点失败，运行时会退到
* 该渠道的 chat 路径（mask 被忽略），工具结果文案会如实说明。
*/
import { resolveImageGenChannels, sortChannelsForRole } from '../../shared/imageChannels'
import type { ImageGenChannel, ImageGenConfig } from '../../shared/protocol'

export interface NormRect {
  x: number
  y: number
  w: number
  h: number
  /** 落笔序号（与笔刷共用一条时间线），缺省 0 */
  seq?: number
}

export interface BrushStroke {
/** 归一化坐标点序列（相对图片宽/高） */
points: Array<{ x: number; y: number}>
/** 笔刷半径（归一化，相对图片宽度） */
radius: number
/** true = 橡皮（从选区里擦除） */
erase: boolean
  /** 落笔序号（与矩形共用一条时间线），缺省 0 */
  seq?: number
}

export interface LocalEditSelection {
rects: NormRect[]
strokes: BrushStroke[]
}

export const emptyLocalEditSelection = (): LocalEditSelection => ({ rects: [], strokes: []})

export function hasSelection(sel: LocalEditSelection): boolean {
return sel.rects.length > 0 || sel.strokes.some((s) =>!s.erase && s.points.length > 0)
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))

/** 归一化一个拖拽矩形（两点任意方向 → 左上 + 宽高，夹紧到 [0,1]） */
export function normalizeRect(
x1: number,
y1: number,
x2: number,
y2: number
): NormRect {
const x = clamp01(Math.min(x1, x2))
const y = clamp01(Math.min(y1, y2))
return {
x,
y,
w: clamp01(Math.max(x1, x2)) - x,
h: clamp01(Math.max(y1, y2)) - y
}
}

/**
* 选区在原图上的像素包围盒：矩形 + 非橡皮笔刷（点 ± 半径）的并集，
* 夹紧到图片范围；太小（<8px）或无选区返回 null。
*/
export function selectionBBox(
sel: LocalEditSelection,
imgW: number,
imgH: number
): { x: number; y: number; w: number; h: number} | null {
let minX = Infinity
let minY = Infinity
let maxX = -Infinity
let maxY = -Infinity
const eat = (x: number, y: number): void => {
minX = Math.min(minX, x)
minY = Math.min(minY, y)
maxX = Math.max(maxX, x)
maxY = Math.max(maxY, y)
}
for (const r of sel.rects) {
if (r.w <= 0 || r.h <= 0) continue
eat(r.x, r.y)
eat(r.x + r.w, r.y + r.h)
}
for (const s of sel.strokes) {
if (s.erase) continue
for (const p of s.points) {
eat(p.x - s.radius, p.y - s.radius * (imgW / Math.max(1, imgH)))
eat(p.x + s.radius, p.y + s.radius * (imgW / Math.max(1, imgH)))
}
}
if (!Number.isFinite(minX)) return null
const x = Math.max(0, Math.floor(clamp01(minX) * imgW))
const y = Math.max(0, Math.floor(clamp01(minY) * imgH))
const x2 = Math.min(imgW, Math.ceil(clamp01(maxX) * imgW))
const y2 = Math.min(imgH, Math.ceil(clamp01(maxY) * imgH))
if (x2 - x < 8 || y2 - y < 8) return null
return { x, y, w: x2 - x, h: y2 - y}
}

// ---------- 策略判定 ----------

export type LocalEditStrategy = 'mask' | 'crop' | 'unsupported'

export interface LocalEditChannelLike {
protocol?: string
model?: string
editModel?: string
}

/**
* 与 imageChannelExec 的 chat-first 判定保持同一口径（源头在运行时，
* 这里复制一份并注明：gemini/nano-banana 系模型名 → chat 出图）。
*/
export const CHAT_IMAGE_FIRST_RE = /(gemini-|nano-?banana|banana)/i

export function channelPrefersChatImages(ch: LocalEditChannelLike): boolean {
if (ch.protocol === 'chat-first') return true
if (ch.protocol === 'images-first') return false
if (ch.protocol === 'auto' ||!ch.protocol) {
return CHAT_IMAGE_FIRST_RE.test(ch.editModel || ch.model || '')
}
return false
}

export function resolveLocalEditStrategy(
primary: LocalEditChannelLike | null | undefined,
imageGenEnabled: boolean
): { strategy: LocalEditStrategy; reason: string} {
if (!imageGenEnabled ||!primary) {
// 未配置专用生图渠道时走聊天档案回落链：只有图生图语义可用 → 裁剪贴回
return {
strategy: 'crop',
reason: '未配置专用生图渠道，将走聊天档案的图生图能力：裁剪选区编辑后贴回合成'
}
}
const proto = primary.protocol?? 'auto'
if (proto === 'controlnet') {
return {
strategy: 'unsupported',
reason: '当前主渠道是 ComfyUI 工作流渠道，不接受通用 mask / 裁剪编辑语义，局部修改不可用；请先在设置里切换主渠道'
}
}
if (proto === 'ark') {
return {
strategy: 'crop',
reason: '当前主渠道（Ark）只支持图生图、无 mask 编辑：将裁剪选区编辑后按原坐标贴回合成'
}
}
if (channelPrefersChatImages(primary)) {
return {
strategy: 'crop',
reason: '当前主渠道走 chat 出图（无 mask 参数）：将裁剪选区编辑后按原坐标贴回合成'
}
}
return {
strategy: 'mask',
reason: '当前主渠道走 /images edits 且支持 mask：将按选区 mask 局部重绘（选区外保持不变）'
}
}

// ---------- 降级链预判（第 4 项：发起前预判实际命中的渠道） ----------

export type LocalEditVia = 'mask' | 'chat' | 'ark' | 'controlnet' | 'fallback'

export interface LocalEditPrediction {
  strategy: LocalEditStrategy
  reason: string
  /** 预判实际命中的渠道名；走聊天档案回落时为 null */
  channelName: string | null
  via: LocalEditVia
}

/** 单渠道的编辑路径口径（与 resolveLocalEditStrategy 同一判定，抽出供预判复用） */
export function channelEditVia(
  ch: LocalEditChannelLike
): 'mask' | 'chat' | 'ark' | 'controlnet' {
  const proto = ch.protocol ?? 'auto'
  if (proto === 'controlnet') return 'controlnet'
  if (proto === 'ark') return 'ark'
  if (channelPrefersChatImages(ch)) return 'chat'
  return 'mask'
}

/**
 * 按运行时同款降级链预判局部改策略（纯函数）：
 * 1. resolveImageChannels（与运行时同一函数）取启用且有 key 的渠道；
 * 2. 镜像运行时的可用性过滤：首渠道保留，其余要求 baseUrl + model 完整；
 * 3. sortChannelsForRole(pool, 'edit')（与运行时同一函数）排序，取首个——
 *    它就是实际执行时会先命中的渠道，按它的协议定策略。
 * 池为空时运行时回退主对话模型出图（chat 口径）→ crop。
 */
export function predictLocalEditStrategy(
  config?: ImageGenConfig | null,
  sceneParam?: { featureCode?: string; toolTitle?: string } | null
): LocalEditPrediction {
  const resolved = resolveImageGenChannels(config ?? undefined)
  const pool = resolved.filter((c, i) => i === 0 || (c.baseUrl.trim() && c.model.trim()))
  if (pool.length === 0) {
    return {
      strategy: 'crop',
      via: 'fallback',
      channelName: null,
      reason:
        '未配置可用的专用生图渠道，将走主对话模型的图生图能力：将用裁剪方式——裁剪选区编辑后按原坐标贴回合成'
    }
  }
  const head: ImageGenChannel = sortChannelsForRole(pool, 'edit')[0]
  // 注意：当本轮有 sceneParam 且运行时按任务路由改角色时，实际渠道可能与这里不同；
  // 这类场景由调用方传 sceneParam 后禁用 mask 保证文案（见 CanvasLocalEdit 的显示口径）。
  const via = channelEditVia(head)
  const name = head.name || '未命名渠道'
  switch (via) {
    case 'mask':
      return {
        strategy: 'mask',
        via,
        channelName: name,
        reason: `已按降级链预判：实际会命中的编辑渠道是「${name}」，走 /images edits 且支持 mask，将按选区 mask 局部重绘（选区外保持不变）`
      }
    case 'ark':
      return {
        strategy: 'crop',
        via,
        channelName: name,
        reason: `已按降级链预判：实际会命中的编辑渠道是「${name}」（Ark 只支持图生图、无 mask 编辑），将用裁剪方式：裁剪选区编辑后按原坐标贴回合成`
      }
    case 'chat':
      return {
        strategy: 'crop',
        via,
        channelName: name,
        reason: `已按降级链预判：实际会命中的编辑渠道是「${name}」（chat 出图、无 mask 参数），将用裁剪方式：裁剪选区编辑后按原坐标贴回合成`
      }
    case 'controlnet':
      return {
        strategy: 'unsupported',
        via,
        channelName: name,
        reason: `已按降级链预判：实际会命中的编辑渠道是「${name}」（ComfyUI 工作流渠道，不接受通用 mask / 裁剪编辑语义），局部修改不可用；请先在设置里调整渠道顺序或切换渠道`
      }
  }
}

// ---------- 任务文本 ----------

export function buildLocalEditTaskText(input: {
instruction: string
strategy: 'mask' | 'crop'
sourcePath: string
cropPath?: string
maskPath?: string
bbox: { x: number; y: number; w: number; h: number}
imgW: number
imgH: number
}): string {
const { instruction, strategy, sourcePath, cropPath, maskPath, bbox, imgW, imgH} = input
if (strategy === 'mask') {
return [
`请对图片做局部修改，只改选区、其余部分保持不变。`,
`原图：${sourcePath}（${imgW}×${imgH}）。选区 mask 图：${maskPath}（透明区域 = 要修改的选区，选区像素范围 x=${bbox.x} y=${bbox.y} w=${bbox.w} h=${bbox.h}）。`,
`修改要求：${instruction}`,
`请调用图片编辑工具 edit_image_with_ref：reference_image_path 用原图路径，mask_image_path 用上面的 mask 图路径（运行时会把 mask 作为 /images/edits 的 mask 参数提交）；编辑完成后调用 deliver 交付结果图文件。不要用文字描述代替出图。`
].join('\n')
}
return [
`随附图片是原图 ${sourcePath}（${imgW}×${imgH}）中截取的一小块区域（原图坐标 x=${bbox.x} y=${bbox.y} w=${bbox.w} h=${bbox.h}）。`,
`请只编辑这张裁剪图：${instruction}`,
`保持这张裁剪图的构图、视角与边界内容不变（系统会把它按原坐标贴回原图合成，改动边界会露馅）；编辑完成后调用 deliver 交付结果图文件。不要用文字描述代替出图。`
].join('\n')
}

// ---------- 裁剪贴回合成的绘制参数 ----------

/**
 * 贴回绘制参数：编辑后的裁剪图按「等比 contain」缩放后居中贴进 bbox——
 * 尺寸与原 bbox 比例不一致时不再强行非等比拉伸（会把人/家具拉扁）；
 * 留白区域保留原图像素，边缘由调用方做羽化过渡。
 */
export function pasteBackDrawParams(
  bbox: { x: number; y: number; w: number; h: number },
  editedW: number,
  editedH: number
): { dx: number; dy: number; dw: number; dh: number } {
  const bw = Math.max(1, bbox.w)
  const bh = Math.max(1, bbox.h)
  if (!(editedW > 0) || !(editedH > 0)) {
    return { dx: bbox.x, dy: bbox.y, dw: bw, dh: bh }
  }
  const scale = Math.min(bw / editedW, bh / editedH)
  const dw = editedW * scale
  const dh = editedH * scale
  return { dx: bbox.x + (bw - dw) / 2, dy: bbox.y + (bh - dh) / 2, dw, dh }
}
