import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import { TOOL_NAMES } from './toolNames'
import {
  RULE_SCOPE_LABELS,
  addRule,
  globalRulesPath,
  disableRule,
  effectiveRules,
  enableRule,
  loadRules,
  previewRule,
  profileClientId,
  revokeRule,
  rulesPathForProfile,
  type ProjectRule
} from '../projectRules'

function formatRule(rule: ProjectRule, extra?: string): string {
  const state = rule.active ? '启用' : '停用'
  const client = rule.scope === 'client' && rule.client_id ? `（客户 ${rule.client_id}）` : ''
  return `- ${rule.id} [${RULE_SCOPE_LABELS[rule.scope]}]${client} ${rule.text}（${state}${extra ? `；${extra}` : ''}）`
}

/**
 * project_rules：带作用域（项目 / 客户 / 个人）的长期规则库。
 * 支持 list / preview / add / disable / enable / revoke；客户规则必须带 client_id 且只在匹配项目生效。
 */
export function createProjectRulesTool(params: { profilePath: string }): DynamicStructuredTool {
  return new DynamicStructuredTool({
    name: TOOL_NAMES.PROJECT_RULES,
    description:
      '管理项目长期记忆规则库（带作用域）：项目规则只在本项目生效；客户规则必须带 client_id，只在客户 id 匹配的项目生效，不会跨项目误用；个人规则在当前项目生效。' +
      'action=preview 预览新增规则是否生效/是否重复/是否有风险，不写入；action=add 写入；action=list 列出全部与当前生效规则；action=disable 停用；action=enable 重新启用；action=revoke 撤销删除。' +
      '适合沉淀已确认的图层映射、材料、建模与排版规则；写入前先用 preview 给用户确认。',
    schema: z.object({
      action: z.enum(['list', 'preview', 'add', 'disable', 'enable', 'revoke']).describe('要执行的操作'),
      id: z.string().optional().describe('disable / enable / revoke 的规则编号，如 R1'),
      text: z.string().optional().describe('preview / add 的规则内容'),
      scope: z.enum(['project', 'client', 'personal']).optional().describe('规则作用域，默认 project'),
      client_id: z.string().optional().describe('客户作用域规则的客户标识；不传时尝试使用项目档案 client_id'),
      tags: z.array(z.string()).optional().describe('可选标签，如 图层/材料/建模/排版')
    }),
    func: async ({ action, id, text, scope, client_id, tags }) => {
      if (action === 'list') {
        const store = loadRules(params.profilePath)
        if (store.rules.length === 0) {
          return `还没有项目规则（${rulesPathForProfile(params.profilePath).replace(/\\/g, '/')}）。可用 action=preview 预览后 add 添加。`
        }
        const clientId = profileClientId(params.profilePath)
        const { rules, excludedClientRules } = effectiveRules(store.rules, clientId)
        const globalPath = globalRulesPath()
        const lines = [
          `项目规则库（${store.rules.length} 条；当前项目 client_id=${clientId ?? '未设置'}${globalPath ? `；客户/个人规则库：${globalPath.replace(/\\/g, '/')}` : ''}）：`
        ]
        lines.push(`当前生效 ${rules.length} 条：`)
        if (rules.length === 0) lines.push('- （无）')
        else for (const rule of rules) lines.push(formatRule(rule))
        const inactive = store.rules.filter((rule) => !rule.active)
        if (inactive.length) {
          lines.push('已停用：')
          for (const rule of inactive) lines.push(formatRule(rule, `停用于 ${rule.disabled_at ?? '未知时间'}`))
        }
        if (excludedClientRules.length) {
          lines.push('未生效的客户规则（client_id 与当前项目不匹配或项目未设置 client_id）：')
          for (const rule of excludedClientRules) lines.push(formatRule(rule, '不跨项目生效'))
        }
        return lines.join('\n')
      }

      if (action === 'preview') {
        if (!text?.trim()) throw new Error('preview 需要规则内容 text')
        const preview = previewRule(params.profilePath, { text, scope, client_id, tags })
        const lines = [
          `规则预览（尚未写入）：[${RULE_SCOPE_LABELS[preview.scope]}] ${preview.input.text}`,
          `- 是否会在当前项目生效：${preview.wouldApply ? '是' : '否'}`,
          ...preview.warnings.map((warning) => `- 提示：${warning}`),
          '- 确认无误后调用 action=add 写入；也可先 action=list 查看现有规则。'
        ]
        return lines.join('\n')
      }

      if (action === 'add') {
        if (!text?.trim()) throw new Error('add 需要规则内容 text')
        const result = addRule(params.profilePath, { text, scope, client_id, tags, source: TOOL_NAMES.PROJECT_RULES })
        if (result.duplicate) {
          return `规则已存在，未重复写入：${formatRule(result.rule)}`
        }
        const lines = [
          `已写入规则：${formatRule(result.rule)}`,
          ...result.preview.warnings.map((warning) => `- 提示：${warning}`),
          `- 规则文件：${rulesPathForProfile(params.profilePath).replace(/\\/g, '/')}`,
          '- 需要撤回时调用 action=disable（停用）或 action=revoke（撤销删除）。'
        ]
        return lines.join('\n')
      }

      if (!id?.trim()) throw new Error(`${action} 需要规则编号 id`)
      if (action === 'disable') {
        const rule = disableRule(params.profilePath, id.trim())
        return `已停用规则：${formatRule(rule)}`
      }
      if (action === 'enable') {
        const rule = enableRule(params.profilePath, id.trim())
        return `已重新启用规则：${formatRule(rule)}`
      }
      const removed = revokeRule(params.profilePath, id.trim())
      return `已撤销并删除规则：${formatRule(removed)}`
    }
  })
}
