import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { execFileMock } = vi.hoisted(() => ({ execFileMock: vi.fn() }))
vi.mock('node:child_process', () => ({ execFile: execFileMock }))

import { CadPreviewService } from '../src/main/cadService'

const PAD = Array.from({ length: 8 }, (_, i) => `999\npad-${i}-padding-padding\n`).join('')
const DXF = `${PAD}0
SECTION
2
ENTITIES
0
LINE
8
0
10
0
20
0
11
1000
21
1000
0
ENDSEC
0
EOF
`

describe('CadPreviewService DWG 转换回退', () => {
  const dirs: string[] = []

  const setup = (): { cacheDir: string; skillsRoot: string; dwg: string } => {
    const root = mkdtempSync(join(tmpdir(), 'cad-fallback-'))
    dirs.push(root)
    const cacheDir = join(root, 'cache')
    const skillsRoot = join(root, 'skills')
    const vendor = join(skillsRoot, 'cad', 'vendor', 'win64')
    // 只创建占位 exe，让服务优先走 dwg2dxf 分支（内容由 mock 决定）
    mkdirSync(vendor, { recursive: true })
    writeFileSync(join(vendor, 'dwg2dxf.exe'), '')
    const dwg = join(root, 'drawing.dwg')
    writeFileSync(dwg, 'fake-dwg')
    return { cacheDir, skillsRoot, dwg }
  }

  afterEach(() => {
    execFileMock.mockReset()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('dwg2dxf 失败后改用 Python 的 DLL/WASM 回退并产出可解析 DXF', async () => {
    const { cacheDir, skillsRoot, dwg } = setup()
    execFileMock.mockImplementation((file: string, args: string[], _opts: unknown, cb: (...a: unknown[]) => void) => {
      if (String(file).endsWith('dwg2dxf.exe')) {
        cb(new Error('dwg2dxf crashed'), '', '')
        return
      }
      writeFileSync(String(args[args.length - 1]), DXF)
      cb(null, '', '')
    })
    const service = new CadPreviewService(cacheDir, skillsRoot, 'python')
    const res = await service.prepare(dwg)
    expect(res.ok).toBe(true)
    expect(execFileMock).toHaveBeenCalledTimes(2)
    expect(String(execFileMock.mock.calls[1]?.[0])).toBe('python')
  })

  it('两个转换器都失败时返回包含两段诊断的错误', async () => {
    const { cacheDir, skillsRoot, dwg } = setup()
    execFileMock.mockImplementation((_file: string, _args: string[], _opts: unknown, cb: (...a: unknown[]) => void) => {
      cb(new Error('converter failed'), '', '')
    })
    const service = new CadPreviewService(cacheDir, skillsRoot, 'python')
    const res = await service.prepare(dwg)
    expect(res.ok).toBe(false)
    expect(res.error).toContain('dwg2dxf')
    expect(res.error).toContain('LibreDWG 回退')
  })
})
