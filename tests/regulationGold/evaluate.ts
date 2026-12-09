export interface RegulationGoldSample {
  id: string
  category: 'mandatory' | 'non-mandatory' | 'cross-page' | 'scanned'
  text: string
  expected: boolean
}

export interface GoldMetrics {
  total: number
  tp: number
  fn: number
  fp: number
  tn: number
  /** 强条召回：tp / (tp + fn)；没有正样本时为 1 */
  recall: number
  /** 误标率：fp / (fp + tn)；没有负样本时为 0 */
  falsePositiveRate: number
  accuracy: number
}

const EMPTY: GoldMetrics = {
  total: 0,
  tp: 0,
  fn: 0,
  fp: 0,
  tn: 0,
  recall: 1,
  falsePositiveRate: 0,
  accuracy: 1
}

export function computeGoldMetrics(
  results: Array<{ expected: boolean; actual: boolean }>
): GoldMetrics {
  if (results.length === 0) return { ...EMPTY }
  let tp = 0
  let fn = 0
  let fp = 0
  let tn = 0
  for (const r of results) {
    if (r.expected && r.actual) tp++
    else if (r.expected && !r.actual) fn++
    else if (!r.expected && r.actual) fp++
    else tn++
  }
  const positives = tp + fn
  const negatives = fp + tn
  return {
    total: results.length,
    tp,
    fn,
    fp,
    tn,
    recall: positives === 0 ? 1 : tp / positives,
    falsePositiveRate: negatives === 0 ? 0 : fp / negatives,
    accuracy: (tp + tn) / results.length
  }
}

/** 按分类与总体统计强条判定指标；classify 传入生产用的判定函数 */
export function evaluateRegulationGold(
  samples: RegulationGoldSample[],
  classify: (text: string) => boolean
): { overall: GoldMetrics; byCategory: Record<string, GoldMetrics> } {
  const categories = new Map<string, Array<{ expected: boolean; actual: boolean }>>()
  const all: Array<{ expected: boolean; actual: boolean }> = []
  for (const s of samples) {
    const result = { expected: s.expected, actual: classify(s.text) }
    all.push(result)
    const list = categories.get(s.category) ?? []
    list.push(result)
    categories.set(s.category, list)
  }
  const byCategory: Record<string, GoldMetrics> = {}
  for (const [name, list] of categories) byCategory[name] = computeGoldMetrics(list)
  return { overall: computeGoldMetrics(all), byCategory }
}
