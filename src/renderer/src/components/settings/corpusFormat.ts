/** 语料日期格式化：设置页与清单卡片共用，避免两处口径漂移 */
export function formatCorpusDate(iso?: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('zh-CN')
}
