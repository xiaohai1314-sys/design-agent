/** 中文友好的轻量检索打分：中文按 2/3-gram 补切，英文按词切。规范库与文档库共用。 */

export function tokenizeQuery(query: string): string[] {
  const cleaned = query
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\-./]/gu, ' ')
    .trim()
  const words = cleaned.split(/\s+/).filter(Boolean)
  const grams = new Set<string>(words)
  // 对中文短语补切 2-gram 与 3-gram 提高模糊召回率
  for (const w of words) {
    if (/[一-鿿]/.test(w) && w.length >= 2) {
      for (let i = 0; i <= w.length - 2; i++) grams.add(w.slice(i, i + 2))
      if (w.length >= 3) {
        for (let i = 0; i <= w.length - 3; i++) grams.add(w.slice(i, i + 3))
      }
    }
  }
  return [...grams]
}

export function scoreText(haystack: string, tokens: string[], rawQuery: string): number {
  const lower = haystack.toLowerCase()
  let score = 0
  if (rawQuery && lower.includes(rawQuery.toLowerCase())) score += 20
  for (const t of tokens) {
    if (lower.includes(t)) {
      score += t.length >= 3 ? 3 : 1
    }
  }
  return score
}
