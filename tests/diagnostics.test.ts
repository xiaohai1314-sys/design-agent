import { describe, expect, it } from 'vitest'
import { classifyError, formatDiagnosticHint, sanitizeArgs } from '../src/runtime/diagnostics'

describe('classifyError 错误分类器', () => {
  it('每条规则都有代表性报错命中对应 code（顺序即优先级）', () => {
    const cases: Array<[string, string]> = [
      ["spawn python ENOENT: python.exe 不是内部或外部命令", 'PYTHON_MISSING'],
      ["ENOENT: no such file or directory, open 'C:/skills/cad/scripts/cad.py'", 'SKILL_SCRIPT_MISSING'],
      ['图纸含天正私有对象，转换丢弃', 'CAD_TANGENT_OBJECTS'],
      ['没有识别到墙体图层，请指定 --wall-layer', 'CAD_NO_WALL_LAYER'],
      ['COVERAGE_GAP: coverage_gaps 2 items; UNMAPPED_SUSPECT 5', 'CAD_COVERAGE_GAP'],
      ['CAD_RENDER_DEGRADED: 34 entities failed to render', 'CAD_RENDER_DEGRADED'],
      ['Error: connect ECONNREFUSED 127.0.0.1:9877', 'MCP_UNAVAILABLE'],
      ['EPERM: operation not permitted, open C:\\plan.json', 'PERMISSION_DENIED'],
      ['ENOSPC: no space left on device', 'DISK_FULL'],
      ['request ETIMEDOUT after 120000ms', 'TIMEOUT'],
      ['HTTP 401 unauthorized: invalid api key', 'MODEL_AUTH'],
      ['429 too many requests, quota exceeded', 'MODEL_RATE_LIMIT'],
      ['maximum context length is 200000 tokens', 'CONTEXT_OVERFLOW'],
      ['SyntaxError: unexpected end of JSON input', 'JSON_PARSE_ERROR'],
      ["'cad' 不是内部或外部命令", 'COMMAND_NOT_FOUND'],
      ['ENOENT: no such file or directory, open C:\\missing.dwg', 'FILE_NOT_FOUND']
    ]
    for (const [msg, code] of cases) {
      expect(classifyError(msg).code, msg).toBe(code)
    }
  })

  it('优先级：python ENOENT 归 PYTHON_MISSING 而非 FILE_NOT_FOUND（宽泛规则在后）', () => {
    expect(classifyError("spawn python ENOENT").code).toBe('PYTHON_MISSING')
  })

  it('未命中任何规则落 UNKNOWN，带兜底 hint', () => {
    const d = classifyError('某种全新错误 totally-new-failure-xyz')
    expect(d.code).toBe('UNKNOWN')
    expect(d.title).toContain('未归类')
    expect(d.hint.length).toBeGreaterThan(0)
  })
})

describe('formatDiagnosticHint', () => {
  it('拼出 [诊断 CODE] + 处理建议 两段式', () => {
    const out = formatDiagnosticHint({ code: 'TIMEOUT', title: '操作超时', hint: '再跑一次' })
    expect(out).toContain('[诊断 TIMEOUT]')
    expect(out).toContain('操作超时')
    expect(out).toContain('处理建议：再跑一次')
    expect(out.startsWith('\n\n')).toBe(true)
  })
})

describe('sanitizeArgs 落盘脱敏', () => {
  it('敏感字段名（key/token/secret/password/authorization/cookie/credential）抹成 ***', () => {
    const out = sanitizeArgs({
      apiKey: 'sk-ant-secret',
      access_token: 'tok',
      Authorization: 'Bearer x',
      cookie: 'session=1',
      DB_PASSWORD: 'p@ss',
      normal_field: 'keep me'
    })
    expect(out.apiKey).toBe('***')
    expect(out.access_token).toBe('***')
    expect(out.Authorization).toBe('***')
    expect(out.cookie).toBe('***')
    expect(out.DB_PASSWORD).toBe('***')
    expect(out.normal_field).toBe('keep me')
  })

  it('长字符串截断到 500 + 截断标记，防诊断文件膨胀', () => {
    const out = sanitizeArgs({ text: 'a'.repeat(3000) })
    expect((out.text as string).length).toBeLessThan(520)
    expect(out.text).toContain('（已截断）')
  })

  it('数组截前 20 项，对象超 4 层折叠', () => {
    const arr = Array.from({ length: 40 }, (_, i) => `v${i}`)
    expect(sanitizeArgs({ arr }).arr).toHaveLength(20)
    // 第 5 层的值省略（depth>4 在进入该层值时触发）
    const deep = { a: { b: { c: { d: { e: { f: 'too-deep' } } } } } }
    expect(sanitizeArgs(deep)).toEqual({ a: { b: { c: { d: { e: '[过深已省略]' } } } } })
  })

  it('数字/布尔/null 原样保留', () => {
    expect(sanitizeArgs({ n: 3, b: false, z: null })).toEqual({ n: 3, b: false, z: null })
  })
})
