import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPlanTools } from '../src/runtime/tools/planTools'
import { TOOL_NAMES } from '../src/runtime/tools/toolNames'

const bundledPython = resolve('resources/runtime/python/python.exe')
const pythonExe = existsSync(bundledPython) ? bundledPython : process.platform === 'win32' ? 'python' : 'python3'
const preset = resolve('resources/presets/cad-plan-modeling-v1/seed/plan.dxf')

describe('plan_catalog 运行时工具', () => {
  let root = ''
  let outside = ''

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'plan-catalog-root-'))
    outside = mkdtempSync(join(tmpdir(), 'plan-catalog-out-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })

  const tools = (allowedReadPaths: string[] = []) =>
    createPlanTools({ rootDir: root, pythonExe, skillsRoot: resolve('resources/skills'), allowedReadPaths })
  const catalogTool = (allowedReadPaths: string[] = []) =>
    tools(allowedReadPaths).find((tool) => tool.name === TOOL_NAMES.PLAN_CATALOG)!

  it('扫描项目目录并按内容去重，容错损坏图纸', async () => {
    const folder = join(root, '项目图纸')
    mkdirSync(folder)
    copyFileSync(preset, join(folder, 'A.dxf'))
    copyFileSync(preset, join(folder, 'B.dxf'))
    writeFileSync(join(folder, 'bad.dxf'), 'not a dxf')

    const text = String(await catalogTool().invoke({ paths: ['项目图纸'] }))
    const catalogPath = join(root, '.design-agent', 'plans', 'drawing-catalog.json')
    const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
    expect(catalog.schema).toBe('design-agent/drawing-catalog@1')
    expect(catalog.summary.files_found).toBe(3)
    expect(catalog.summary.files_unique).toBe(2)
    expect(catalog.summary.duplicates).toHaveLength(1)
    expect(catalog.summary.errors).toHaveLength(1)
    expect(catalog.files.find((file: any) => file.name === 'A.dxf').units).toBe('毫米')
    expect(text).toContain('图纸目录')
    expect(text).toContain('重复文件')
    expect(text).toContain('读取失败')
    expect(text).toContain('输出文件：')
  }, 60000)

  it('目录为空时明确提示未找到图纸', async () => {
    mkdirSync(join(root, 'empty'))
    const text = String(await catalogTool().invoke({ paths: ['empty'] }))
    expect(text).toContain('未在指定路径找到 DWG/DXF 图纸')
  }, 30000)

  it('拒绝把目录 JSON 写到工作区外', async () => {
    const out = join(outside, 'catalog.json')
    await expect(catalogTool().invoke({ paths: ['项目图纸'], out })).rejects.toThrow(/超出当前工作区范围/)
  })

  it('允许读取附件图纸但输出仍限定在工作区内', async () => {
    const attachment = join(outside, 'seed.dxf')
    copyFileSync(preset, attachment)
    const tool = catalogTool([attachment])
    const text = String(await tool.invoke({ paths: [attachment], out: '.design-agent/plans/attached.json' }))
    expect(text).toContain('seed.dxf')
    expect(existsSync(join(root, '.design-agent', 'plans', 'attached.json'))).toBe(true)
    await expect(tool.invoke({ paths: [attachment], out: join(outside, 'bad.json') })).rejects.toThrow(
      /超出当前工作区范围/
    )
  }, 60000)
})
