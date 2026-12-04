import { describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import {
  discoverModelingPresets,
  extractPresetOptions,
  matchModelingPreset,
  resolvePresetsRoot,
  verifyPresetIntegrity,
  type ModelingPresetInfo
} from '../src/runtime/presets'
import type { SceneParam } from '@shared/protocol'

function makeTmp(): string {
  return mkdtempSync(join(tmpdir(), 'da-presets-'))
}

const BASE_PRESET: ModelingPresetInfo = {
  id: 'living-room-su',
  title: '参数化客厅（SketchUp）',
  targetHost: 'sketchup',
  entryScript: 'main.rb',
  entryScriptPath: '/presets/living-room-su/main.rb',
  presetDir: '/presets/living-room-su',
  invokeMethod: 'LivingRoomPreset.build',
  sceneTools: ['参数化建模'],
  keywords: ['客厅', '现代'],
  styles: {},
  defaultParams: { style: 'modern_minimal' },
  description: '测试预置包'
}

const CAD_PRESET: ModelingPresetInfo = {
  ...BASE_PRESET,
  id: 'seed-cad',
  title: 'CAD 种子图包',
  targetHost: 'cad',
  sceneTools: ['图纸检查']
}

describe('resolvePresetsRoot', () => {
  const savedRt = process.env.DESIGN_AGENT_PRESETS_ROOT
  const savedSk = process.env.DESIGN_AGENT_SKILLS_ROOT
  it('显式目录存在时直接用', () => {
    const root = makeTmp()
    try {
      expect(resolvePresetsRoot(root)).toBe(root)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('无可用目录返回空串', () => {
    delete process.env.DESIGN_AGENT_PRESETS_ROOT
    delete process.env.DESIGN_AGENT_SKILLS_ROOT
    expect(resolvePresetsRoot()).toBe('')
    process.env.DESIGN_AGENT_PRESETS_ROOT = savedRt
    process.env.DESIGN_AGENT_SKILLS_ROOT = savedSk
  })
  it('skillsRoot 兄弟目录回退', () => {
    const root = makeTmp()
    const skills = join(root, 'skills')
    const presets = join(root, 'presets')
    mkdirSync(skills, { recursive: true })
    mkdirSync(presets, { recursive: true })
    delete process.env.DESIGN_AGENT_PRESETS_ROOT
    delete process.env.DESIGN_AGENT_SKILLS_ROOT
    try {
      expect(resolvePresetsRoot(undefined, skills)).toBe(presets)
    } finally {
      rmSync(root, { recursive: true, force: true })
      process.env.DESIGN_AGENT_PRESETS_ROOT = savedRt
      process.env.DESIGN_AGENT_SKILLS_ROOT = savedSk
    }
  })
})

describe('discoverModelingPresets（manifest 解析 + integrity 校验）', () => {
  it('无 manifest 返回空', () => {
    const root = makeTmp()
    try {
      expect(discoverModelingPresets(root)).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('缺失入口脚本的 preset 被跳过；integrity 不过的拒绝加载', () => {
    const root = makeTmp()
    try {
      mkdirSync(join(root, 'p-good'), { recursive: true })
      writeFileSync(join(root, 'p-good', 'run.rb'), 'puts 1', 'utf8')
      mkdirSync(join(root, 'p-tampered'), { recursive: true })
      writeFileSync(join(root, 'p-tampered', 'run.rb'), 'hacked', 'utf8')
      const goodHash = createHash('sha256').update('puts 1').digest('hex')
      writeFileSync(
        join(root, 'manifest.json'),
        JSON.stringify({
          presets: [
            { id: 'p-good', entryScript: 'run.rb', title: '好包' },
            { id: 'p-missing', entryScript: 'run.rb' },
            {
              id: 'p-tampered',
              entryScript: 'run.rb',
              integrity: { 'run.rb': goodHash }
            }
          ]
        }),
        'utf8'
      )
      const list = discoverModelingPresets(root)
      expect(list.map((p) => p.id)).toEqual(['p-good'])
      expect(list[0].entryScriptPath.replace(/\\/g, '/')).toContain('/p-good/run.rb')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('matchModelingPreset（预置包匹配）', () => {
  it('显式 paramValues 指定 id 直接命中', () => {
    const hit = matchModelingPreset([BASE_PRESET], {
      text: '随便说',
      sceneParam: { paramValues: { 预置包: 'living-room-su' } } as unknown as SceneParam
    })
    expect(hit?.id).toBe('living-room-su')
  })
  it('带附件时不自动匹配', () => {
    expect(
      matchModelingPreset([BASE_PRESET], {
        text: 'sketchup 建个客厅模型',
        hasAttachments: true
      })
    ).toBeNull()
  })
  it('sketchup 信号 + 关键词命中', () => {
    const hit = matchModelingPreset([BASE_PRESET], {
      text: '用 SketchUp 给我做客厅三维建模，现代风格'
    })
    expect(hit?.id).toBe('living-room-su')
  })
  it('无宿主信号不匹配', () => {
    expect(matchModelingPreset([BASE_PRESET], { text: '帮我写一份设计方案说明' })).toBeNull()
  })
  it('CAD 预置只在场景工具明确选择时匹配', () => {
    expect(matchModelingPreset([CAD_PRESET], { text: 'dwg 平面图检查一下' })).toBeNull()
    const hit = matchModelingPreset([CAD_PRESET], {
      text: '随便',
      sceneParam: { toolTitle: '图纸检查' } as unknown as SceneParam
    })
    expect(hit?.id).toBe('seed-cad')
  })
  it('宿主偏好过滤（建模软件=blender 不匹配 sketchup 包）', () => {
    expect(
      matchModelingPreset([BASE_PRESET], {
        text: 'sketchup 建模客厅',
        sceneParam: { paramValues: { 建模软件: 'blender' } } as unknown as SceneParam
      })
    ).toBeNull()
  })
})

describe('extractPresetOptions（参数提取）', () => {
  it('场景表单优先，mm 尺寸解析', () => {
    const opts = extractPresetOptions(BASE_PRESET, '原文无关', {
      paramValues: { 风格: '新中式', 尺寸: '4800x6400mm' } as never
    } as SceneParam)
    expect(opts.style).toBe('new_chinese')
    expect(opts.width_mm).toBe(4800)
    expect(opts.depth_mm).toBe(6400)
  })
  it('原文米制尺寸换算 mm；否定风格不误识别', () => {
    const opts = extractPresetOptions(BASE_PRESET, '做一个 5.2米x7米 的客厅，不要新中式，层高2900')
    expect(opts.width_mm).toBe(5200)
    expect(opts.depth_mm).toBe(7000)
    expect(opts.height_mm).toBe(2900)
    expect(opts.style).toBe('modern_minimal') // 默认兜底（"不要新中式"被剥离）
  })
  it('开关解析：无阳台 / 只要硬装', () => {
    const opts = extractPresetOptions(BASE_PRESET, '不要阳台，只要硬装')
    expect(opts.include_balcony).toBe(false)
    expect(opts.include_furniture).toBe(false)
    expect(opts.include_decor).toBe(false)
  })
  it('__defaulted 记录未识别到的参数', () => {
    const opts = extractPresetOptions(BASE_PRESET, '普通请求')
    expect(opts.__defaulted).toContain('width_mm')
    expect(opts.__defaulted).toContain('depth_mm')
  })
})

describe('buildModelingPresetDirective（指令块）', () => {
  it('含入口脚本路径与 Ruby 调用；默认参数提示', async () => {
    const { buildModelingPresetDirective } = await import('../src/runtime/presets')
    const directive = buildModelingPresetDirective(BASE_PRESET, { text: '建一个客厅' })
    expect(directive).toContain('<modeling-preset id="living-room-su"')
    expect(directive).toContain("load '/presets/living-room-su/main.rb'")
    expect(directive).toContain('LivingRoomPreset.build')
    expect(directive).toContain('使用的是默认值')
  })
})
