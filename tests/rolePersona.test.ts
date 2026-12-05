import { describe, expect, it } from 'vitest'
import { buildSupervisorSystemPrompt } from '../src/runtime/prompts'

/**
 * 角色预设（功能 A）回归：personaPrompt 传入时注入 <role-persona> 段，
 * 不传时系统提示与改动前一致（不出现角色段）。
 */
describe('buildSupervisorSystemPrompt 角色人设注入', () => {
  const base = {
    rootDir: 'C:/tmp/task',
    skillsRoot: 'C:/resources/skills',
    skills: []
  }

  it('带 personaPrompt 时注入 role-persona 段', () => {
    const prompt = buildSupervisorSystemPrompt({
      ...base,
      personaPrompt: '你本会话的角色是「建模工程师」。'
    })
    expect(prompt).toContain('# 本会话角色')
    expect(prompt).toContain('<role-persona>')
    expect(prompt).toContain('建模工程师')
    expect(prompt).toContain('</role-persona>')
  })

  it('不带 personaPrompt 时不出现角色段', () => {
    const prompt = buildSupervisorSystemPrompt({ ...base })
    expect(prompt).not.toContain('<role-persona>')
    expect(prompt).not.toContain('# 本会话角色')
  })

  it('超长 personaPrompt 被截断（capHead 4000）', () => {
    const long = '角'.repeat(6000)
    const prompt = buildSupervisorSystemPrompt({ ...base, personaPrompt: long })
    const start = prompt.indexOf('<role-persona>')
    const end = prompt.indexOf('</role-persona>')
    expect(start).toBeGreaterThan(-1)
    expect(end - start).toBeLessThan(4500)
  })
})
