import { describe, expect, it } from 'vitest'
import { prepareCitationLinks } from '../src/renderer/src/components/MarkdownRenderer'

/**
 * 规范引用后置门禁：正文 <source> 里出现本轮没检索到的条号时，要能被识别出来。
 * 模型凭记忆补条号是规范问答最危险的幻觉——条号看着对、内容却是编的。
 */

const verified = new Set(['GB50763-2012-3.9.3', 'GB50016-2014-5.5.17'])

describe('prepareCitationLinks', () => {
  it('检索到过的条号走已核实链接', () => {
    const out = prepareCitationLinks('见 <source>GB50763-2012-3.9.3</source>。', verified)
    expect(out).toContain('regulation://cite/GB50763-2012-3.9.3')
    expect(out).not.toContain('unverified')
  })

  it('没检索到的条号走未核实链接', () => {
    const out = prepareCitationLinks('见 <source>GB99999-2020-1.1.1</source>。', verified)
    expect(out).toContain('regulation://unverified/')
    expect(out).not.toContain('regulation://cite/')
  })

  it('同一条回答里两种都出现时分别标记', () => {
    const out = prepareCitationLinks(
      '甲 <source>GB50763-2012-3.9.3</source>；乙 <source>GB99999-2020-1.1.1</source>。',
      verified
    )
    expect(out).toContain('regulation://cite/GB50763-2012-3.9.3')
    expect(out).toContain('regulation://unverified/GB99999-2020-1.1.1')
  })

  it('不传集合时全部按已核实处理（保持旧行为）', () => {
    const out = prepareCitationLinks('见 <source>任意条号</source>。')
    expect(out).toContain('regulation://cite/')
    expect(out).not.toContain('unverified')
  })

  it('代码块里的 <source> 保持原样，不参与门禁', () => {
    const out = prepareCitationLinks('```\n<source>GB99999-2020-1.1.1</source>\n```', verified)
    expect(out).toContain('<source>GB99999-2020-1.1.1</source>')
    expect(out).not.toContain('regulation://')
  })

  it('条号里的括号不会截断链接', () => {
    const out = prepareCitationLinks('见 <source>GB/T 50001(2017)-1.0.1</source>。', verified)
    expect(out).toContain('%28')
    expect(out).toContain('%29')
  })
})
