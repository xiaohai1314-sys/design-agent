import { existsSync, statSync } from 'node:fs'
import { basename, isAbsolute, resolve } from 'node:path'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import { fileCategoryOf } from '@shared/fileCategory'
import type { Deliverable } from '@shared/protocol'
import { TOOL_NAMES } from './toolNames'
import { deliveryContentError } from './deliveryContent'
import { isModelArtifact } from '../modelingRoute'

function normalizeWinDrivePath(raw: string): string {
  // 修正类似 "/D:/foo/bar" 的路径写法 —— 对齐原版 Jue(t)
  if (/^\/[a-zA-Z]:[\\/]/.test(raw)) {
    return raw.slice(1)
  }
  return raw
}

export function createDeliverTool(params: {
  rootDir: string
  onDeliver: (items: Deliverable[]) => void
  /** 本轮 review_image 的裁决：未通过的图片禁止交付（硬闸门），显式 hard 还要求图片已审 */
  getReviewVerdict?: (path: string) => { pass: boolean; issues: string[] } | undefined
  /** 闸门强度：显式 hard 要求通过，soft 仅提示，未配置时兼容无审图模型的工作区 */
  reviewGate?: 'hard' | 'soft'
  validateModel?: (path: string, jobDir?: string) => Promise<string[]>
}): DynamicStructuredTool {
  return new DynamicStructuredTool({
    name: TOOL_NAMES.DELIVER,
    description:
      '把已落盘的正式成品交付给用户（文档/表格/PPT/PDF/图片/图纸/压缩包，含生成的图片）。保存到磁盘不等于交到用户手里——这一步才是交付本身，不调用户就收不到成品。改动已交付的文件后要重新交付；中间脚本、临时文件、过程产物不要交付；纯文本回答或只读分析不要调用。',
    schema: z.object({
      items: z
        .array(
          z.object({
            path: z.string().describe('已生成成品文件的路径（相对工作区根目录或本机绝对路径）'),
            modeling_job_dir: z.string().optional().describe('宿主模型的建模任务包目录；自动建模模型自动识别'),
            replaces_plan_path: z.string().optional().describe('改用宿主完成失败的自动建模任务时，填该任务原始 plan_path')
          })
        )
        .describe('要交付给用户的正式成品列表')
    }),
    func: async ({ items }) => {
      const valid: Deliverable[] = []
      const problems: string[] = []
      const unreviewedImages: string[] = []
      const softFailed: string[] = []

      for (const item of items) {
        const cleaned = normalizeWinDrivePath(item.path.trim())
        const resolved = isAbsolute(cleaned) ? resolve(cleaned) : resolve(params.rootDir, cleaned)
        if (!existsSync(resolved)) {
          problems.push(`- ${item.path}（按 ${resolved} 查找）：不存在或无法访问`)
          continue
        }
        try {
          const st = statSync(resolved)
          if (!st.isFile()) {
            problems.push(`- ${item.path}：是目录而非文件，请交付具体文件`)
            continue
          }
          const contentError = await deliveryContentError(resolved, st.size)
          if (contentError) {
            problems.push(`- ${item.path}：${contentError}`)
            continue
          }
          const title = basename(resolved)
          if (isModelArtifact(title) && params.validateModel) {
            const blockers = await params.validateModel(resolved, item.modeling_job_dir)
            if (blockers.length) {
              problems.push(`- ${item.path}：建模验收未通过（${blockers.join('；')}）。请自动修复并重测后再交付。`)
              continue
            }
          }
          const kind = fileCategoryOf(title, resolved)
          const verdict = kind === 'image' ? params.getReviewVerdict?.(resolved) : undefined
          if (verdict && !verdict.pass) {
            const detail = verdict.issues.length ? `（${verdict.issues.join('；')}）` : ''
            if (params.reviewGate === 'soft') {
              // 软闸门：不拦截，但仍把未通过写进交付备注，提醒用户过目
              softFailed.push(`${title}${detail}`)
            } else {
              problems.push(
                `- ${item.path}：未通过自动审图${detail}。请按审图建议调整提示词重出并再审，或如实告知用户问题；不要把不合格的图当成品交付。`
              )
              continue
            }
          }
          if (kind === 'image' && !verdict) {
            if (params.reviewGate === 'hard') {
              problems.push(`- ${title}：尚未审图，请对当前图片执行 review_image 并通过后再交付`)
              continue
            }
            unreviewedImages.push(title)
          }
          valid.push({
            path: resolved,
            title,
            kind,
            size: st.size
          })
        } catch {
          problems.push(`- ${item.path}：无法读取文件状态`)
        }
      }

      if (problems.length > 0) {
        throw new Error(
          [
            '不能交付以下路径：',
            ...problems,
            '请逐项处理上述问题后重新交付，本批次尚未交付。'
          ].join('\n')
        )
      }

      if (valid.length > 0) {
        params.onDeliver(valid)
      }

      const notes: string[] = []
      if (unreviewedImages.length > 0) {
        notes.push(
          `其中 ${unreviewedImages.length} 张图片未经自动审图（${unreviewedImages.join('、')}），请在回复里提醒用户过目确认`
        )
      }
      if (softFailed.length > 0) {
        notes.push(
          `其中 ${softFailed.length} 张未通过自动审图（${softFailed.join('；')}），已按软闸门交付，请在回复里如实说明问题`
        )
      }
      const reviewNote = notes.length > 0 ? `；${notes.join('；')}` : ''
      return valid.length > 0
        ? `已把 ${valid.length} 项成品交付给用户（${valid.map((v) => v.title).join('、')}）${reviewNote}。若之后又修改了已交付的文件，改完要重新交付。`
        : '未交付任何成品（items 为空）。'
    }
  })
}
