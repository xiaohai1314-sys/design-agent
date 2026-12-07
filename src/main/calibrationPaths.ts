import { basename, dirname } from 'node:path'

/**
 * 从产物路径反推 workRoot：产物在 `<workRoot>/.design-agent/plans/<stem>.plan.json`
 * （calibrationService.build 的 plansDir 口径）。传给 calibrationService 的 workRoot
 * 会被再拼一层 `.design-agent/...`——只剥两层 dirname 会得到 `<workRoot>/.design-agent`，
 * 写出嵌套的 `.design-agent/.design-agent/` 目录。
 * 实现按目录名向上找 `.design-agent` 层，不盲目固定剥层数（防越界逃出工作区）。
 */
export function workRootFromProduct(target: string): string {
  let dir = dirname(target)
  for (let i = 0; i < 5; i++) {
    if (basename(dir) === '.design-agent') return dirname(dir)
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return dirname(dirname(target))
}
