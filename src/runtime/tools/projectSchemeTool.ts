import { existsSync } from 'node:fs'
import { DynamicStructuredTool } from '@langchain/core/tools'
import { z } from 'zod'
import { capturePreEditSnapshot } from '@shared/fileSnapshots'
import {
  applySchemeSnapshot,
  emptyProfile,
  loadProjectProfile,
  nextSchemeId,
  saveProjectProfile,
  snapshotProfileForScheme,
  summarizeProfile,
  type ProjectProfile,
  type ProjectScheme
} from '../projectProfile'
import { TOOL_NAMES } from './toolNames'

function schemeSummary(scheme: ProjectScheme): string {
  const profile = scheme.profile
  const bits = [
    profile.total_area_m2 !== undefined ? `${profile.total_area_m2}㎡` : profile.area_text || '',
    profile.rooms?.length ? `${profile.rooms.length} 个房间` : '',
    scheme.quote_total !== undefined
      ? `报价 ${scheme.quote_total}`
      : profile.budget?.total !== undefined
        ? `预算 ${profile.budget.total}`
        : '',
    profile.style?.direction || '',
    scheme.render_images?.length ? `${scheme.render_images.length} 张效果图` : ''
  ].filter(Boolean)
  return bits.join('｜') || '（空方案）'
}

/**
 * project_scheme：同一项目下的方案分支。
 * create 把当前档案存成命名方案，switch 把方案套回档案，compare 输出对比表；
 * 方案之间共享项目决策（decisions）、记忆与方案列表本身。
 */
export function createProjectSchemeTool(params: {
  profilePath: string
  rootDir: string
}): DynamicStructuredTool {
  const snapshotBeforeWrite = (label: string): void => {
    if (!existsSync(params.profilePath)) return
    try {
      capturePreEditSnapshot({
        targetPath: params.profilePath,
        rootDir: params.rootDir,
        sourceTool: TOOL_NAMES.PROJECT_SCHEME,
        summary: label
      })
    } catch {
      // 快照失败不阻断保存
    }
  }

  return new DynamicStructuredTool({
    name: TOOL_NAMES.PROJECT_SCHEME,
    description:
      '管理项目的方案分支（同一项目的多个候选方案）：' +
      'action=create 把当前项目档案存成一个命名方案（name 必填，note / render_images / quote_file / quote_total 可选）；' +
      'action=list 列出所有方案；action=switch 切换到某个方案（id 或 name）；' +
      'action=delete 删除方案；action=compare 输出方案对比表（面积 / 房间数 / 预算与报价 / 风格 / 主材 / 效果图 / 硬约束）。' +
      '用户要在 2~3 个方案之间做取舍（不同布局、材料或造价）时，先用 create 把当前方案存下来，改完再 create 一次，最后 compare。' +
      '方案共享项目级决策与记忆，不复制它们。',
    schema: z.object({
      action: z.enum(['list', 'create', 'switch', 'delete', 'compare']).describe('要执行的操作'),
      name: z.string().optional().describe('create 的方案名；switch / delete 也可用名称匹配'),
      id: z.string().optional().describe('方案 id（S1、S2…）'),
      note: z.string().optional().describe('create 时的备注，如「两房朝南 / 造价优先」'),
      render_images: z.array(z.string()).optional().describe('create 时挂载到本方案的效果图路径列表'),
      quote_file: z.string().optional().describe('create 时挂载到本方案的造价单路径'),
      quote_total: z.number().optional().describe('create 时记录的本方案造价合计（元）')
    }),
    func: async ({ action, name, id, note, render_images, quote_file, quote_total }) => {
      const current = loadProjectProfile(params.profilePath) ?? emptyProfile()
      const schemes = current.schemes ?? []
      const find = (): ProjectScheme | undefined => {
        const key = name?.trim()
        if (id) return schemes.find((scheme) => scheme.id === id)
        if (key) {
          return schemes.find((scheme) => scheme.name === key) ?? schemes.find((scheme) => scheme.name.includes(key))
        }
        return undefined
      }

      if (action === 'list') {
        if (schemes.length === 0) return '项目还没有方案分支。可以用 create 把当前档案存为第一个方案。'
        return schemes
          .map(
            (scheme) =>
              `${scheme.id === current.active_scheme ? '●' : '○'} ${scheme.id} ${scheme.name}${
                scheme.note ? `（${scheme.note}）` : ''
              }：${schemeSummary(scheme)}`
          )
          .join('\n')
      }

      if (action === 'create') {
        if (!name?.trim()) throw new Error('create 需要方案名 name')
        const trimmed = name.trim()
        const existing = schemes.find((scheme) => scheme.name === trimmed)
        const nextId = existing ? existing.id : nextSchemeId(schemes)
        const nextRenders =
          render_images !== undefined
            ? render_images.map((p: string) => p.trim()).filter(Boolean)
            : existing?.render_images
        const nextQuoteFile = quote_file !== undefined ? quote_file.trim() || undefined : existing?.quote_file
        const nextQuoteTotal =
          quote_total !== undefined && Number.isFinite(quote_total) ? quote_total : existing?.quote_total
        const scheme: ProjectScheme = {
          id: nextId,
          name: trimmed,
          ...(note?.trim() ? { note: note.trim() } : existing?.note ? { note: existing.note } : {}),
          created_at: new Date().toISOString(),
          ...(nextRenders && nextRenders.length > 0 ? { render_images: nextRenders } : {}),
          ...(nextQuoteFile ? { quote_file: nextQuoteFile } : {}),
          ...(nextQuoteTotal !== undefined ? { quote_total: nextQuoteTotal } : {}),
          profile: snapshotProfileForScheme(current)
        }
        const nextSchemes = existing
          ? schemes.map((item) => (item.id === existing.id ? scheme : item))
          : [...schemes, scheme]
        snapshotBeforeWrite('project_scheme_create')
        saveProjectProfile(params.profilePath, { ...current, schemes: nextSchemes, active_scheme: nextId })
        return `已保存方案 ${nextId}「${scheme.name}」：${schemeSummary(scheme)}`
      }

      if (action === 'switch') {
        const scheme = find()
        if (!scheme) throw new Error('没有找到对应方案，请先用 action=list 查看方案 id / 名称')
        const next: ProjectProfile = {
          ...applySchemeSnapshot(current, scheme.profile),
          schemes,
          active_scheme: scheme.id
        }
        snapshotBeforeWrite('project_scheme_switch')
        saveProjectProfile(params.profilePath, next)
        return `已切换到方案 ${scheme.id}「${scheme.name}」。\n当前档案摘要：\n${summarizeProfile(next)}`
      }

      if (action === 'delete') {
        const scheme = find()
        if (!scheme) throw new Error('没有找到对应方案，请先用 action=list 查看方案 id / 名称')
        const nextSchemes = schemes.filter((item) => item.id !== scheme.id)
        const next: ProjectProfile = {
          ...current,
          schemes: nextSchemes,
          ...(current.active_scheme === scheme.id ? { active_scheme: undefined } : {})
        }
        snapshotBeforeWrite('project_scheme_delete')
        saveProjectProfile(params.profilePath, next)
        return `已删除方案 ${scheme.id}「${scheme.name}」。`
      }

      if (schemes.length < 2) return '方案不足 2 个，先 create 至少两个方案再对比。'
      const rows = schemes.map((scheme) => {
        const profile = scheme.profile
        const costText =
          scheme.quote_total !== undefined
            ? `报价 ${scheme.quote_total}`
            : profile.budget?.total !== undefined
              ? `预算 ${profile.budget.total}`
              : profile.budget?.note || '-'
        return [
          `${scheme.id === current.active_scheme ? '●' : ''}${scheme.id} ${scheme.name}`,
          profile.total_area_m2 !== undefined ? `${profile.total_area_m2}㎡` : profile.area_text || '-',
          profile.rooms?.length ? String(profile.rooms.length) : '-',
          costText,
          profile.style?.direction || '-',
          profile.materials?.length ? profile.materials.map((m) => `${m.item}=${m.spec}`).join('、') : '-',
          scheme.render_images?.length ? `${scheme.render_images.length} 张` : '-',
          profile.constraints?.length ? profile.constraints.join('；') : '-'
        ].join(' | ')
      })
      return [
        '方案 | 面积 | 房间数 | 预算/报价 | 风格 | 主材 | 效果图 | 硬约束',
        '--- | --- | --- | --- | --- | --- | --- | ---',
        ...rows
      ].join('\n')
    }
  })
}
