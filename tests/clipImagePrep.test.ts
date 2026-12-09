import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureDecodableImage, isDecodableImage } from '../src/runtime/tools/clipImagePrep'

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)
const JPEG_1PX = Buffer.from([0xff, 0xd8, 0xff, 0xd9])

describe('ensureDecodableImage（查询侧参考图解码）', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('JPEG / PNG 原样返回，不需要 Python', async () => {
    expect(isDecodableImage(PNG_1PX)).toBe(true)
    expect(isDecodableImage(JPEG_1PX)).toBe(true)
    expect(await ensureDecodableImage(PNG_1PX)).toEqual(PNG_1PX)
  })

  it('非 JPEG/PNG 且未配置 Python 时明确报错', async () => {
    await expect(ensureDecodableImage(Buffer.from('RIFF0000WEBP'))).rejects.toThrow(/Python/)
  })

  const bundledPython = join(process.cwd(), 'resources', 'runtime', 'python', 'python.exe')
  it.skipIf(!existsSync(bundledPython))('WebP 用随包 Pillow 转成 PNG', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clip-prep-'))
    dirs.push(dir)
    const webp = join(dir, 'ref.webp')
    execFileSync(
      bundledPython,
      [
        '-c',
        'import sys\nfrom PIL import Image\nImage.new("RGB",(4,4),(200,30,30)).save(sys.argv[1],"WEBP")',
        webp
      ],
      { windowsHide: true }
    )
    const out = await ensureDecodableImage(readFileSync(webp), bundledPython)
    expect(out[0]).toBe(0x89)
    expect(out.subarray(1, 4).toString('latin1')).toBe('PNG')
  })
})
