import { describe, expect, it } from 'vitest'
import { approvalDelta, splitMcpToolName, toolDelta, toolLabel } from '../src/runtime/toolMeta'
import { TOOL_NAMES } from '../src/runtime/tools/toolNames'

describe('splitMcpToolName', () => {
  it('server__tool 拆分；无 __ / 开头 __ / 结尾 __ 返回 null', () => {
    expect(splitMcpToolName('sketchup__eval_ruby')).toEqual({ server: 'sketchup', tool: 'eval_ruby' })
    expect(splitMcpToolName('a__b__c')).toEqual({ server: 'a', tool: 'b__c' })
    expect(splitMcpToolName('read_file')).toBeNull()
    expect(splitMcpToolName('__leading')).toBeNull()
    expect(splitMcpToolName('trailing__')).toBeNull()
  })
})

describe('toolLabel 中文标签', () => {
  it('内置工具命中对照表，未登记的原名兜底', () => {
    expect(toolLabel(TOOL_NAMES.READ_FILE)).toBe('读取文件')
    expect(toolLabel(TOOL_NAMES.DELIVER)).toBe('交付成品')
    expect(toolLabel('totally_unknown_tool')).toBe('totally_unknown_tool')
  })

  it('延迟 MCP 工具与 MCP 工具名走专用路径', () => {
    expect(toolLabel(TOOL_NAMES.MCP_TOOLS)).toBe('检索连接器')
    expect(toolLabel(TOOL_NAMES.TOOL_SEARCH)).toBe('加载工具')
    expect(toolLabel('blender__execute_blender_code')).toBe('blender#执行 execute_blender_code')
  })
})

describe('toolDelta 胶囊副标题', () => {
  it('文件类工具取文件名（basename），http 链接保留原样', () => {
    expect(toolDelta(TOOL_NAMES.READ_FILE, { file_path: 'C:/ws/project/plan.json' })).toBe('plan.json')
    expect(toolDelta(TOOL_NAMES.WRITE_FILE, { path: 'C:/ws/out.skp' })).toBe('out.skp')
    expect(toolDelta(TOOL_NAMES.READ_FILE, { file_path: 'https://example.com/a.png' })).toBe('https://example.com/a.png')
    expect(toolDelta(TOOL_NAMES.READ_FILE, {})).toBeUndefined()
  })

  it('LS 无 path 显示「当前工作区」', () => {
    expect(toolDelta(TOOL_NAMES.LS, {})).toBe('当前工作区')
  })

  it('计数类工具显示条数', () => {
    expect(toolDelta(TOOL_NAMES.DELIVER, { items: [{}, {}, {}] })).toBe('共 3 项成品')
    expect(toolDelta(TOOL_NAMES.DELIVER, {})).toBeUndefined()
    expect(toolDelta(TOOL_NAMES.WRITE_TODOS, { todos: [{}, {}] })).toBe('2 个步骤')
  })

  it('生图工具优先 image_name，其次 prompt 前 30 字', () => {
    expect(toolDelta(TOOL_NAMES.GENERATE_IMAGE, { image_name: '客厅效果图.png' })).toBe('客厅效果图.png')
    expect(toolDelta(TOOL_NAMES.GENERATE_IMAGE, { prompt: '现'.repeat(50) })).toBe('现'.repeat(30))
  })

  it('多行/多空参数压成单行', () => {
    expect(toolDelta(TOOL_NAMES.GREP, { pattern: '墙体\n  开间\t尺寸' })).toBe('墙体 开间 尺寸')
  })

  it('延迟工具与 MCP 工具固定文案', () => {
    expect(toolDelta(TOOL_NAMES.MCP_TOOLS)).toBe('检索中')
    expect(toolDelta(TOOL_NAMES.TOOL_SEARCH)).toBe('加载中')
    expect(toolDelta('rhino__run_script')).toBe('执行中')
  })

  it('EXECUTE 优先 description，缺时回退 command', () => {
    expect(toolDelta(TOOL_NAMES.EXECUTE, { description: '解析图纸', command: 'python cad.py' })).toBe('解析图纸')
    expect(toolDelta(TOOL_NAMES.EXECUTE, { command: 'python cad.py' })).toBe('python cad.py')
  })
})

describe('approvalDelta 审批弹窗文案', () => {
  it('EXECUTE 审批必须显示真实命令（不能被 description 掩盖）', () => {
    expect(approvalDelta(TOOL_NAMES.EXECUTE, { description: '跑脚本', command: 'rm -rf /' })).toBe('rm -rf /')
    expect(approvalDelta(TOOL_NAMES.EXECUTE, {})).toBeUndefined()
  })

  it('其余工具与 toolDelta 一致', () => {
    expect(approvalDelta(TOOL_NAMES.WRITE_FILE, { file_path: 'C:/ws/a.png' })).toBe('a.png')
    expect(approvalDelta(TOOL_NAMES.READ_FILE, { file_path: 'C:/ws/a.png' })).toBe(
      toolDelta(TOOL_NAMES.READ_FILE, { file_path: 'C:/ws/a.png' })
    )
  })
})
