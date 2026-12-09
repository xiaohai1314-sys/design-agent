import { describe, expect, it } from 'vitest'
import {
  extractHtmlCorpusData,
  markdownCorpusMeta,
  parseMarkdownCorpus
} from '../src/shared/markdownCorpus'

const meta = { standardName: '住宅项目规范', standardNo: 'GB55038-2025' }

describe('parseMarkdownCorpus', () => {
  it('按条号切分，款与表注归宿主条，不按字数切片', () => {
    const md = [
      '# 住宅项目规范',
      '',
      '4.1.2 新建住宅建筑的层高和室内净高应符合下列规定：',
      '',
      '1 层高不应低于3.00m；',
      '',
      '2 卧室净高不应低于2.60m。',
      '',
      '4.1.3 厨房使用面积不应小于3.5m²。'
    ].join('\n')
    const chunks = parseMarkdownCorpus(md, meta)!
    expect(chunks.map((c) => c.clauseId)).toEqual(['4.1.2', '4.1.3'])
    expect(chunks[0].text).toContain('1 层高不应低于3.00m')
    expect(chunks[0].text).toContain('2 卧室净高不应低于2.60m')
    expect(chunks[0].isMandatory).toBe(true)
    expect(chunks[0].cite).toBe('GB55038-2025-4.1.2')
  })

  it('条文说明小节并入对应条的 explanation，不另成条', () => {
    const md = [
      '4.1.2 新建住宅建筑的层高不应低于3.00m。',
      '',
      '4.1.3 厨房使用面积不应小于3.5m²。',
      '',
      '## 条文说明',
      '',
      '4.1.2 本条为强制性条文，层高按净高控制。',
      '',
      '4.1.3 厨房面积按使用面积计。'
    ].join('\n')
    const chunks = parseMarkdownCorpus(md, meta)!
    expect(chunks.map((c) => c.clauseId)).toEqual(['4.1.2', '4.1.3'])
    expect(chunks[0].explanation).toContain('层高按净高控制')
    expect(chunks[1].explanation).toContain('厨房面积按使用面积计')
  })

  it('<details> 块归当前条的 explanation', () => {
    const md = [
      '5.1.1 住宅结构设计工作年限不应低于50年。',
      '',
      '<details>',
      '<summary>条文说明</summary>',
      '本条依据结构可靠度设计统一标准。',
      '</details>'
    ].join('\n')
    const chunks = parseMarkdownCorpus(md, meta)!
    expect(chunks).toHaveLength(1)
    expect(chunks[0].explanation).toContain('结构可靠度设计统一标准')
  })

  it('目录节整段跳过，目录条目不当成正文条', () => {
    const md = [
      '# 目录',
      '',
      '1 总则 ........ 1',
      '4.1.2 层高 ........ 12',
      '',
      '# 正文',
      '',
      '4.1.2 新建住宅建筑的层高不应低于3.00m。'
    ].join('\n')
    const chunks = parseMarkdownCorpus(md, meta)!
    expect(chunks.map((c) => c.clauseId)).toEqual(['4.1.2'])
    expect(chunks[0].text).toContain('新建住宅建筑')
  })

  it('条号后紧跟「条」的是引用，不当作新条首', () => {
    const md = '4.1.2 层高应符合3.2.1条的规定。\n\n4.1.3 厨房面积不应小于3.5m²。'
    const chunks = parseMarkdownCorpus(md, meta)!
    expect(chunks.map((c) => c.clauseId)).toEqual(['4.1.2', '4.1.3'])
  })

  it('识别不出条文结构返回 null', () => {
    expect(parseMarkdownCorpus('# 随手记\n\n今天看了一下规范。', meta)).toBeNull()
  })
})

describe('markdownCorpusMeta', () => {
  it('标准号从正文首部取，标准名取标题行并去掉编号与书名号', () => {
    const meta = markdownCorpusMeta('# 《住宅项目规范》GB 55038-2025\n\n1.0.1 …', 'x.md')
    expect(meta.standardNo).toBe('GB55038-2025')
    expect(meta.standardName).toBe('住宅项目规范')
  })

  it('正文没有标准号时退回文件名', () => {
    const meta = markdownCorpusMeta('# 住宅项目规范\n\n1.0.1 …', 'JGJ 3-2010 高层建筑.md')
    expect(meta.standardNo).toBe('JGJ3-2010')
  })
})

describe('extractHtmlCorpusData', () => {
  it('取出 corpus-data 数据块，普通网页返回 null', () => {
    const html = '<html><body><script id="corpus-data" type="application/json">{"citations":[]}</script></body></html>'
    expect(extractHtmlCorpusData(html)).toBe('{"citations":[]}')
    expect(extractHtmlCorpusData('<html><body>正文</body></html>')).toBeNull()
  })
})
