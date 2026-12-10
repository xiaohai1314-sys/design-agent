import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

/**
 * 语料里的表格原图路径：只接受常见图片扩展名，相对路径按语料目录解析，
 * 文件不存在就丢掉——避免阅读器渲染出点不开的图片。主进程与运行时共用。
 */
export function resolveTableImages(raw: unknown, folder: string): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim()) continue
    const p = item.trim()
    if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(p)) continue
    const resolved = isAbsolute(p) ? p : join(folder, p)
    if (existsSync(resolved)) out.push(resolved)
  }
  return out
}
