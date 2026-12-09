import { closeSync, openSync, readSync } from 'node:fs'

/**
 * 只看文件头判断是否可能带透明通道，决定缩略图走异步系统缩略图（快）还是同步解码（保透明）。
 * 读不出头信息时保守返回 true，宁可慢也不把透明图压成黑底。
 */
export function alphaHintFromBuffer(buf: Buffer, ext: string): boolean {
  const e = ext.toLowerCase()
  if (e === '.png') return pngMayHaveAlpha(buf)
  if (e === '.webp') return webpMayHaveAlpha(buf)
  if (e === '.gif') return gifMayHaveAlpha(buf)
  return false
}

function pngMayHaveAlpha(buf: Buffer): boolean {
  if (buf.length < 26) return true
  const sig = buf.subarray(0, 8)
  if (sig[0] !== 0x89 || sig.toString('ascii', 1, 4) !== 'PNG') return true
  // IHDR: 8 字节签名 + 4 长度 + 'IHDR' + 宽高 + 位深(24) + 颜色类型(25)
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return true
  const colorType = buf[25]
  if (colorType === 4 || colorType === 6) return true
  // 调色板图可用 tRNS 声明透明色
  return buf.includes('tRNS')
}

function webpMayHaveAlpha(buf: Buffer): boolean {
  if (buf.length < 30) return true
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return true
  const fourcc = buf.toString('ascii', 12, 16)
  if (fourcc === 'VP8 ') return false // 有损 VP8 无 alpha
  if (fourcc === 'VP8X') {
    // VP8X flags 的 bit4（0x10）表示 alpha
    return (buf[20] & 0x10) !== 0
  }
  if (fourcc === 'VP8L') {
    // 无损头：0x2f + 14bit 宽 + 14bit 高 + 1bit alpha_is_used
    const b = buf[24]
    return b !== undefined && (b & 0x10) !== 0
  }
  return true
}

function gifMayHaveAlpha(buf: Buffer): boolean {
  if (buf.length < 6 || buf.toString('ascii', 0, 3) !== 'GIF') return true
  // Graphic Control Extension: 0x21 0xF9 0x04 flags；flags bit0 = transparent color flag
  for (let i = 0; i + 3 < buf.length; i++) {
    if (buf[i] === 0x21 && buf[i + 1] === 0xf9 && buf[i + 2] === 0x04) {
      return (buf[i + 3] & 0x01) !== 0
    }
  }
  return false
}

/** 读取文件头（最多 4KB）判断透明可能性 */
export function imageMayHaveAlpha(filePath: string, ext: string): boolean {
  let fd: number | null = null
  try {
    fd = openSync(filePath, 'r')
    const buf = Buffer.alloc(4096)
    const n = readSync(fd, buf, 0, buf.length, 0)
    return alphaHintFromBuffer(buf.subarray(0, n), ext)
  } catch {
    return true
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        // ignore
      }
    }
  }
}
