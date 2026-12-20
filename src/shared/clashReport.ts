/** 碰撞检查报告与三维白模路径工具（渲染端与测试共用）。 */

export function isClashReportPath(path: string): boolean {
  return /clash-check\.json$/i.test(path.replace(/\\/g, '/'))
}

/** 报告未记录 glb 路径时，回退到报告同目录的 clash-model.glb。 */
export function resolveClashGlbPath(
  reportPath: string,
  report?: { glb?: unknown } | null
): string {
  if (report && typeof report.glb === 'string' && report.glb.trim()) return report.glb.trim()
  const sep = reportPath.includes('\\') ? '\\' : '/'
  const parts = reportPath.split(/[\\/]/)
  parts.pop()
  return [...parts, 'clash-model.glb'].join(sep)
}
