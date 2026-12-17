import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { ProjectProfile } from '@shared/projectProfile'

/**
 * P1-01 项目长期记忆规则库：带作用域（项目 / 客户 / 个人）的结构化规则。
 * 规则文件与 project.json 同目录（.design-agent/rules.json），支持预览、停用、启用与撤销。
 * 客户作用域规则必须带 client_id，且只有项目档案 client_id 匹配时才生效，避免客户偏好跨项目误用。
 */
export const PROJECT_RULES_SCHEMA = 'design-agent/project-rules@1'

export type ProjectRuleScope = 'project' | 'client' | 'personal'

export interface ProjectRule {
  id: string
  scope: ProjectRuleScope
  text: string
  active: boolean
  created_at: string
  disabled_at?: string
  client_id?: string
  tags?: string[]
  source?: string
}

interface RulesFile {
  schema: typeof PROJECT_RULES_SCHEMA
  rules: ProjectRule[]
  updated_at?: string
}

export interface RuleStore {
  schema: typeof PROJECT_RULES_SCHEMA
  rules: ProjectRule[]
  updated_at?: string
}

export const RULE_SCOPE_LABELS: Record<ProjectRuleScope, string> = {
  project: '项目',
  client: '客户',
  personal: '个人'
}

export function rulesPathForProfile(profilePath: string): string {
  return join(dirname(profilePath), 'rules.json')
}

export function normalizeRuleText(text: string): string {
  return text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[，。；;,.!！?？、：:]+$/g, '')
    .toLowerCase()
}

/** 客户/个人规则跨项目复用：配置了全局规则文件时写入全局库，未配置时退回项目目录内。 */
export function globalRulesPath(): string | null {
  const explicit = process.env.DESIGN_AGENT_GLOBAL_RULES || ''
  if (explicit.trim()) return resolve(explicit.trim())
  const prefs = process.env.DESIGN_AGENT_GLOBAL_PREFS || ''
  if (prefs.trim()) return join(dirname(resolve(prefs.trim())), 'rules.json')
  return null
}

function readRuleFile(path: string): ProjectRule[] {
  if (!existsSync(path)) return []
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<RulesFile>
    return Array.isArray(raw.rules)
      ? raw.rules
          .filter((item): item is ProjectRule => Boolean(item && typeof item === 'object' && typeof item.text === 'string'))
          .map((item) => ({
            ...item,
            id: typeof item.id === 'string' && item.id ? item.id : '',
            scope: (item.scope === 'client' || item.scope === 'personal' ? item.scope : 'project') as ProjectRuleScope,
            text: item.text.trim(),
            active: item.active !== false,
            created_at: item.created_at || new Date().toISOString()
          }))
          .filter((item) => item.text)
      : []
  } catch {
    return []
  }
}

function writeRuleFile(path: string, rules: ProjectRule[]): void {
  mkdirSync(dirname(path), { recursive: true })
  const payload: RulesFile = {
    schema: PROJECT_RULES_SCHEMA,
    rules,
    updated_at: new Date().toISOString()
  }
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
  try {
    renameSync(tmp, path)
  } catch {
    writeFileSync(path, JSON.stringify(payload, null, 2), 'utf8')
  }
}

export function loadRules(profilePath: string): RuleStore {
  const projectPath = rulesPathForProfile(profilePath)
  const projectRules = readRuleFile(projectPath)
  const globalPath = globalRulesPath()
  if (!globalPath || resolve(globalPath) === resolve(projectPath)) {
    return { schema: PROJECT_RULES_SCHEMA, rules: projectRules }
  }
  const globalRules = readRuleFile(globalPath).filter((rule) => rule.scope !== 'project')
  const seen = new Set(projectRules.map((rule) => rule.id))
  return {
    schema: PROJECT_RULES_SCHEMA,
    rules: [...projectRules, ...globalRules.filter((rule) => !seen.has(rule.id))]
  }
}

export function saveRules(profilePath: string, rules: ProjectRule[]): void {
  const projectPath = rulesPathForProfile(profilePath)
  const globalPath = globalRulesPath()
  if (!globalPath || resolve(globalPath) === resolve(projectPath)) {
    writeRuleFile(projectPath, rules)
    return
  }
  writeRuleFile(projectPath, rules.filter((rule) => rule.scope === 'project'))
  writeRuleFile(globalPath, rules.filter((rule) => rule.scope !== 'project'))
}

export function nextRuleId(rules: ProjectRule[]): string {
  let max = 0
  for (const rule of rules) {
    const match = /^R(\d+)$/i.exec(rule.id)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `R${max + 1}`
}

function loadProfile(profilePath: string): ProjectProfile | null {
  if (!existsSync(profilePath)) return null
  try {
    return JSON.parse(readFileSync(profilePath, 'utf8')) as ProjectProfile
  } catch {
    return null
  }
}

export function profileClientId(profilePath: string): string | undefined {
  const profile = loadProfile(profilePath)
  const id = profile?.client_id
  return typeof id === 'string' && id.trim() ? id.trim() : undefined
}

/** 当前项目生效规则：项目规则 + 匹配 client_id 的客户规则 + 个人规则；停用/已撤销不生效 */
export function effectiveRules(
  rules: ProjectRule[],
  clientId?: string
): { rules: ProjectRule[]; excludedClientRules: ProjectRule[] } {
  const active = rules.filter((rule) => rule.active)
  const effective: ProjectRule[] = []
  const excluded: ProjectRule[] = []
  for (const rule of active) {
    if (rule.scope === 'client') {
      if (clientId && rule.client_id && rule.client_id === clientId) effective.push(rule)
      else excluded.push(rule)
    } else {
      effective.push(rule)
    }
  }
  // 优先级：项目 > 客户 > 个人（注入上下文时保持稳定顺序）
  const order: Record<ProjectRuleScope, number> = { project: 0, client: 1, personal: 2 }
  effective.sort((a, b) => order[a.scope] - order[b.scope] || a.id.localeCompare(b.id))
  return { rules: effective, excludedClientRules: excluded }
}

export function formatRulesForPrompt(rules: ProjectRule[]): string {
  if (rules.length === 0) return ''
  return rules
    .map((rule) => `- [${RULE_SCOPE_LABELS[rule.scope]}] ${rule.text}（${rule.id}）`)
    .join('\n')
}

export function loadEffectiveRulesText(profilePath: string): string {
  const store = loadRules(profilePath)
  const { rules } = effectiveRules(store.rules, profileClientId(profilePath))
  return formatRulesForPrompt(rules)
}

export interface RuleInput {
  text: string
  scope?: ProjectRuleScope
  client_id?: string
  tags?: string[]
  source?: string
}

export interface RulePreview {
  input: RuleInput
  wouldApply: boolean
  duplicateOf?: ProjectRule
  warnings: string[]
  normalized: string
  scope: ProjectRuleScope
  client_id?: string
}

export function previewRule(profilePath: string, input: RuleInput): RulePreview {
  const store = loadRules(profilePath)
  const scope: ProjectRuleScope = input.scope ?? 'project'
  const projectClient = profileClientId(profilePath)
  const clientId = scope === 'client' ? input.client_id?.trim() || projectClient : undefined
  const normalized = normalizeRuleText(input.text)
  const duplicateOf = store.rules.find(
    (rule) =>
      rule.active &&
      normalizeRuleText(rule.text) === normalized &&
      rule.scope === scope &&
      (rule.client_id || '') === (clientId || '')
  )
  const warnings: string[] = []
  if (!input.text.trim()) warnings.push('规则内容不能为空')
  if (duplicateOf) warnings.push(`与现有规则 ${duplicateOf.id} 重复，不会重复添加`)
  if (scope === 'client') {
    if (!clientId) warnings.push('客户规则必须指定 client_id（或先在项目档案中填写 client_id），否则不会生效')
    else if (projectClient && clientId !== projectClient) {
      warnings.push(`client_id=${clientId} 与当前项目客户 ${projectClient} 不一致，该规则不会在当前项目生效`)
    } else if (!projectClient) {
      warnings.push('当前项目档案未填写 client_id，客户规则暂不会生效；请先在项目档案填写 client_id')
    }
  }
  if (scope === 'client' && clientId && projectClient === clientId) warnings.push('将在当前项目生效，其他客户项目不会加载')
  if (scope === 'project') warnings.push('仅当前项目生效')
  if (scope === 'personal') warnings.push('个人规则在当前项目生效')
  return {
    input: { ...input, text: input.text.trim() },
    wouldApply: Boolean(input.text.trim()) && !duplicateOf && (scope !== 'client' || Boolean(clientId && (!projectClient || clientId === projectClient))),
    duplicateOf,
    warnings,
    normalized,
    scope,
    client_id: clientId
  }
}

export function addRule(profilePath: string, input: RuleInput): { rule: ProjectRule; duplicate: boolean; preview: RulePreview } {
  const preview = previewRule(profilePath, input)
  if (!input.text.trim()) throw new Error('规则内容不能为空')
  if (preview.scope === 'client' && !preview.client_id) {
    throw new Error('客户规则必须指定 client_id（或先在项目档案中填写 client_id），避免客户偏好跨项目误用')
  }
  const store = loadRules(profilePath)
  if (preview.duplicateOf) {
    return { rule: preview.duplicateOf, duplicate: true, preview }
  }
  const rule: ProjectRule = {
    id: nextRuleId(store.rules),
    scope: preview.scope,
    text: input.text.trim(),
    active: true,
    created_at: new Date().toISOString(),
    ...(preview.client_id ? { client_id: preview.client_id } : {}),
    ...(input.tags?.length ? { tags: input.tags.map((tag) => tag.trim()).filter(Boolean) } : {}),
    ...(input.source ? { source: input.source } : {})
  }
  saveRules(profilePath, [...store.rules, rule])
  return { rule, duplicate: false, preview }
}

export function disableRule(profilePath: string, id: string): ProjectRule {
  const store = loadRules(profilePath)
  const rule = store.rules.find((item) => item.id === id)
  if (!rule) throw new Error(`找不到规则 ${id}`)
  if (!rule.active) return rule
  rule.active = false
  rule.disabled_at = new Date().toISOString()
  saveRules(profilePath, store.rules)
  return rule
}

export function enableRule(profilePath: string, id: string): ProjectRule {
  const store = loadRules(profilePath)
  const rule = store.rules.find((item) => item.id === id)
  if (!rule) throw new Error(`找不到规则 ${id}`)
  if (rule.active) return rule
  rule.active = true
  delete rule.disabled_at
  saveRules(profilePath, store.rules)
  return rule
}

export function revokeRule(profilePath: string, id: string): ProjectRule {
  const store = loadRules(profilePath)
  const index = store.rules.findIndex((item) => item.id === id)
  if (index < 0) throw new Error(`找不到规则 ${id}`)
  const [removed] = store.rules.splice(index, 1)
  saveRules(profilePath, store.rules)
  return removed
}
