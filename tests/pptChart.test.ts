import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { parseChartModel, parseDiagramItems, parsePptxDeck } from '../src/shared/pptParser'
import { parseXml } from '../src/shared/xmlMini'

const chartXml = (body: string): string =>
  `<c:chartSpace xmlns:c="c" xmlns:a="a"><c:chart><c:plotArea>${body}</c:plotArea></c:chart></c:chartSpace>`

const seriesXml = (name: string, cats: string[], vals: number[]): string => `
  <c:ser>
    <c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>${name}</c:v></c:pt></c:strCache></c:strRef></c:tx>
    <c:cat><c:strRef><c:strCache>${cats
      .map((c, i) => `<c:pt idx="${i}"><c:v>${c}</c:v></c:pt>`)
      .join('')}</c:strCache></c:strRef></c:cat>
    <c:val><c:numRef><c:numCache>${vals
      .map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)
      .join('')}</c:numCache></c:numRef></c:val>
  </c:ser>`

describe('parseChartModel（原生图表缓存数值）', () => {
  it('柱状图：分类、系列名与数值', () => {
    const model = parseChartModel(
      parseXml(chartXml(`<c:barChart>${seriesXml('销量', ['一月', '二月'], [10, 20])}</c:barChart>`))
    )
    expect(model).toEqual({
      type: 'bar',
      categories: ['一月', '二月'],
      series: [{ name: '销量', values: [10, 20] }]
    })
  })

  it('环形图按饼图处理，多系列各自成组', () => {
    const model = parseChartModel(
      parseXml(
        chartXml(
          `<c:doughnutChart>${seriesXml('A', ['x', 'y'], [1, 3])}${seriesXml('B', ['x', 'y'], [2, 2])}</c:doughnutChart>`
        )
      )
    )
    expect(model?.type).toBe('pie')
    expect(model?.series.map((s) => s.name)).toEqual(['A', 'B'])
  })

  it('数值按 idx 排序，非数字按 0 处理', () => {
    const xml = chartXml(
      `<c:lineChart><c:ser><c:val><c:numCache>
         <c:pt idx="1"><c:v>5</c:v></c:pt><c:pt idx="0"><c:v>oops</c:v></c:pt>
       </c:numCache></c:val></c:ser></c:lineChart>`
    )
    expect(parseChartModel(parseXml(xml))?.series[0].values).toEqual([0, 5])
  })

  it('3D 图映射到对应的 2D 类型', () => {
    expect(
      parseChartModel(
        parseXml(chartXml(`<c:bar3DChart>${seriesXml('A', ['x'], [1])}</c:bar3DChart>`))
      )?.type
    ).toBe('bar')
    expect(
      parseChartModel(
        parseXml(chartXml(`<c:pie3DChart>${seriesXml('A', ['x'], [1])}</c:pie3DChart>`))
      )?.type
    ).toBe('pie')
  })

  it('组合图：每个 plot 的系列保留自己的类型', () => {
    const model = parseChartModel(
      parseXml(
        chartXml(
          `<c:barChart>${seriesXml('柱', ['一月', '二月'], [3, 7])}</c:barChart>` +
            `<c:lineChart>${seriesXml('线', ['一月', '二月'], [5, 6])}</c:lineChart>`
        )
      )
    )
    expect(model?.type).toBe('bar')
    expect(model?.series.map((s) => [s.name, s.type])).toEqual([
      ['柱', undefined],
      ['线', 'line']
    ])
    expect(model?.categories).toEqual(['一月', '二月'])
  })

  it('图表标题与坐标轴标题', () => {
    const xml = chartXml(
      `<c:barChart>${seriesXml('销量', ['一月'], [3])}</c:barChart>` +
        `<c:catAx><c:title><c:tx><c:rich><a:p><a:r><a:t>月份</a:t></a:r></a:p></c:rich></c:tx></c:title></c:catAx>` +
        `<c:valAx><c:title><c:tx><c:rich><a:p><a:r><a:t>数量</a:t></a:r></a:p></c:rich></c:tx></c:title></c:valAx>`
    ).replace(
      '<c:chart>',
      '<c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>销售趋势</a:t></a:r></a:p></c:rich></c:tx></c:title>'
    )
    const model = parseChartModel(parseXml(xml))
    expect(model?.title).toBe('销售趋势')
    expect(model?.categoryAxisTitle).toBe('月份')
    expect(model?.valueAxisTitle).toBe('数量')
  })

  it('没有可识别图表类型时返回 undefined', () => {
    expect(parseChartModel(parseXml(chartXml('<c:bubbleChart/>')))).toBeUndefined()
  })
})

describe('parseDiagramItems（SmartArt 文字兜底）', () => {
  it('按出现顺序取文字并去重', () => {
    const tree = parseXml(
      `<dgm:dataModel xmlns:dgm="d" xmlns:a="a">
         <dgm:ptLst>
           <dgm:pt><dgm:t><a:p><a:r><a:t>目标</a:t></a:r></a:p></dgm:t></dgm:pt>
           <dgm:pt><dgm:t><a:p><a:r><a:t>路径</a:t></a:r></a:p></dgm:t></dgm:pt>
           <dgm:pt><dgm:t><a:p><a:r><a:t>目标</a:t></a:r></a:p></dgm:t></dgm:pt>
         </dgm:ptLst>
       </dgm:dataModel>`
    )
    expect(parseDiagramItems(tree)).toEqual(['目标', '路径'])
  })

  it('同一节点的多个 run 拼接、多段落以空格连接，不拆成多个节点', () => {
    const tree = parseXml(
      `<dgm:dataModel xmlns:dgm="d" xmlns:a="a">
         <dgm:ptLst>
           <dgm:pt><dgm:t><a:p><a:r><a:t>目</a:t></a:r><a:r><a:t>标</a:t></a:r></a:p><a:p><a:r><a:t>2027 年</a:t></a:r></a:p></dgm:t></dgm:pt>
           <dgm:pt><dgm:t><a:p><a:r><a:t>路径</a:t></a:r></a:p></dgm:t></dgm:pt>
         </dgm:ptLst>
       </dgm:dataModel>`
    )
    expect(parseDiagramItems(tree)).toEqual(['目标 2027 年', '路径'])
  })
})

describe('parsePptxDeck 图表 / SmartArt 端到端', () => {
  const buildDeck = async (): Promise<Uint8Array> => {
    const zip = new JSZip()
    zip.file(
      'ppt/slides/slide1.xml',
      `<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r" xmlns:c="c" xmlns:dgm="d"><p:cSld><p:spTree>
        <p:graphicFrame>
          <p:nvGraphicFramePr><p:cNvPr id="2" name="销售图表"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
          <p:xfrm><a:off x="0" y="0"/><a:ext cx="3000000" cy="2000000"/></p:xfrm>
          <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
            <c:chart r:id="rId5"/>
          </a:graphicData></a:graphic>
        </p:graphicFrame>
        <p:graphicFrame>
          <p:nvGraphicFramePr><p:cNvPr id="3" name="流程图"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
          <p:xfrm><a:off x="0" y="0"/><a:ext cx="3000000" cy="2000000"/></p:xfrm>
          <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram">
            <dgm:relIds r:dm="rId6" r:lo="rId7" r:qs="rId8" r:cs="rId9"/>
          </a:graphicData></a:graphic>
        </p:graphicFrame>
      </p:spTree></p:cSld></p:sld>`
    )
    zip.file(
      'ppt/slides/_rels/slide1.xml.rels',
      `<Relationships xmlns="r">
        <Relationship Id="rId5" Type="http://x/chart" Target="../charts/chart1.xml"/>
        <Relationship Id="rId6" Type="http://x/diagramData" Target="../diagrams/data1.xml"/>
      </Relationships>`
    )
    zip.file(
      'ppt/charts/chart1.xml',
      chartXml(`<c:barChart>${seriesXml('销量', ['一月', '二月'], [3, 7])}</c:barChart>`)
    )
    zip.file(
      'ppt/diagrams/data1.xml',
      `<dgm:dataModel xmlns:dgm="d" xmlns:a="a"><dgm:ptLst><dgm:pt><dgm:t><a:p><a:r><a:t>识别需求</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>`
    )
    return zip.generateAsync({ type: 'uint8array' })
  }

  it('图表进入 chart 元素，SmartArt 以文字列表兜底', async () => {
    const deck = await parsePptxDeck(await buildDeck(), true)
    const chart = deck.slides[0].elements.find((e) => e.kind === 'chart')!
    expect(chart.chart?.series[0].values).toEqual([3, 7])
    const diagram = deck.slides[0].elements.find((e) => e.kind === 'diagram')!
    expect(diagram.diagramItems).toEqual(['识别需求'])
  })
})
