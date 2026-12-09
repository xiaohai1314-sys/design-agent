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
  if (!params.evidence?.searched || params.evidence.submitted) return false
  return /<source>[\s\S]*?<\/source>/i.test(params.text)
}
