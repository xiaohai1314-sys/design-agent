import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

/**
 * 语料包内相对路径解析（表格原图、原始 PDF）：优先按语料文件所在目录解析
 * （语料包整包放进规范库子文件夹时 tables/ 跟着包走），找不到再按规范库根目录
 * 解析（兼容文件平铺在根目录的布局）。文件不存在返回 undefined——
 * 避免界面上出现点不开的入口。主进程与运行时共用。
 */
export function resolveCorpusRelative(raw: string, folder: string, fileDir?: string): string | undefined {
  const p = raw.trim()
  if (!p) return undefined
  if (isAbsolute(p)) return existsSync(p) ? p : undefined
  if (fileDir) {
    const near = join(fileDir, p)
    if (existsSync(near)) return near
  }
  const atRoot = join(folder, p)
  return existsSync(atRoot) ? atRoot : undefined
}

/**
 * 语料里的表格原图路径：只接受常见图片扩展名，按语料包相对路径解析，
 * 文件不存在就丢掉——避免阅读器渲染出点不开的图片。主进程与运行时共用。
 */
export function resolveTableImages(raw: unknown, folder: string, fileDir?: string): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim()) continue
    const p = item.trim()
    if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(p)) continue
    const resolved = resolveCorpusRelative(p, folder, fileDir)
    if (resolved) out.push(resolved)
  }
  return out
}
