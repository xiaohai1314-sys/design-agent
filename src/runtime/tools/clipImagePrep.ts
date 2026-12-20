import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { execFile } from 'node:child_process'
import { buildChildEnv, redactSecrets } from '@shared/childEnv'
import { promisify } from 'node:util'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const execFileAsync = promisify(execFile)

/**
 * CLIP 图像预处理（自 clipEngine.ts 外移：本模块不依赖 onnxruntime，
 * 单测与仅做解码的调用方不必把原生推理库拉进进程）。
 */

export const IMG_SIZE = 224
const MEAN = [0.48145466, 0.4578275, 0.40821073]
const STD = [0.26862954, 0.26130258, 0.27577711]

export interface DecodedImage {
  width: number
  height: number
  data: Uint8Array
}

/** 解码图片文件为 RGBA 像素（仅 JPEG / PNG；WebP 由主进程先用 nativeImage 转码） */
export function decodeImage(buf: Buffer | Uint8Array): DecodedImage {
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    const raw = jpeg.decode(Buffer.from(buf), { useTArray: true, formatAsRGBA: true })
    return { width: raw.width, height: raw.height, data: raw.data }
  }
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const png = PNG.sync.read(Buffer.from(buf))
    return { width: png.width, height: png.height, data: png.data }
  }
  throw new Error('不支持的图片格式（仅 JPEG / PNG）')
}

/** 是否为 decodeImage 原生支持的格式（JPEG / PNG） */
export function isDecodableImage(buf: Buffer | Uint8Array): boolean {
  return (
    (buf[0] === 0xff && buf[1] === 0xd8) ||
    (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
  )
}

/**
 * 查询侧以图搜图：WebP / GIF / BMP 等没有内置解码器，用随包 Python 的 Pillow 转成 PNG。
 * JPEG / PNG 原样返回；转换失败抛错，由调用方按「以图搜图未生效」如实提示。
 */
export async function ensureDecodableImage(
  buf: Buffer | Uint8Array,
  pythonExe?: string
): Promise<Buffer> {
  const input = Buffer.from(buf)
  if (isDecodableImage(input)) return input
  const exe = pythonExe?.trim()
  if (!exe) throw new Error('该图片格式需要本地 Python 解码，但未配置 Python 运行时')
  const dir = mkdtempSync(join(tmpdir(), 'clip-img-'))
  const src = join(dir, 'input.bin')
  const dst = join(dir, 'output.png')
  try {
    writeFileSync(src, input)
    const pyCode = `
import sys
from PIL import Image
im = Image.open(sys.argv[1])
if im.mode not in ("RGB", "RGBA"):
    im = im.convert("RGBA")
im.save(sys.argv[2], "PNG")
`
    await execFileAsync(exe, ['-c', pyCode, src, dst], {
      timeout: 30000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      env: buildChildEnv(process.env, { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' })
    })
    return readFileSync(dst)
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // 临时目录清理失败不影响结果
    }
  }
}

/**
 * 等比中心裁剪 + 双线性缩放 + 归一化 → CHW Float32Array(3*224*224)。
 * 旧实现把任意画幅直接拉伸到 224×224（非等比），CLIP 对拉伸图很敏感；
 * 标准预处理是「先中心裁成正方形，再缩放」，与训练口径一致。
 */
export function imageToTensor(img: DecodedImage): Float32Array {
  const { width: w, height: h, data } = img
  const out = new Float32Array(3 * IMG_SIZE * IMG_SIZE)
  const side = Math.max(1, Math.min(w, h))
  const offsetX = (w - side) / 2
  const offsetY = (h - side) / 2
  const ratio = side / IMG_SIZE
  for (let y = 0; y < IMG_SIZE; y++) {
    const srcY = offsetY + (y + 0.5) * ratio - 0.5
    const y0 = Math.max(0, Math.min(h - 1, Math.floor(srcY)))
    const y1 = Math.min(h - 1, y0 + 1)
    const fy = Math.min(1, Math.max(0, srcY - y0))
    for (let x = 0; x < IMG_SIZE; x++) {
      const srcX = offsetX + (x + 0.5) * ratio - 0.5
      const x0 = Math.max(0, Math.min(w - 1, Math.floor(srcX)))
      const x1 = Math.min(w - 1, x0 + 1)
      const fx = Math.min(1, Math.max(0, srcX - x0))
      const base = y * IMG_SIZE + x
      for (let c = 0; c < 3; c++) {
        const p00 = data[(y0 * w + x0) * 4 + c]
        const p01 = data[(y0 * w + x1) * 4 + c]
        const p10 = data[(y1 * w + x0) * 4 + c]
        const p11 = data[(y1 * w + x1) * 4 + c]
        const v =
          p00 * (1 - fx) * (1 - fy) + p01 * fx * (1 - fy) + p10 * (1 - fx) * fy + p11 * fx * fy
        out[c * IMG_SIZE * IMG_SIZE + base] = (v / 255 - MEAN[c]) / STD[c]
      }
    }
  }
  return out
}
