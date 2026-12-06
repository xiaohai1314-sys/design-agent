import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPlanTools } from '../src/runtime/tools/planTools'
import { TOOL_NAMES } from '../src/runtime/tools/toolNames'

let root = ''
let outside = ''
let attachment = ''

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'plan-root-'))
  outside = mkdtempSync(join(tmpdir(), 'plan-out-'))
  attachment = join(outside, 'plan.json')
  writeFileSync(attachment, '{}')
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

describe('planTools 附件白名单只用于纯读输入', () => {
  const tool = (name: string): ReturnType<typeof createPlanTools>[number] =>
    createPlanTools({
      rootDir: root,
      pythonExe: 'python',
      skillsRoot: root,
      allowedReadPaths: [attachment]
    }).find((t) => t.name === name)!

  it('plan_check 拒绝把附件当目标 plan（防派生文件写到工作区外）', async () => {
    await expect(tool(TOOL_NAMES.PLAN_CHECK).invoke({ plan: attachment })).rejects.toThrow(
      /超出当前工作区范围/
    )
  })

  it('plan_revise 同样拒绝附件作为目标 plan', async () => {
    await expect(
      tool(TOOL_NAMES.PLAN_REVISE).invoke({ plan: attachment, edited: 'x' })
    ).rejects.toThrow(/超出当前工作区范围/)
  })
})
