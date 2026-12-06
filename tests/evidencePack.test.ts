import { describe, expect, it as test } from 'vitest'
import {
  createEvidencePack,
  evidenceReadiness,
  hardBasisViews
} from '../src/runtime/tools/evidencePack'

const calibration = {
  knownDimensions: [{ label: '总宽', mm: 8400 }],
  box: {
    scaleFrontMmPerPx: 10,
    scaleBackMmPerPx: 12.5,
    estHeightMm: 3000,
    estDepthMm: 1800,
    assumptions: ['正面近似平行于像平面']
  }
}

describe('evidencePack 就绪规则', () => {
  test('齐全的依据包 ready', () => {
    const pack = createEvidencePack({
      sourceImage: 'refs/a.jpg',
      calibration,
      depthImage: 'renders/depth/a_depth.png',
      supplementaryViews: [{ path: 'refs/b.png', view: 'back', consistency: 'consistent' }]
    })
    const r = evidenceReadiness(pack)
    expect(r.ready).toBe(true)
    expect(r.blockers).toEqual([])
    expect(hardBasisViews(pack)).toHaveLength(1)
  })

  test('两点透视定标（无盒体估计）不误告进深未知', () => {
    const pack = createEvidencePack({
      sourceImage: 'refs/a.jpg',
      calibration: {
        knownDimensions: [{ label: '层高', mm: 3600 }],
        twoPoint: {
          mode: 'closed-form',
          f35Mm: 18,
          positionMm: [-3381, -7251, 1600],
          forward: [0.42, 0.91, 0],
          up: [0, 0, 1],
          scaleMmPerPx: 8,
          assumptions: ['焦距由两灭点闭式解出']
        }
      },
      depthImage: 'renders/depth/a_depth.png'
    })
    const r = evidenceReadiness(pack)
    expect(r.warnings.every((w) => !w.includes('进深'))).toBe(true)
  })

  test('缺定标是 blocker', () => {
    const pack = createEvidencePack({ sourceImage: 'refs/a.jpg', depthSkippedReason: '未配置' })
    const r = evidenceReadiness(pack)
    expect(r.ready).toBe(false)
    expect(r.blockers.some((b) => b.includes('定标'))).toBe(true)
  })

  test('深度缺席且没写跳过原因是 blocker；写了则放行', () => {
    const noReason = createEvidencePack({ sourceImage: 'refs/a.jpg', calibration })
    expect(evidenceReadiness(noReason).ready).toBe(false)
    const withReason = createEvidencePack({
      sourceImage: 'refs/a.jpg',
      calibration,
      depthSkippedReason: '未配置深度通道'
    })
    expect(evidenceReadiness(withReason).ready).toBe(true)
  })

  test('suspect 补图只警告、不作硬依据', () => {
    const pack = createEvidencePack({
      sourceImage: 'refs/a.jpg',
      calibration,
      depthImage: 'renders/depth/a_depth.png',
      supplementaryViews: [
        { path: 'refs/s.png', view: 'side', consistency: 'suspect', note: '开间数对不上' },
        { path: 'refs/u.png', view: 'top', consistency: 'unchecked' }
      ]
    })
    const r = evidenceReadiness(pack)
    expect(r.ready).toBe(true)
    expect(r.warnings).toHaveLength(2)
    expect(hardBasisViews(pack)).toHaveLength(0)
  })

  test('定标没有锚点尺寸是 blocker', () => {
    const pack = createEvidencePack({
      sourceImage: 'refs/a.jpg',
      calibration: { knownDimensions: [] },
      depthImage: 'renders/depth/a_depth.png'
    })
    expect(evidenceReadiness(pack).ready).toBe(false)
  })
})
