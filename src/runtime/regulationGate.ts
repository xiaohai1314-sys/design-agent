/** 严格证据模式：正文引用规范但本轮未登记证据时，是否需要补一轮 */
export interface RegulationEvidenceState {
  searched: boolean
  submitted: boolean
}

export function shouldNudgeRegulationEvidence(params: {
  strict?: boolean
  nudged: boolean
  evidence?: RegulationEvidenceState
  text: string
}): boolean {
  if (!params.strict || params.nudged) return false
  if (!params.evidence) return false
  if (params.evidence.submitted) return false
  const hasSource = /<source>[\s\S]*?<\/source>/i.test(params.text)
  // 引用条文必须登记证据；检索过却没登记、回答又漏写 <source> 时也要补一轮，
  // 否则「查了但没登记」会静默通过严格模式。
  return hasSource || params.evidence?.searched === true
}
