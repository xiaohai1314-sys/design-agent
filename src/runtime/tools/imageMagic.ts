/** 按文件头识别图片格式，避免把 HTML 错误页 / 空响应当成 .png 落盘。 */
export function extFromImageMagic(buf: Buffer): 'png' | 'jpg' | 'webp' | 'gif' | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'png'
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg'
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp'
  }
  if (buf.length >= 6 && buf.toString('ascii', 0, 3) === 'GIF') return 'gif'
  return null
}

/** 输出路径按实际格式定扩展名；无法识别则抛错，不把错误页写成图片。 */
export function imagePathWithMagicExt(outPath: string, buf: Buffer): string {
  const ext = extFromImageMagic(buf)
  if (!ext) {
    throw new Error('生图渠道返回的不是有效图片（可能是错误页或空响应），已拒绝落盘')
  }
  return ext === 'png' ? outPath : outPath.replace(/\.png$/i, `.${ext}`)
}
