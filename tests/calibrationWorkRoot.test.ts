import { describe, expect, it as test } from 'vitest'
import { join } from 'node:path'
import { workRootFromProduct } from '../src/main/calibrationPaths'

describe('workRootFromProduct（校准台路径反推）', () => {
  const root = join('F:', 'ws', 'proj')

  test('plans 下的产物剥到 workRoot（不嵌套 .design-agent）', () => {
    expect(workRootFromProduct(join(root, '.design-agent', 'plans', 'a.plan.json'))).toBe(root)
    expect(workRootFromProduct(join(root, '.design-agent', 'plans', 'sub', 'a.building.json'))).toBe(root)
  })

  test('.design-agent 下的产物剥到 workRoot', () => {
    expect(workRootFromProduct(join(root, '.design-agent', 'decisions.json'))).toBe(root)
  })

  test('不在 .design-agent 内的路径退回所在目录（不越界上剥）', () => {
    expect(workRootFromProduct(join(root, 'renders', 'x.png'))).toBe(join(root, 'renders'))
  })

  test('不会无限递归（回归：曾写成自调用的栈溢出）', () => {
    expect(() => workRootFromProduct(join(root, '.design-agent', 'plans', 'a.plan.json'))).not.toThrow()
  })
})
