/**
 * 对话生图区的「视频」开关（功能三）：与全景/渲染参数段同一约定——在输入文本尾部
 * 维护一段带标记的指令段，开启时附加、关闭时剥离。发送后智能体读到该段即改用
 * generate_video 工具（图生视频：把用户附带的图片作首帧）。
 * 画布侧不走文本段：视频节点直接在任务文本里写明工具与首帧（canvasModel.buildVideoTaskText）。
 */

export const VIDEO_SEGMENT_TEXT =
  '请改用视频生成工具 generate_video 生成视频（不要生成静态图片）：' +
  '以我附带的图片作为首帧（没有附带图片则按文字直接生成），提示词用上面描述的画面与镜头运动；' +
  '生成完成后调用 deliver 交付视频文件。'

const SEGMENT_MARKER = '「视频生成」'
const SEGMENT_RE = /\n?「视频生成」[^\n]*/g

export function applyVideoSegment(text: string): string {
  const base = stripVideoSegment(text).replace(/\s+$/, '')
  const segment = `${SEGMENT_MARKER}${VIDEO_SEGMENT_TEXT}`
  return base ? `${base}\n${segment}` : segment
}

export function stripVideoSegment(text: string): string {
  return text.replace(SEGMENT_RE, '').replace(/\n{3,}/g, '\n\n')
}

export function hasVideoSegment(text: string): boolean {
  return text.includes(SEGMENT_MARKER)
}
