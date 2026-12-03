import { describe, expect, it } from 'vitest'
// 纯函数，无 Electron 依赖；从 runtime/index 导出以便单独测试
import { extractSubagentHiddenInstruction } from '../src/runtime/index'
import { buildSubagentSystemPrompt } from '../src/runtime/prompts'

describe('extractSubagentHiddenInstruction（子智能体隐藏指令通道）', () => {
  const VISIBLE = '[TASK_STATUS:WAITING_USER_CONFIRMATION]\nSketchUp 弹出了对话框，请在 SketchUp 窗口中点击「是」。'
  const INSTRUCTION = '用户确认后，继续执行原任务的下一步：导出 acceptance_views。'

  it('无隐藏块时返回 undefined，调用方原样返回正文', () => {
    expect(extractSubagentHiddenInstruction('普通结论')).toBeUndefined()
    expect(extractSubagentHiddenInstruction('')).toBeUndefined()
  })

  it('有隐藏块时剥离该块，并把指令改写为仅主智能体可见的提示', () => {
    const out = extractSubagentHiddenInstruction(`${VISIBLE}\n\n[INSTRUCTION_TO_MAIN_AGENT]${INSTRUCTION}[/INSTRUCTION_TO_MAIN_AGENT]`)
    expect(out).toBeDefined()
    expect(out).toContain(VISIBLE)
    expect(out).toContain('仅你可见')
    expect(out).toContain(INSTRUCTION)
    expect(out).not.toContain('[INSTRUCTION_TO_MAIN_AGENT]')
  })

  it('正文与隐藏块顺序无关，空指令只保留正文', () => {
    const wrapped = extractSubagentHiddenInstruction(`[INSTRUCTION_TO_MAIN_AGENT]  [/INSTRUCTION_TO_MAIN_AGENT]\n${VISIBLE}`)
    expect(wrapped).toBe(VISIBLE)
  })

  it('大小写不敏感匹配标签', () => {
    const out = extractSubagentHiddenInstruction(
      `${VISIBLE}\n[instruction_to_main_agent]继续[/instruction_to_main_agent]`
    )
    expect(out).toContain('继续')
    expect(out).not.toContain('[instruction_to_main_agent]')
  })
})

describe('buildSubagentSystemPrompt（子智能体独立行为规范）', () => {
  it('包含工作目录、技能目录与角色指令', () => {
    const p = buildSubagentSystemPrompt('F:/ws', 'F:/skills', '【角色：只读调研专家】仅可检索。')
    expect(p).toContain('F:/ws')
    expect(p).toContain('F:/skills')
    expect(p).toContain('【角色：只读调研专家】')
  })

  it('包含状态标记协议与隐藏通道说明', () => {
    const p = buildSubagentSystemPrompt('F:/ws', 'F:/skills', '')
    expect(p).toContain('[TASK_STATUS:COMPLETED]')
    expect(p).toContain('[TASK_STATUS:WAITING_USER_CONFIRMATION]')
    expect(p).toContain('[INSTRUCTION_TO_MAIN_AGENT]')
  })

  it('包含续跑纪律、破坏性操作禁令与设备评估降级梯', () => {
    const p = buildSubagentSystemPrompt('F:/ws', 'F:/skills', '')
    expect(p).toContain('磁盘文件比主智能体的转述更可信')
    expect(p).toContain('破坏性操作')
    expect(p).toContain('L0')
    expect(p).toContain('L3')
  })

  it('async 变体身份行不同但纪律段相同', () => {
    const sync = buildSubagentSystemPrompt('F:/ws', 'F:/skills', '', 'sync')
    const async = buildSubagentSystemPrompt('F:/ws', 'F:/skills', '', 'async')
    expect(async).toContain('后台异步执行子智能体')
    expect(sync).toContain('空间设计子智能体')
    expect(async).toContain('续跑')
    expect(async).toContain('L0')
  })

  it('Windows 反斜杠路径统一转正斜杠', () => {
    const p = buildSubagentSystemPrompt('F:\\ws\\demo', 'F:\\skills', '')
    expect(p).toContain('F:/ws/demo')
    expect(p).not.toContain('F:\\ws\\demo')
  })
})
