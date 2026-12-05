import { createHash } from 'node:crypto'

/**
 * 缩略图磁盘缓存的纯逻辑（无 electron 依赖，可单测）：
 * 缓存键由「源文件绝对路径 + 修改时间（原值）+ 字节数 (+ 可选内容摘要)」决定——
 * 源图一改，键就变，旧缓存自然失效。传入摘要可覆盖「同大小同毫秒覆盖写」的边界。
 * 缓存文件与同名 .json 边车（宽高/mime）成对。
 */

export interface ThumbCacheIdentity {
  mtimeMs: number
  sizeBytes: number
  /** 可选内容摘要（十六进制），调用方已读文件时传入以避免 mtime/size 碰撞 */
  digest?: string
}

export interface ThumbCacheEntryMeta {
  width: number
  height: number
  mime: string
}

/** 由源文件身份生成稳定的缓存键（sha1 十六进制）。摘要优先，否则用原值 mtime（不再取整）。 */
export function thumbCacheKeyFor(
  sourcePath: string,
  identity: ThumbCacheIdentity | number,
  maybeSizeBytes?: number
): string {
  const identityObj: ThumbCacheIdentity =
    typeof identity === 'number'
      ? { mtimeMs: identity, sizeBytes: maybeSizeBytes ?? 0 }
      : identity
  return createHash('sha1')
    .update(`${sourcePath}|${identityObj.mtimeMs}|${identityObj.sizeBytes}|${identityObj.digest ?? ''}`)
    .digest('hex')
}

/** 缓存图片文件扩展名：png 保透明，其余一律 jpg（与 readThumb 的编码口径一致） */
export function thumbCacheExtFor(mime: string): string {
  return mime === 'image/png' ? '.png' : '.jpg'
}

export function thumbCacheMimeForExt(ext: string): string {
  return ext === '.png' ? 'image/png' : 'image/jpeg'
}

/** 边车 JSON 解析（容错：坏数据返回 null，调用方回退重新生成） */
export function parseThumbCacheMeta(raw: string | null | undefined): ThumbCacheEntryMeta | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<ThumbCacheEntryMeta>
    if (
      parsed &&
      typeof parsed.width === 'number' &&
      parsed.width > 0 &&
      typeof parsed.height === 'number' &&
      parsed.height > 0 &&
      typeof parsed.mime === 'string'
    ) {
      return { width: parsed.width, height: parsed.height, mime: parsed.mime }
    }
    return null
  } catch {
    return null
  }
}

/**
 * 缓存容量治理（纯函数）：给定目录内缓存图片文件清单（名 + mtime），
 * 超过上限时返回应删除的文件名（最旧的先删，删到回落到目标数）。
 */
export function planThumbCacheEviction(
  files: Array<{ name: string; mtimeMs: number }>,
  maxFiles = 600,
  keepFiles = 500
): string[] {
  if (files.length <= maxFiles) return []
  const sorted = [...files].sort((a, b) => a.mtimeMs - b.mtimeMs)
  const removeCount = files.length - keepFiles
  const doomed = new Set<string>()
  for (const f of sorted.slice(0, removeCount)) {
    doomed.add(f.name)
    // 边车文件同删
    doomed.add(f.name.replace(/\.(jpg|png)$/i, '.json'))
  }
  return [...doomed]
}
