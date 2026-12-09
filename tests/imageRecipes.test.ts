import { describe, expect, it } from 'vitest'
import {
  buildReusePlan,
  createRecipe,
  extractToolSize,
  parseRecipes,
  reconcileRecipes,
  sizeRatioLabel,
  splitExistingRefs,
  type ImageRecipe,
  type RecipeTurnLike
} from '../src/renderer/src/imageRecipes'

function recipe(partial: Partial<ImageRecipe> = {}): ImageRecipe {
  return {
    id: 'r1',
    createdAt: 1000,
    source: 'composer',
    taskId: 'task-1',
    userTurnId: 'u1',
    prompt: '画一栋玻璃幕墙办公楼',
    refPaths: [],
    status: 'pending',
    resultPaths: [],
    ...partial
  }
}

const genTd = (imagePath: string, extra: Record<string, unknown> = {}) => ({
  kind: 'generate_image',
  prompt: '最终词：玻璃幕墙办公楼，黄昏光影',
  imagePath,
  channelName: '渠道A',
  model: 'seedream-5.5',
  ...extra
})

describe('imageRecipes · 序列化', () => {
  it('createRecipe 生成 pending 记录并复制参考图数组', () => {
    const refs = ['/a.png']
    const r = createRecipe({
      createdAt: 5,
      source: 'canvas',
      prompt: 'p',
      refPaths: refs
    })
    expect(r.status).toBe('pending')
    expect(r.resultPaths).toEqual([])
    expect(r.refPaths).toEqual(['/a.png'])
    expect(r.refPaths).not.toBe(refs)
  })

  it('parseRecipes 容错：坏 JSON、非数组、缺字段条目被丢弃，按时间倒序', () => {
    expect(parseRecipes('not-json')).toEqual([])
    expect(parseRecipes('{"a":1}')).toEqual([])
    const raw = JSON.stringify([
      { id: 'old', createdAt: 10, prompt: '旧', status: 'success', resultPaths: ['/x.png'] },
      { createdAt: 20, prompt: '缺 id' },
      { id: 'new', createdAt: 30, prompt: '新', refPaths: 'not-array' }
    ])
    const list = parseRecipes(raw)
    expect(list.map((r) => r.id)).toEqual(['new', 'old'])
    expect(list[0].refPaths).toEqual([])
    expect(list[1].status).toBe('success')
  })

  it('sizeRatioLabel 常见尺寸给出比例标签', () => {
    expect(sizeRatioLabel('1024x1024')).toBe('1:1')
    expect(sizeRatioLabel('1792x1024')).toBe('16:9')
    expect(sizeRatioLabel('1024x1792')).toBe('9:16')
    expect(sizeRatioLabel('2048x1024')).toBe('2:1')
    expect(sizeRatioLabel('2K')).toBe('2K')
    expect(sizeRatioLabel(undefined)).toBe('')
  })

  it('extractToolSize 支持对象与 JSON 字符串 args', () => {
    expect(extractToolSize({ size: '1024x1024' })).toBe('1024x1024')
    expect(extractToolSize('{"size":"1792x1024"}')).toBe('1792x1024')
    expect(extractToolSize('bad')).toBeUndefined()
    expect(extractToolSize({})).toBeUndefined()
  })
})

describe('imageRecipes · 回合对账', () => {
  it('命中 generate_image 工具数据 → success 并回填渠道/模型/尺寸/结果图', () => {
    const turns: RecipeTurnLike[] = [
      { id: 'u1', role: 'user', text: '画一栋玻璃幕墙办公楼', createdAt: 1000 },
      {
        id: 'a1',
        role: 'assistant',
        status: 'completed',
        toolCalls: [{ args: { size: '1792x1024' }, toolData: genTd('/renders/a.png') }]
      }
    ]
    const out = reconcileRecipes([recipe()], turns)
    expect(out[0].status).toBe('success')
    expect(out[0].resultPaths).toEqual(['/renders/a.png'])
    expect(out[0].channelName).toBe('渠道A')
    expect(out[0].model).toBe('seedream-5.5')
    expect(out[0].size).toBe('1792x1024')
    expect(out[0].finalPrompt).toContain('最终词')
  })

  it('批量出图（imagePaths）→ 全部成图写入 resultPaths', () => {
    const turns: RecipeTurnLike[] = [
      { id: 'u1', role: 'user', text: '画一栋玻璃幕墙办公楼', createdAt: 1000 },
      {
        id: 'a1',
        role: 'assistant',
        status: 'completed',
        toolCalls: [
          {
            args: { size: '1024x1024' },
            toolData: genTd('/renders/a_1.png', {
              imagePaths: ['/renders/a_1.png', '/renders/a_2.png', '/renders/a_3.png']
            })
          }
        ]
      }
    ]
    const out = reconcileRecipes([recipe()], turns)
    expect(out[0].status).toBe('success')
    expect(out[0].resultPaths).toEqual(['/renders/a_1.png', '/renders/a_2.png', '/renders/a_3.png'])
  })

  it('assistant 回合终态但无出图 → failed', () => {
    const turns: RecipeTurnLike[] = [
      { id: 'u1', role: 'user', text: '画一栋玻璃幕墙办公楼', createdAt: 1000 },
      { id: 'a1', role: 'assistant', status: 'completed', toolCalls: [] }
    ]
    expect(reconcileRecipes([recipe()], turns)[0].status).toBe('failed')
  })

  it('回合未终态 → 保持 pending，流式态的首张废图不抢先锁定 success', () => {
    const list = [recipe()]
    const turns: RecipeTurnLike[] = [
      { id: 'u1', role: 'user', text: '画一栋玻璃幕墙办公楼', createdAt: 1000 },
      {
        id: 'a1',
        role: 'assistant',
        status: 'streaming',
        toolCalls: [{ toolData: genTd('/renders/first-draft.png') }]
      },
      { id: 'u2', role: 'user', text: '下一轮', createdAt: 2000 }
    ]
    const out = reconcileRecipes(list, turns)
    expect(out).toBe(list)
    expect(out[0].status).toBe('pending')
  })

  it('下一用户回合即止，终态后才锁定最后一张成图', () => {
    const turns: RecipeTurnLike[] = [
      { id: 'u1', role: 'user', text: '画一栋玻璃幕墙办公楼', createdAt: 1000 },
      {
        id: 'a1',
        role: 'assistant',
        status: 'completed',
        toolCalls: [
          { toolData: genTd('/renders/draft.png') },
          { toolData: genTd('/renders/final.png') }
        ]
      },
      {
        id: 'a2',
        role: 'assistant',
        status: 'completed',
        toolCalls: [{ toolData: genTd('/renders/next-turn.png') }]
      },
      { id: 'u2', role: 'user', text: '下一轮', createdAt: 2000 }
    ]
    const out = reconcileRecipes([recipe()], turns)
    expect(out[0].status).toBe('success')
    expect(out[0].resultPaths).toEqual(['/renders/final.png'])
  })

  it('两条配方按顺序消费不同的出图结果，不串图', () => {
    const r1 = recipe({ id: 'r1', createdAt: 1000, userTurnId: 'u1' })
    const r2 = recipe({ id: 'r2', createdAt: 2000, userTurnId: 'u2', prompt: '第二张' })
    const turns: RecipeTurnLike[] = [
      { id: 'u1', role: 'user', text: r1.prompt, createdAt: 1000 },
      {
        id: 'a1',
        role: 'assistant',
        status: 'completed',
        toolCalls: [{ toolData: genTd('/renders/1.png') }]
      },
      { id: 'u2', role: 'user', text: '第二张', createdAt: 2000 },
      {
        id: 'a2',
        role: 'assistant',
        status: 'completed',
        toolCalls: [{ toolData: genTd('/renders/2.png') }]
      }
    ]
    const out = reconcileRecipes([r2, r1], turns)
    expect(out.find((r) => r.id === 'r1')?.resultPaths).toEqual(['/renders/1.png'])
    expect(out.find((r) => r.id === 'r2')?.resultPaths).toEqual(['/renders/2.png'])
  })

  it('无 userTurnId 时按文本+时间近似定位 user 回合', () => {
    const r = recipe({ userTurnId: undefined })
    const turns: RecipeTurnLike[] = [
      { id: 'u0', role: 'user', text: '画一栋玻璃幕墙办公楼', createdAt: 10 },
      { id: 'u1', role: 'user', text: '画一栋玻璃幕墙办公楼', createdAt: 1000 },
      {
        id: 'a1',
        role: 'assistant',
        status: 'completed',
        toolCalls: [{ toolData: genTd('/renders/b.png') }]
      }
    ]
    const out = reconcileRecipes([r], turns)
    expect(out[0].status).toBe('success')
    expect(out[0].resultPaths).toEqual(['/renders/b.png'])
  })
})

describe('imageRecipes · 一键同款计划', () => {
  it('buildReusePlan 优先实际出图词，带出渠道/模型/参考图', () => {
    const plan = buildReusePlan(
      recipe({
        finalPrompt: '最终词',
        channelName: '渠道A',
        model: 'm1',
        refPaths: ['/r1.png', '/r2.png']
      })
    )
    expect(plan.promptText).toBe('最终词')
    expect(plan.channelName).toBe('渠道A')
    expect(plan.model).toBe('m1')
    expect(plan.refPaths).toEqual(['/r1.png', '/r2.png'])
  })

  it('splitExistingRefs 拆分仍在与已失效的参考图', () => {
    const { attach, missing } = splitExistingRefs(
      ['/a.png', '/gone.png', '/b.png'],
      new Set(['/a.png', '/b.png'])
    )
    expect(attach).toEqual(['/a.png', '/b.png'])
    expect(missing).toEqual(['/gone.png'])
  })
})
