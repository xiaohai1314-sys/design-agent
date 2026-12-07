import type { CalibLines, Pt } from './calibrationGeometry'

/**
 * 把人工 4 线定标结果转成发给智能体的指令文本：智能体据此直接调用
 * calibrate_perspective，不再靠猜像素坐标。纯函数，可单测。
 */
export function buildPerspectiveCalibrationPrompt(input: {
  imagePath: string
  lines: CalibLines
  knownMm: number
  imageSize: { w: number; h: number }
  evidencePack?: string
}): string {
  const { imagePath, lines, knownMm, imageSize } = input
  const p = (pt: Pt): string => `{x: ${pt.x.toFixed(2)}, y: ${pt.y.toFixed(2)}}`
  const parts: string[] = [
    '参考图已用 4 线定标器人工标定完成（亚像素坐标，图像像素原点左上）。',
    '请直接调用 calibrate_perspective 工具，参数如下（不要再猜像素坐标）：',
    '',
    `reference_image: ${imagePath.replace(/\\/g, '/')}`,
    `image_width: ${imageSize.w}`,
    `image_height: ${imageSize.h}`,
    `line_a1: ${p(lines.x1.a)}  line_a2: ${p(lines.x1.b)}`,
    `line_b1: ${p(lines.x2.a)}  line_b2: ${p(lines.x2.b)}`,
    `line_y1a: ${p(lines.y1.a)}  line_y1b: ${p(lines.y1.b)}`,
    `line_y2a: ${p(lines.y2.a)}  line_y2b: ${p(lines.y2.b)}`,
    `known_p1: ${p(lines.known.a)}  known_p2: ${p(lines.known.b)}`,
    `known_mm: ${knownMm}`
  ]
  if (lines.verticalSegments && lines.verticalSegments.length > 0) {
    parts.push(
      `vertical_segments: [${lines.verticalSegments
        .map((s) => `{a: ${p(s.a)}, b: ${p(s.b)}}`)
        .join(', ')}]`
    )
  }
  parts.push(
    `evidence_pack: ${input.evidencePack ?? '.design-agent/models/evidence_pack.json'}（不存在时 create_if_missing=true）`,
    '',
    '定标结果写回依据包后，按验收相机脚本继续后续建模流程。'
  )
  return parts.join('\n')
}
