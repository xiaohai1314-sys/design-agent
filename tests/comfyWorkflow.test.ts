import { describe, expect, it as test } from 'vitest'
import {
  buildComfyWorkflow,
  normalizeComfyBaseUrl,
  renderCustomComfyWorkflow,
  inferControlType
} from '../src/runtime/tools/comfyImageChannel'
import type { CanvasEdge, CanvasNode } from '../src/renderer/src/components/canvas/canvasModel'
import { topologicalRunOrder } from '../src/renderer/src/components/canvas/canvasWorkflow'

const vars = {
  prompt: 'a "modern" room',
  negativePrompt: 'blurry',
  image: 'ctrl.png',
  checkpoint: 'sd.safetensors',
  controlnetModel: 'depth.safetensors',
  width: 1024,
  height: 768,
  seed: 42
}

describe('ComfyUI 自定义 workflow', () => {
  test('占位符按类型替换并正确转义引号', () => {
    const workflow = renderCustomComfyWorkflow(
      JSON.stringify({
        '1': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
        '2': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}' } }
      }),
      vars
    )
    expect((workflow['1'] as { inputs: { text: string } }).inputs.text).toBe('a "modern" room')
    // 数字占位符写在引号里 → 按 JSON 语义仍是字符串；要数字请直接写 {{width}}
    expect((workflow['2'] as { inputs: { width: string } }).inputs.width).toBe('1024')
  })

  test('提示词含 $ 替换模式与占位符字面量时不展开、不二次替换', () => {
    const workflow = renderCustomComfyWorkflow(
      JSON.stringify({
        '1': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', image: '{{image}}' } }
      }),
      { ...vars, prompt: "cost $& $' $$ {{image}}", image: 'ctrl.png' }
    )
    const inputs = (workflow['1'] as { inputs: { text: string; image: string } }).inputs
    expect(inputs.text).toBe('cost $& $\' $$ {{image}}')
    expect(inputs.image).toBe('ctrl.png')
  })

  test('非法 JSON 与非法结构给出明确错误', () => {
    expect(() => renderCustomComfyWorkflow('{bad', vars)).toThrow(/不是有效 JSON/)
    expect(() => renderCustomComfyWorkflow('[1,2]', vars)).toThrow(/必须是/)
  })

  test('baseUrl 归一与控制类型推断', () => {
    expect(normalizeComfyBaseUrl('  ')).toBe('http://127.0.0.1:8188')
    expect(normalizeComfyBaseUrl('http://localhost:8188/')).toBe('http://localhost:8188')
    expect(inferControlType('depth_map.png')).toBe('depth')
    expect(inferControlType('草图线稿.png')).toBe('lineart')
  })
})

describe('ComfyUI 内置工作流预处理', () => {
  const base = {
    checkpoint: 'sd.safetensors',
    controlnetModel: 'ctrl.safetensors',
    controlImage: 'ctrl.png',
    prompt: '现代客厅',
    width: 1024,
    height: 768
  }
  const node = (wf: Record<string, unknown>, id: string) =>
    wf[id] as { class_type: string; inputs: Record<string, unknown> } | undefined
  const controlSource = (wf: Record<string, unknown>) =>
    (node(wf, '6')!.inputs.image as [string, number])[0]

  test('auto + canny 插入内置 Canny 节点', () => {
    const wf = buildComfyWorkflow({ ...base, controlType: 'canny' })
    expect(node(wf, '12')?.class_type).toBe('Canny')
    expect(controlSource(wf)).toBe('12')
  })

  test('auto + depth 视为已是控制图，不插预处理', () => {
    const wf = buildComfyWorkflow({ ...base, controlType: 'depth' })
    expect(node(wf, '12')).toBeUndefined()
    expect(controlSource(wf)).toBe('4')
  })

  test('显式 none 不插预处理', () => {
    const wf = buildComfyWorkflow({ ...base, preprocess: 'none' })
    expect(node(wf, '12')).toBeUndefined()
    expect(controlSource(wf)).toBe('4')
  })

  test('显式 depth / lineart 插入对应 aux 预处理器', () => {
    const depth = buildComfyWorkflow({ ...base, preprocess: 'depth' })
    expect(node(depth, '12')?.class_type).toBe('MiDaS-DepthMapPreprocessor')
    expect(controlSource(depth)).toBe('12')
    const lineart = buildComfyWorkflow({ ...base, preprocess: 'lineart' })
    expect(node(lineart, '12')?.class_type).toBe('LineArtPreprocessor')
    expect(controlSource(lineart)).toBe('12')
  })

  test('显式 canny 覆盖 auto 推断（即使 controlType=depth）', () => {
    const wf = buildComfyWorkflow({ ...base, controlType: 'depth', preprocess: 'canny' })
    expect(node(wf, '12')?.class_type).toBe('Canny')
  })
})

const node = (id: string, type: string): CanvasNode =>
  ({ id, type, x: 0, y: 0, w: 100, h: 100, z: 0 }) as CanvasNode
const edge = (from: string, to: string): CanvasEdge =>
  ({ id: `${from}-${to}`, from, to, kind: 'ai' }) as CanvasEdge

describe('topologicalRunOrder（画布拓扑串联）', () => {
  test('按上游到下游排列动作节点', () => {
    const nodes = [
      node('a', 'generate'),
      node('b', 'videoGen'),
      node('c', 'agent'),
      node('img', 'image')
    ]
    const edges = [edge('a', 'img'), edge('img', 'b'), edge('b', 'c')]
    expect(topologicalRunOrder(nodes, edges, 'a')).toEqual(['a', 'b', 'c'])
  })

  test('菱形 DAG 中上游必定先于下游运行', () => {
    const nodes = [node('a', 'generate'), node('b', 'agent'), node('c', 'videoGen')]
    const edges = [edge('a', 'c'), edge('a', 'b'), edge('b', 'c')]
    expect(topologicalRunOrder(nodes, edges, 'a')).toEqual(['a', 'b', 'c'])
  })

  test('环路不导致死循环', () => {
    const nodes = [node('a', 'generate'), node('b', 'agent')]
    const edges = [edge('a', 'b'), edge('b', 'a')]
    expect(topologicalRunOrder(nodes, edges, 'a')).toEqual(['a', 'b'])
  })

  test('非动作节点返回空', () => {
    expect(topologicalRunOrder([node('i', 'image')], [], 'i')).toEqual([])
  })
})
