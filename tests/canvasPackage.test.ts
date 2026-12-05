import { describe, expect, it } from 'vitest'
import {
  buildPackageManifest,
  buildPackagePlan,
  canonicalAssetPath,
  mergeImportedBoard
} from '../src/renderer/src/components/canvas/canvasPackage'
import {
  emptyCanvas,
  type CanvasNode,
  type CanvasState
} from '../src/renderer/src/components/canvas/canvasModel'

const node = (patch: Partial<CanvasNode>): CanvasNode => ({
  id: 'n1',
  type: 'image',
  x: 0,
  y: 0,
  w: 200,
  h: 150,
  z: 1,
  createdAt: 1,
  ...patch
})

const stateWith = (nodes: CanvasNode[]): CanvasState => ({ ...emptyCanvas(), nodes })

describe('buildPackagePlan 打包清单', () => {
  it('节点路径改写为包内路径，同源文件去重只打包一次', () => {
    const plan = buildPackagePlan(
      stateWith([
        node({ id: 'a', path: 'C:/r/one.png' }),
        node({ id: 'b', path: 'C:/r/one.png' }),
        node({ id: 'c', path: 'C:/r/two.jpg' })
      ])
    )
    expect(plan.assets).toHaveLength(2)
    expect(plan.assets[0].packagePath).toMatch(/^assets\/1_one\.png$/)
    expect(plan.board.nodes[0].path).toBe(plan.board.nodes[1].path)
    expect(plan.board.nodes[2].path).toMatch(/^assets\/2_two\.jpg$/)
  })

  it('Windows 路径大小写/点段变体归一后同源去重', () => {
    const a = canonicalAssetPath('C:/r/a.png')
    expect(a).toBe(canonicalAssetPath('c:/r/./a.png'))
    expect(a).toBe(canonicalAssetPath('C:\\r\\a.png'))
    const plan = buildPackagePlan(
      stateWith([
        node({ id: 'a', path: 'C:/r/a.png' }),
        node({ id: 'b', path: 'c:/r/./a.png' })
      ])
    )
    expect(plan.assets).toHaveLength(1)
    expect(plan.board.nodes[0].path).toBe(plan.board.nodes[1].path)
  })

  it('compare 前后图一并打包改写', () => {
    const plan = buildPackagePlan(
      stateWith([
        node({
          id: 'a',
          path: undefined,
          compare: { beforePath: 'C:/r/before.png', afterPath: 'C:/r/after.png' }
        })
      ])
    )
    expect(plan.assets).toHaveLength(2)
    expect(plan.board.nodes[0].compare?.beforePath).toMatch(/^assets\//)
    expect(plan.board.nodes[0].compare?.afterPath).toMatch(/^assets\//)
  })

  it('generate 节点的配方数据被摘出', () => {
    const plan = buildPackagePlan(
      stateWith([
        node({
          id: 'g',
          type: 'generate',
          prompt: '现代茶室',
          templateName: '茶室模版',
          panorama: true
        })
      ])
    )
    expect(plan.recipes).toHaveLength(1)
    expect(plan.recipes[0]).toMatchObject({ nodeId: 'g', prompt: '现代茶室', panorama: true })
    const manifest = buildPackageManifest(plan, 123)
    expect(manifest.format).toBe('design-agent/canvas-package@1')
    expect(manifest.exportedAt).toBe(123)
  })

  it('无文件节点不产生打包项', () => {
    const plan = buildPackagePlan(stateWith([node({ id: 'n', type: 'note', note: 'hi' })]))
    expect(plan.assets).toEqual([])
  })
})

describe('mergeImportedBoard 导入合并', () => {
  it('id 全部重发、路径回填、分组引用重映射、整体偏移到现有内容右侧', () => {
    const current = stateWith([node({ id: 'cur', x: 0, y: 0, w: 100, h: 100 })])
    const imported = stateWith([
      node({ id: 'g1', type: 'group', x: 0, y: 0, w: 300, h: 200 }),
      node({ id: 'i1', x: 20, y: 20, path: 'assets/1_one.png', groupId: 'g1' })
    ])
    imported.edges = [{ id: 'e1', from: 'g1', to: 'i1', kind: 'manual' }]
    const merged = mergeImportedBoard(current, imported, { 'assets/1_one.png': 'D:/assets/one.png' })
    expect(merged.importedCount).toBe(2)
    const ids = merged.state.nodes.map((n) => n.id)
    expect(ids).toContain('cur')
    expect(ids).not.toContain('g1')
    const img = merged.state.nodes.find((n) => n.path === 'D:/assets/one.png')!
    expect(img).toBeTruthy()
    expect(img.groupId).toBeTruthy()
    expect(img.groupId).not.toBe('g1')
    // 现有内容包围盒 maxX=100 → 导入组应整体右移：图片 x = 20 + (100+60-0) = 180
    expect(img.x).toBe(180)
    expect(merged.state.edges).toHaveLength(1)
    expect(merged.state.edges[0].from).toBe(img.groupId)
  })

  it('导入合并整体平移到现有内容右侧并保持 y 对齐', () => {
    const current = stateWith([node({ id: 'cur', x: 100, y: 5000 })])
    const imported = stateWith([node({ id: 'imp', x: 0, y: 20 })])
    const merged = mergeImportedBoard(current, imported, {})
    expect(merged.state.nodes[1].x).toBe(360)
    expect(merged.state.nodes[1].y).toBe(5000)
  })

  it('包内路径不在 pathMap 时计入 unresolved 并清空不可还原路径（不留破图）', () => {
    const current = stateWith([])
    const imported = stateWith([node({ id: 'i1', path: 'assets/9_lost.png' })])
    const merged = mergeImportedBoard(current, imported, {})
    expect(merged.unresolved).toEqual(['assets/9_lost.png'])
    expect(merged.state.nodes).toHaveLength(1)
    expect(merged.state.nodes[0].path).toBe('')
  })

  it('空板导入落在 80,80 基准', () => {
    const current = stateWith([])
    const imported = stateWith([node({ id: 'i1', x: 300, y: 300 })])
    const merged = mergeImportedBoard(current, imported, {})
    const img = merged.state.nodes.find((n) => n.id !== 'i1')!
    expect(img.x).toBe(80)
    expect(img.y).toBe(80)
  })
})
