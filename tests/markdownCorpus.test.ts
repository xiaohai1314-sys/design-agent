import { describe, expect, it } from 'vitest'
import {
  dedupeCorpusChunks,
  extractHtmlCorpusData,
  markdownCorpusMeta,
  parseMarkdownCorpus,
  parseMarkdownStructure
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

  it('整行图片语法抽到 tableImages，不进正文文本', () => {
    const md = [
      '7.4.5 住宅的电源插座均应采用安全型插座。',
      '',
      '【表7.4.5 每套住宅电源插座的设置要求及数量',
      '起居室 | 单相两孔、三孔电源插座 | ≥3】',
      '',
      '![表7.4.5](tables/表7.4.5.png)',
      '',
      '7.4.6 住宅的照明回路应单独设置。'
    ].join('\n')
    const chunks = parseMarkdownCorpus(md, meta)!
    expect(chunks).toHaveLength(2)
    expect(chunks[0].tableImages).toEqual(['tables/表7.4.5.png'])
    expect(chunks[0].text).not.toContain('![')
    expect(chunks[0].text).toContain('≥3')
    expect(chunks[1].tableImages).toBeUndefined()
  })

  it('识别不出条文结构返回 null', () => {
    expect(parseMarkdownCorpus('# 随手记\n\n今天看了一下规范。', meta)).toBeNull()
  })

  it('全文强制规范整本按强条标记，弱措辞条文不漏', () => {
    const md = [
      '# 住宅项目规范 GB 55038-2025',
      '',
      '本规范为全文强制性工程建设规范，全部条文必须严格执行。',
      '',
      '7.4.5 住宅的电源插座均应采用安全型插座，卫生间设置的电源插座尚应加设防止水溅的措施。'
    ].join('\n')
    const chunks = parseMarkdownCorpus(md, markdownCorpusMeta(md, 'GB55038-2025.md'))!
    expect(chunks).toHaveLength(1)
    expect(chunks[0].isMandatory).toBe(true)
  })

  it('未声明全文强制时仍逐条按措辞推断', () => {
    const md = '7.4.5 住宅的电源插座均应采用安全型插座，卫生间设置的电源插座尚应加设防止水溅的措施。'
    const chunks = parseMarkdownCorpus(md, meta)!
    expect(chunks[0].isMandatory).toBe(false)
  })
})

describe('地方标准（DBxx/T）与两段式条号', () => {
  const dbMd = [
    '# 电动自行车停放充电场所消防技术规范 DB32/T 3904-2020',
    '',
    '## 3 术语和定义',
    '',
    '3.0.1 下列术语和定义适用于本文件。',
    '',
    '3.1 电动自行车 electric bicycle',
    '以车载蓄电池为辅助能源的两轮自行车。',
    '',
    '3.2 电动自行车停放充电场所 charging and parking places',
    '用于电动自行车停放或充电的场所。',
    '',
    '## 4 目标和要求',
    '',
    '### 4.1 目标',
    '',
    '4.1.1 电动自行车停放充电场所防火设计应做到安全可靠。',
    '',
    '## 条文说明',
    '',
    '3.1 本条术语与 GB 17761 保持一致。'
  ].join('\n')

  it('DB32/T 标准号完整解析，不截断为 DB32，标准名不残留编号尾巴', () => {
    const meta = markdownCorpusMeta(dbMd, 'x.md')
    expect(meta.standardNo).toBe('DB32/T3904-2020')
    expect(meta.standardName).toBe('电动自行车停放充电场所消防技术规范')
  })

  it('文件名形态 DB32T3904-2020 归一为同一标准号', () => {
    const meta = markdownCorpusMeta('# 电动自行车停放充电场所消防技术规范\n\n1.0.1 …', 'DB32T3904-2020-电动自行车停放充电场所消防技术规范.md')
    expect(meta.standardNo).toBe('DB32/T3904-2020')
  })

  it('DGJ32/J122-2011 标准号完整解析，不截断为 DGJ32，cite 与 JSON 一致', () => {
    const md = '# 城市应急避难场所建设技术标准 DGJ32/J122-2011\n\n4.1.1 中心避难场所场地占地面积不应小于 20 万平方米。'
    const meta = markdownCorpusMeta(md, 'x.md')
    expect(meta.standardNo).toBe('DGJ32/J122-2011')
    expect(meta.standardName).toBe('城市应急避难场所建设技术标准')
    const chunks = parseMarkdownCorpus(md, meta)!
    expect(chunks[0].cite).toBe('DGJ32J122-2011-4.1.1')
    expect(chunks[0].standardNo).toBe('DGJ32/J122-2011')
  })

  it('文件名形态 DGJ32J122-2011 归一为同一标准号', () => {
    const meta = markdownCorpusMeta('# 城市应急避难场所建设技术标准\n\n1.0.1 …', 'DGJ32J122-2011-城市应急避难场所建设技术标准.md')
    expect(meta.standardNo).toBe('DGJ32/J122-2011')
  })

  it('RFJ 005-2011 标准号完整解析，cite 与 JSON 一致', () => {
    const md = '# 人民防空医疗救护工程设计标准 RFJ 005-2011\n\n3.1.5 医疗救护工程应按战时功能划分防护单元。'
    const meta = markdownCorpusMeta(md, 'x.md')
    expect(meta.standardNo).toBe('RFJ005-2011')
    expect(meta.standardName).toBe('人民防空医疗救护工程设计标准')
    const chunks = parseMarkdownCorpus(md, meta)!
    expect(chunks[0].cite).toBe('RFJ005-2011-3.1.5')
  })

  it('文件名形态 RFJ005-2011 归一为同一标准号', () => {
    const meta = markdownCorpusMeta('# 人民防空医疗救护工程设计标准\n\n1.0.1 …', 'RFJ005-2011-人民防空医疗救护工程设计标准.md')
    expect(meta.standardNo).toBe('RFJ005-2011')
  })

  it('GB/JGJ 标准号解析不回归', () => {
    expect(markdownCorpusMeta('# 建筑设计防火规范 GB 50016-2014\n\n1.0.1 …', 'x.md').standardNo).toBe('GB50016-2014')
    expect(markdownCorpusMeta('# 种植屋面工程技术规程 JGJ 155-2013\n\n1.0.1 …', 'x.md').standardNo).toBe('JGJ155-2013')
  })

  it('两段式条文成条，cite 前缀与 JSON 载体一致（去斜杠），standardNo 保留斜杠', () => {
    const chunks = parseMarkdownCorpus(dbMd, markdownCorpusMeta(dbMd, 'x.md'))!
    expect(chunks.map((c) => c.clauseId)).toEqual(['3.0.1', '3.1', '3.2', '4.1.1'])
    expect(chunks[1].cite).toBe('DB32T3904-2020-3.1')
    expect(chunks[1].standardNo).toBe('DB32/T3904-2020')
    expect(chunks[1].text).toContain('以车载蓄电池为辅助能源')
    expect(chunks[1].explanation).toContain('与 GB 17761 保持一致')
  })

  it('节标题（### 4.1 目标）不误判为两段式条文，仍进目录结构', () => {
    const chunks = parseMarkdownCorpus(dbMd, markdownCorpusMeta(dbMd, 'x.md'))!
    expect(chunks.map((c) => c.clauseId)).not.toContain('4.1')
    expect(chunks.find((c) => c.clauseId === '4.1.1')!.text).not.toContain('目标')
    expect(parseMarkdownStructure(dbMd)).toContainEqual({ id: '4.1', title: '目标' })
  })

  it('无标题标记的两段式节名行（下辖三段式条文）不当条', () => {
    const md = [
      '## 4 目标和要求',
      '',
      '4.1 目标',
      '',
      '4.1.1 电动自行车停放充电场所防火设计应做到安全可靠。'
    ].join('\n')
    const chunks = parseMarkdownCorpus(md, meta)!
    expect(chunks.map((c) => c.clauseId)).toEqual(['4.1.1'])
  })

  it('表格数值行与公式行不误判为两段式条文', () => {
    const md = [
      '## 3 防烟排烟',
      '',
      '3.2.1 排烟量应按下列公式计算，附加系数按表3.2.1确定。',
      '',
      '6.0 | 12.2 | 5.2 | 17.6',
      '7.0 | 13.9 | 6.3 | 19.6',
      '1.25——不严密处附加系数；',
      '0.8m×2.1m单扇门，f=0.02㎡；',
      '',
      '3.2.2 排烟口应设在储烟仓内。'
    ].join('\n')
    const chunks = parseMarkdownCorpus(md, meta)!
    expect(chunks.map((c) => c.clauseId)).toEqual(['3.2.1', '3.2.2'])
    expect(chunks[0].text).toContain('6.0 | 12.2')
    expect(chunks[0].text).toContain('附加系数')
  })

  it('首段与当前章号不一致的两段式行不当条（数值句防误拆）', () => {
    const md = [
      '## 3 术语和定义',
      '',
      '3.0.1 下列术语和定义适用于本文件，层高取值见下行。',
      '',
      '5.2 层高不应低于2.80m的规定在全国执行已有多年。',
      '',
      '3.1 电动自行车 electric bicycle',
      '以车载蓄电池为辅助能源的两轮自行车。'
    ].join('\n')
    const chunks = parseMarkdownCorpus(md, meta)!
    expect(chunks.map((c) => c.clauseId)).toEqual(['3.0.1', '3.1'])
    expect(chunks[0].text).toContain('层高不应低于2.80m')
  })

  it('三段式条文解析不变（GB 形态回归）', () => {
    const md = [
      '# 建筑防烟排烟系统技术标准 GB 51251-2017',
      '',
      '## 4 防烟系统',
      '',
      '### 4.1 一般规定',
      '',
      '4.1.1 防烟系统的设置应符合本标准的规定。',
      '',
      '4.1.2 机械加压送风系统应采用管道送风。'
    ].join('\n')
    const chunks = parseMarkdownCorpus(md, markdownCorpusMeta(md, 'x.md'))!
    expect(chunks.map((c) => c.cite)).toEqual(['GB51251-2017-4.1.1', 'GB51251-2017-4.1.2'])
    expect(parseMarkdownStructure(md)).toEqual([
      { id: '4', title: '防烟系统' },
      { id: '4.1', title: '一般规定' }
    ])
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

  it('全文强制声明只认首部窗口，部分强制表述不误触发', () => {
    const all = markdownCorpusMeta('# 住宅项目规范\n\n本规范为全文强制性工程建设规范。\n\n1.0.1 …', 'x.md')
    expect(all.allMandatory).toBe(true)
    const partial = markdownCorpusMeta('# 某规范\n\n其中第3.2.1条为强制性条文。\n\n1.0.1 …', 'x.md')
    expect(partial.allMandatory).toBe(false)
  })
})

describe('parseMarkdownStructure', () => {
  const md = [
    '# 住宅项目规范 GB 55038-2025',
    '',
    '## 目录',
    '',
    '## 1 总则',
    '',
    '1.0.1 为保障住宅项目建设质量，制定本规范。',
    '',
    '## 4 建筑空间',
    '',
    '### 4.1 套内空间',
    '',
    '4.1.2 新建住宅建筑的层高不应低于3.00m。',
    '',
    '## 条文说明',
    '',
    '## 4 建筑空间',
    '',
    '4.1.2 本条为强制性条文。'
  ].join('\n')

  it('提取章/节标题，目录与条文说明部分不重复计入', () => {
    expect(parseMarkdownStructure(md)).toEqual([
      { id: '1', title: '总则' },
      { id: '4', title: '建筑空间' },
      { id: '4.1', title: '套内空间' }
    ])
  })

  it('章/节标题不污染条文正文', () => {
    const chunks = parseMarkdownCorpus(md, meta)!
    expect(chunks.map((c) => c.clauseId)).toEqual(['1.0.1', '4.1.2'])
    expect(chunks[0].text).not.toContain('建筑空间')
    expect(chunks[1].text).not.toContain('套内空间')
    expect(chunks[1].explanation).toContain('强制性条文')
  })
})

describe('dedupeCorpusChunks', () => {
  const base = {
    standardName: '住宅项目规范',
    standardNo: 'GB55038-2025',
    clauseId: '7.4.5',
    cite: 'GB55038-2025-7.4.5',
    text: '住宅的电源插座均应采用安全型插座。',
    validityStatus: '现行',
    isMandatory: true
  }

  it('同一规范多载体同 cite 只留一份，带页码的胜出', () => {
    const mdCopy = { ...base, sourceFile: 'GB55038-2025.md' }
    const jsonCopy = { ...base, pageNo: 25, sourcePdf: '/x/官方.pdf', explanation: '说明', sourceFile: 'GB55038-2025.json' }
    const out = dedupeCorpusChunks([mdCopy, jsonCopy])
    expect(out).toHaveLength(1)
    expect(out[0].pageNo).toBe(25)
    expect(out[0].sourceFile).toBe('GB55038-2025.json')
  })

  it('同 cite 时带表格原图的那份胜过裸文本份', () => {
    const bare = { ...base, sourceFile: 'a.md' }
    const withImg = { ...base, tableImages: ['/x/tables/表7.4.5.png'], sourceFile: 'b.md' }
    const out = dedupeCorpusChunks([bare, withImg])
    expect(out).toHaveLength(1)
    expect(out[0].tableImages).toEqual(['/x/tables/表7.4.5.png'])
  })

  it('不同 cite 不受影响，顺序保持首次出现', () => {
    const a = { ...base, clauseId: '4.1.1', cite: 'GB55038-2025-4.1.1' }
    const b = { ...base, clauseId: '4.1.2', cite: 'GB55038-2025-4.1.2' }
    const out = dedupeCorpusChunks([b, a, { ...b, pageNo: 12 }])
    expect(out.map((c) => c.clauseId)).toEqual(['4.1.2', '4.1.1'])
    expect(out[0].pageNo).toBe(12)
  })

  it('同条号缺少版本信息且正文冲突时保留全部记录并标记', () => {
    const a = { ...base, text: '冲突文本甲' }
    const b = { ...base, text: '冲突文本乙' }
    const outputs = [[a, b], [b, a]].map((rows) => dedupeCorpusChunks(rows))
    for (const out of outputs) {
      expect(out).toHaveLength(2)
      expect(out.map((c) => c.text).sort()).toEqual(['冲突文本甲', '冲突文本乙'].sort())
      expect(new Set(out.map((c) => c.cite)).size).toBe(2)
      expect(out.every((c) => c.warningText?.includes('核对原文'))).toBe(true)
      expect(out.every((c) => c.validityStatus.includes('版本冲突'))).toBe(true)
      expect(out.every((c) => c.validityStatus.includes('待核对'))).toBe(true)
      expect(out.every((c) => c.versionConflict)).toBe(true)
    }
    // 输入顺序互换后，主记录与冲突记录的顺序和 cite 保持稳定
    expect(outputs[0].map((c) => c.text)).toEqual(outputs[1].map((c) => c.text))
    expect(outputs[0].map((c) => c.cite)).toEqual(outputs[1].map((c) => c.cite))
  })

  it('已废止规范发生版本冲突时保留废止标记', () => {
    const a = { ...base, validityStatus: '废止', text: '废止文本甲' }
    const b = { ...base, validityStatus: '废止', text: '废止文本乙' }
    for (const rows of [[a, b], [b, a]]) {
      const out = dedupeCorpusChunks(rows)
      expect(out).toHaveLength(2)
      expect(out.every((c) => c.validityStatus.includes('废止'))).toBe(true)
      expect(out.every((c) => c.validityStatus.includes('版本冲突'))).toBe(true)
      expect(out.every((c) => c.validityStatus.includes('待核对'))).toBe(true)
      expect(out.every((c) => c.versionConflict)).toBe(true)
    }
  })

  it('同条文重复来源信息量相同时引用编号不随加载顺序变化', () => {
    const a = { ...base, cite: 'GB55038-2025-7.4.5', sourceFile: 'a.json' }
    const b = { ...base, cite: 'GB55038-2025 第7.4.5条', sourceFile: 'b.json' }
    const first = dedupeCorpusChunks([a, b])
    const second = dedupeCorpusChunks([b, a])
    expect(first).toHaveLength(1)
    expect(second).toHaveLength(1)
    expect(first[0].cite).toBe(second[0].cite)
    expect(first[0].sourceFile).toBe(second[0].sourceFile)
  })

  it('年份推断的旧版本与部分条文被替代记录发生冲突时保留原效力信息', () => {
    const current = { ...base, standardName: '样例规范（2025年版）', text: '现行文本' }
    const oldA = { ...base, standardName: '样例规范（2010年版）', text: '旧版文本甲' }
    const oldB = { ...base, standardName: '样例规范（2010年版）', text: '旧版文本乙' }
    const inferred = dedupeCorpusChunks([current, oldA, oldB]).filter((c) => c.standardName.includes('2010'))
    expect(inferred).toHaveLength(2)
    expect(inferred.every((c) => c.validityStatus.includes('旧版本'))).toBe(true)
    expect(inferred.every((c) => c.validityStatus.includes('版本冲突'))).toBe(true)
    expect(inferred.every((c) => c.validityStatus.includes('待核对'))).toBe(true)

    const replacedA = { ...base, validityStatus: '部分条文已被替代', text: '替代文本甲' }
    const replacedB = { ...base, validityStatus: '部分条文已被替代', text: '替代文本乙' }
    const replaced = dedupeCorpusChunks([replacedA, replacedB])
    expect(replaced).toHaveLength(2)
    expect(replaced.every((c) => c.validityStatus.includes('部分条文已被替代'))).toBe(true)
    expect(replaced.every((c) => c.validityStatus.includes('版本冲突'))).toBe(true)
    expect(replaced.every((c) => c.validityStatus.includes('待核对'))).toBe(true)
  })

  it('同一年份不同历史状态交换加载顺序后引用编号仍指向同一正文', () => {
    const a = { ...base, standardName: '样例规范（2025年版）', validityStatus: '废止', text: '废止文本' }
    const b = { ...base, standardName: '样例规范（2025年版）', validityStatus: '旧版本', text: '旧版本文本' }
    const first = dedupeCorpusChunks([a, b])
    const second = dedupeCorpusChunks([b, a])
    expect(first).toHaveLength(2)
    expect(second).toHaveLength(2)
    expect(first.map((c) => c.cite)).toEqual(second.map((c) => c.cite))
    expect(first.map((c) => c.text)).toEqual(second.map((c) => c.text))
  })
})

describe('extractHtmlCorpusData', () => {
  it('取出 corpus-data 数据块，普通网页返回 null', () => {
    const html = '<html><body><script id="corpus-data" type="application/json">{"citations":[]}</script></body></html>'
    expect(extractHtmlCorpusData(html)).toBe('{"citations":[]}')
    expect(extractHtmlCorpusData('<html><body>正文</body></html>')).toBeNull()
  })
})

describe("附录与附表条号", () => {
  const md = [
    "# 建筑设计防火规范 GB 50016-2014",
    "",
    "## 5 民用建筑",
    "",
    "5.3.1 民用建筑的防火分区最大允许建筑面积应符合表5.3.1的规定。",
    "",
    "## 附录A 建筑高度和建筑层数的计算方法",
    "",
    "A.0.1 建筑高度应按建筑物室外设计地面至其屋面面层或檐口的高度计算。",
    "",
    "## 附表1 各类非木结构构件的燃烧性能和耐火极限",
    "",
    "附表1 各类非木结构构件的燃烧性能和耐火极限",
    "普通黏土砖墙 | 120→2.50 | 不燃性"
  ].join("\n")
  const meta50016 = { standardName: "建筑设计防火规范（2018年版）", standardNo: "GB50016-2014" }

  it("附录条（A.0.1）与附表伪条文可解析，附表标题不冒充条首", () => {
    const chunks = parseMarkdownCorpus(md, meta50016)!
    expect(chunks.map((c) => c.clauseId)).toEqual(["5.3.1", "A.0.1", "附表1"])
    expect(chunks[2].cite).toBe("GB50016-2014-附表1")
    expect(chunks[2].text).toContain("120→2.50")
  })

  it("附录/附表标题进目录结构", () => {
    expect(parseMarkdownStructure(md)).toEqual([
      { id: "5", title: "民用建筑" },
      { id: "A", title: "附录A 建筑高度和建筑层数的计算方法" },
      { id: "附表1", title: "附表1 各类非木结构构件的燃烧性能和耐火极限" }
    ])
  })
})

describe("dedupeCorpusChunks 载体优先级", () => {
  it("MD 推断强条不敌 JSON 定版非强条（结构化载体优先）", () => {
    const base = {
      standardName: "建筑设计防火规范（2018年版）",
      standardNo: "GB50016-2014",
      clauseId: "5.3.2",
      cite: "GB50016-2014-5.3.2",
      text: "防火分区之间应采用防火墙分隔。",
      validityStatus: "现行"
    }
    const mdCopy = { ...base, isMandatory: true, sourceFile: "GB50016-2014.md" }
    const jsonCopy = { ...base, isMandatory: false, sourceFile: "GB50016-2014.json" }
    const out = dedupeCorpusChunks([mdCopy, jsonCopy])
    expect(out).toHaveLength(1)
    expect(out[0].isMandatory).toBe(false)
    expect(out[0].sourceFile).toBe("GB50016-2014.json")
  })
})
