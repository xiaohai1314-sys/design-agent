import type { AgentAttachment } from '@shared/protocol'
import type { CanvasNode } from './canvasModel'

/**
 * 画布动作节点的运行文本（自 canvasModel.ts 外移，守住 800 行冻结线）：
 * 这些文本只描述「怎么让智能体执行」，不参与图结构计算。
 */

/**
 * videoGen 节点的运行文本：明确要求走 generate_video 工具（异步视频任务），
 * 连入的第一张 image 节点作首帧；没有首帧时为文生视频。
 */
export function buildVideoTaskText(node: CanvasNode, refs: AgentAttachment[]): string {
  const desc = (node.prompt ?? '').trim()
  const firstFrame = refs.find((r) => r.kind === 'image')
  const lines = [
    `请用视频生成工具 generate_video 生成一段视频：${desc}`,
    firstFrame
      ? `首帧图已随消息附带（${firstFrame.path}），调用时把 first_frame_image_path 设为该路径做图生视频。`
      : '没有首帧图，按文字描述直接文生视频。',
    '视频生成耗时较长，请耐心等工具返回；完成后调用 deliver 交付视频文件。若没有渠道启用视频协议或全部失败，如实告诉我，不要用图片代替。'
  ]
  return lines.join('\n')
}

/**
 * agent 节点的运行文本：以 modeling 口径发起一个智能体任务（走现有发送链路，不新造任务系统）。
 * 参考图经附件随消息带入，文本里给出路径清单与步数上限约束。
 */
export function buildAgentTaskText(node: CanvasNode, refs: AgentAttachment[]): string {
  const goal = (node.goal ?? '').trim()
  const steps = node.maxSteps && node.maxSteps > 0 ? node.maxSteps : 40
  const lines = [
    `请完成一个三维建模任务：${goal}`,
    refs.length > 0
      ? `参考图已随消息附带（共 ${refs.length} 张：${refs.map((r) => r.path).join('；')}），建模前先看图确认造型与尺度关系。`
      : '没有参考图，按目标描述中的尺度与造型要求建模，关键尺寸缺失时先向我确认，不要静默编造。',
    `执行约束：先确认宿主（SketchUp / Blender 等）连接与单位基准，优先走参数化预置与宿主技能管线；总工具步数控制在 ${steps} 步以内，超出先暂停汇报进度；建完做视觉验收并把模型文件与验收图交付给我。`
  ]
  return lines.join('\n')
}
