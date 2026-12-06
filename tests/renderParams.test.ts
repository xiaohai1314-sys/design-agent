import { describe, expect, it } from 'vitest'
import {
  RENDER_CATEGORIES,
  RENDER_SEGMENT_MARKER as M,
  applyRenderSegment,
  composeRenderParams,
  countRenderSelection,
  emptyRenderSelection,
  extractRenderSegment,
  renderCategoryDef,
  sanitizeRenderSelection,
  stripRenderSegment,
  type RenderParamSelection
} from '../src/renderer/src/renderParams'
import {
  buildGeneratePrompt,
  createActionNode
} from '../src/renderer/src/components/canvas/canvasModel'

/**
 * 渲染器参数回归：参数定义完整性、确定性拼串、外部选择清洗、
 * 输入框参数段的替换（不叠加）/移除、画布节点运行时拼接。
 */
describe('参数定义', () => {
  it('5 类齐全，建筑类含 12 种建筑类型与植物数量', () => {
    expect(RENDER_CATEGORIES.map((c) => c.id)).toEqual([
      'architecture',
      'interior',
      'landscape',
      'planning',
      'other'
    ])
    const arch = renderCategoryDef('architecture')
    const bt = arch.params.find((p) => p.key === 'buildingType')
    expect(bt?.options).toHaveLength(12)
    expect(bt?.options).toContain('别墅建筑')
    expect(arch.params.some((p) => p.key === 'plants')).toBe(true)
  })

  it('景观 / 规划 / 其他三类各有专属字段，不再是通用项的重复页签', () => {
    const landscape = renderCategoryDef('landscape')
    const planning = renderCategoryDef('planning')
    const other = renderCategoryDef('other')

    expect(landscape.params.map((p) => p.key)).toEqual(
      expect.arrayContaining(['landscapeType', 'planting', 'time', 'lighting'])
    )
    expect(planning.params.map((p) => p.key)).toEqual(
      expect.arrayContaining(['planScale', 'planView', 'planStyle', 'time'])
    )
    expect(other.params.map((p) => p.key)).toEqual(
      expect.arrayContaining(['otherType', 'otherNote', 'time'])
    )
    // 三个类别的专属字段互不串台
    expect(planning.params.some((p) => p.key === 'landscapeType')).toBe(false)
    expect(other.params.some((p) => p.key === 'planScale')).toBe(false)
    expect(landscape.params.some((p) => p.key === 'otherType')).toBe(false)
    // 每类都有属于自己的首项，点开页签就能看到差异
    expect(landscape.params[0].key).toBe('landscapeType')
    expect(planning.params[0].key).toBe('planScale')
    expect(other.params[0].key).toBe('otherType')
  })

  it('切换类别后旧类别的专属值被丢弃，通用值保留', () => {
    const from: RenderParamSelection = {
      category: 'interior',
      values: { interiorStyle: '侘寂', time: '黄昏18点' }
    }
    const switched = sanitizeRenderSelection({ ...from, category: 'planning' })
    expect(switched.values).toEqual({ time: '黄昏18点' })
    expect(countRenderSelection(switched)).toBe(1)
    expect(composeRenderParams(switched)).toBe('场景时间：黄昏18点')
  })

  it('环境光影恰为学长同款 16 种', () => {
    const lighting = renderCategoryDef('architecture').params.find((p) => p.key === 'lighting')
    expect(lighting?.options).toHaveLength(16)
    expect(lighting?.options).toContain('丁达尔光影')
    expect(lighting?.options).toContain('蓝调时刻')
  })

  it('室内类多一项室内风格，其余类不带', () => {    const interior = renderCategoryDef('interior')
    expect(interior.params.find((p) => p.key === 'interiorStyle')?.options).toEqual([
      '现代简约',
      '新中式',
      '意式',
      '侘寂',
      '奶油风',
      '工业风'
    ])
    expect(renderCategoryDef('landscape').params.some((p) => p.key === 'interiorStyle')).toBe(false)
  })
})

describe('composeRenderParams', () => {
  it('按定义顺序拼「标签：取值」，与选择写入顺序无关（确定性）', () => {
    const sel: RenderParamSelection = {
      category: 'architecture',
      values: { lighting: '丁达尔光影', buildingType: '别墅建筑', time: '黄昏18点' }
    }
    expect(composeRenderParams(sel)).toBe(
      '建筑类型：别墅建筑；场景时间：黄昏18点；环境光影：丁达尔光影'
    )
  })

  it('空选择拼出空串；自定义文本原样进入', () => {
    expect(composeRenderParams(emptyRenderSelection())).toBe('')
    const sel: RenderParamSelection = {
      category: 'interior',
      values: { interiorStyle: '我家那种暖色调', material: '写实纹理' }
    }
    expect(composeRenderParams(sel)).toBe('室内风格：我家那种暖色调；材质细节：写实纹理')
    expect(countRenderSelection(sel)).toBe(2)
  })

  it('不属于该类的键不拼入', () => {
    const sel: RenderParamSelection = {
      category: 'landscape',
      values: { buildingType: '住宅建筑', weather: '晴朗' }
    }
    expect(composeRenderParams(sel)).toBe('自然天气：晴朗')
  })
})

describe('sanitizeRenderSelection', () => {
  it('未知类别回落建筑类，未知键/非字符串值丢弃，取值去空白', () => {
    const out = sanitizeRenderSelection({
      category: 'nope',
      values: { weather: '雪天', hacker: 'x', fog: 3, time: '  黄昏18点  ' }
    })
    expect(out.category).toBe('architecture')
    expect(out.values).toEqual({ weather: '雪天', time: '黄昏18点' })
  })

  it('非对象输入回落空选择', () => {
    expect(sanitizeRenderSelection(null)).toEqual(emptyRenderSelection())
    expect(sanitizeRenderSelection('x')).toEqual(emptyRenderSelection())
  })
})

describe('输入框参数段托管', () => {
  it('附加 → 提取 → 移除往返', () => {
    const text = applyRenderSegment('画一栋别墅', '建筑类型：别墅建筑；场景时间：黄昏18点')
    expect(text).toBe(`画一栋别墅\n${M}建筑类型：别墅建筑；场景时间：黄昏18点`)
    expect(extractRenderSegment(text)).toBe('建筑类型：别墅建筑；场景时间：黄昏18点')
    expect(stripRenderSegment(text)).toBe('画一栋别墅')
  })

  it('重复附加是替换不是叠加', () => {
    const once = applyRenderSegment('正文', '自然天气：晴朗')
    const twice = applyRenderSegment(once, '自然天气：雪天')
    expect(twice).toBe(`正文\n${M}自然天气：雪天`)
    expect(twice.split(M)).toHaveLength(2)
  })

  it('空参数串附加等于移除；无正文时段落独立成文', () => {
    const withSeg = applyRenderSegment('正文', '自然天气：晴朗')
    expect(applyRenderSegment(withSeg, '')).toBe('正文')
    expect(applyRenderSegment('', '自然天气：晴朗')).toBe(`${M}自然天气：晴朗`)
    expect(extractRenderSegment('普通文本')).toBeNull()
  })
})

describe('画布节点运行时拼接', () => {
  it('buildGeneratePrompt 把参数串拼进任务文本', () => {
    const node = createActionNode('generate', 0, 0, 1)
    node.prompt = '现代别墅外观'
    node.renderSelection = {
      category: 'architecture',
      values: { buildingType: '别墅建筑', lighting: '黄金时刻' }
    }
    const text = buildGeneratePrompt(node, 0)
    expect(text).toContain('现代别墅外观。渲染参数：建筑类型：别墅建筑；环境光影：黄金时刻')
  })

  it('无参数选择时任务文本与旧行为一致', () => {
    const node = createActionNode('generate', 0, 0, 1)
    node.prompt = '现代别墅外观'
    expect(buildGeneratePrompt(node, 0)).toBe(
      '请生成一张效果图：现代别墅外观。画面完整、材质光影真实，生成后把成品图交付给我。'
    )
  })
})

import { buildRecognitionInstruction, parseRecognitionJson } from '../src/renderer/src/renderParams'

describe('parseRecognitionJson', () => {
  it('纯 JSON 直接解析', () => {
    const sel = parseRecognitionJson('{"time":"黄昏18点","lighting":"丁达尔光影"}', 'architecture')
    expect(sel?.values).toEqual({ time: '黄昏18点', lighting: '丁达尔光影' })
    expect(sel?.category).toBe('architecture')
  })

  it('剥 markdown 代码围栏与前后解释文字', () => {
    const text = '好的，这是识别结果：\n```json\n{"weather":"雪天","fog":"轻微薄雾"}\n```\n希望对你有帮助'
    const sel = parseRecognitionJson(text, 'landscape')
    expect(sel?.values).toEqual({ weather: '雪天', fog: '轻微薄雾' })
  })

  it('接受中文标签作键、values 嵌套形态', () => {
    const sel = parseRecognitionJson(
      '{"values":{"场景时间":"清晨6点","环境光影":"晨间柔光"}}',
      'architecture'
    )
    expect(sel?.values).toEqual({ time: '清晨6点', lighting: '晨间柔光' })
  })

  it('未知键、非字符串值、空值一律丢弃；全丢弃返回 null', () => {
    const sel = parseRecognitionJson(
      '{"time":18,"unknown":"x","weather":"","season":"秋季"}',
      'architecture'
    )
    expect(sel?.values).toEqual({ season: '秋季' })
    expect(parseRecognitionJson('{"foo":"bar"}', 'architecture')).toBeNull()
    expect(parseRecognitionJson('没有任何 JSON', 'architecture')).toBeNull()
    expect(parseRecognitionJson('', 'architecture')).toBeNull()
  })

  it('自由文本值保留（不强制命中选项）', () => {
    const sel = parseRecognitionJson('{"atmosphere":"微妙的赛博感"}', 'other')
    expect(sel?.values).toEqual({ atmosphere: '微妙的赛博感' })
  })

  it('别的类别的参数键按当前类别丢弃', () => {
    const sel = parseRecognitionJson(
      '{"buildingType":"别墅建筑","weather":"晴朗"}',
      'landscape'
    )
    expect(sel?.values).toEqual({ weather: '晴朗' })
  })
})

describe('buildRecognitionInstruction', () => {
  it('含全部参数键与只返回 JSON 的要求', () => {
    const text = buildRecognitionInstruction('architecture')
    expect(text).toContain('buildingType')
    expect(text).toContain('lighting')
    expect(text).toContain('只输出一个 JSON 对象')
    expect(text).toContain('丁达尔光影')
  })
})
