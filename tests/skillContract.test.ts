import { describe, expect, it } from 'vitest'
import {
  buildSkillContractReport,
  discoverSkills,
  parseSkillContract,
  SKILL_CONTRACT_VERSION,
  validateSkillContract
} from '../src/runtime/prompts'
import type { SkillInfo } from '@shared/ipc'

describe('parseSkillContract（SKILL.md 契约声明解析）', () => {
  it('无契约字段返回 undefined（legacy 技能按无契约放行）', () => {
    expect(parseSkillContract('name: foo\ndescription: bar')).toBeUndefined()
  })

  it('解析逗号分隔的 allowed-tools 内联声明', () => {
    const c = parseSkillContract('name: foo\nallowed-tools: read_file, execute, plan_extract\n')
    expect(c).toBeDefined()
    expect(c!.allowedTools).toEqual(['read_file', 'execute', 'plan_extract'])
    expect(c!.minRuntime).toBe(SKILL_CONTRACT_VERSION)
  })

  it('解析 YAML 列表形态的 allowed-tools', () => {
    const c = parseSkillContract('allowed-tools:\n  - read_file\n  - write_todos\n')
    expect(c!.allowedTools).toEqual(['read_file', 'write_todos'])
  })

  it('未来契约版本按必不满足处理', () => {
    const c = parseSkillContract('min-runtime: 99\n')
    expect(c).toBeDefined()
    const v = validateSkillContract(c)
    expect(v.ok).toBe(false)
    expect(v.missingTools[0]).toContain('runtime-contract-v')
  })
})

describe('validateSkillContract（工具存在性校验）', () => {
  it('声明的内置工具全部存在 → ok', () => {
    const v = validateSkillContract({ allowedTools: ['read_file', 'execute'], minRuntime: 1 })
    expect(v.ok).toBe(true)
    expect(v.missingTools).toEqual([])
  })

  it('声明不存在的工具 → 列出缺失', () => {
    const v = validateSkillContract({ allowedTools: ['read_file', 'no_such_tool'], minRuntime: 1 })
    expect(v.ok).toBe(false)
    expect(v.missingTools).toEqual(['no_such_tool'])
  })

  it('mcp_ 前缀工具运行时动态，视为可信', () => {
    const v = validateSkillContract({ allowedTools: ['mcp_sketchup_connect'], minRuntime: 1 })
    expect(v.ok).toBe(true)
  })

  it('无契约（undefined）→ ok', () => {
    expect(validateSkillContract(undefined).ok).toBe(true)
  })
})

describe('discoverSkills 契约集成（真实文件系统）', () => {
  it('contractBroken 标记缺失工具，buildSkillContractReport 汇总清单', () => {
    // 本仓库真实技能目录：全部现有技能要么无契约要么契约完整
    const skills = discoverSkills('resources/skills')
    expect(skills.length).toBeGreaterThan(10)
    // 现有 32+ 个技能均未声明契约 → 不应出现 broken
    expect(buildSkillContractReport(skills)).toEqual([])
  })
})

describe('buildSupervisorSystemPrompt 契约降级', () => {
  it('contractBroken 的技能不进技能目录', async () => {
    const { buildSupervisorSystemPrompt } = await import('../src/runtime/prompts')
    const good: SkillInfo = { name: 'good', description: '好技能', path: '/x/good/SKILL.md' }
    const bad: SkillInfo = {
      name: 'bad',
      description: '坏技能',
      path: '/x/bad/SKILL.md',
      contract: { allowedTools: ['no_such_tool_xyz'], minRuntime: 1 },
      contractBroken: { missingTools: ['no_such_tool_xyz'] }
    }
    const prompt = buildSupervisorSystemPrompt({
      rootDir: 'C:/tmp/task',
      skillsRoot: 'C:/resources/skills',
      skills: [good, bad]
    })
    expect(prompt).toContain('good')
    expect(prompt).not.toContain('坏技能')
  })
})
