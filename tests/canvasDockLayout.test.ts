import { describe, expect, it } from 'vitest'
import {
  DOCK_FALLBACK_HEIGHT,
  DOCK_FULL_MIN_WIDTH,
  DOCK_LIFT_GAP,
  DOCK_NO_NOTE_MIN_WIDTH,
  resolveDockOverflow,
  resolveMinimapLift
} from '../src/renderer/src/components/canvas/canvasDockLayout'

describe('resolveDockOverflow 工具坞窄窗收纳', () => {
  it('未测得宽度（0）按全量展开，不显示更多按钮', () => {
    expect(resolveDockOverflow(0)).toEqual({ showImport: true, showNote: true, showMore: false })
  })

  it('宽视口全量展开', () => {
    expect(resolveDockOverflow(1440)).toEqual({ showImport: true, showNote: true, showMore: false })
    expect(resolveDockOverflow(DOCK_FULL_MIN_WIDTH)).toEqual({
      showImport: true,
      showNote: true,
      showMore: false
    })
  })

  it('中等宽度先收纳备注，导入保留，更多按钮出现', () => {
    const state = resolveDockOverflow(DOCK_FULL_MIN_WIDTH - 1)
    expect(state).toEqual({ showImport: true, showNote: false, showMore: true })
    expect(resolveDockOverflow(DOCK_NO_NOTE_MIN_WIDTH)).toEqual(state)
  })

  it('窄视口备注与导入都收纳进更多', () => {
    expect(resolveDockOverflow(DOCK_NO_NOTE_MIN_WIDTH - 1)).toEqual({
      showImport: false,
      showNote: false,
      showMore: true
    })
    expect(resolveDockOverflow(360)).toEqual({ showImport: false, showNote: false, showMore: true })
  })

  it('收纳顺序恒定：备注先于导入被收起', () => {
    // 不存在「备注显示但导入被收」的状态
    for (const w of [0, 320, 500, 640, 687, 688, 700, 743, 744, 900, 1600]) {
      const s = resolveDockOverflow(w)
      if (!s.showImport) expect(s.showNote).toBe(false)
      expect(s.showMore).toBe(!s.showImport || !s.showNote)
    }
  })
})

describe('resolveMinimapLift 工具坞与小地图避让', () => {
  it('未测得宽度（视口或坞任一为 0）不避让', () => {
    expect(resolveMinimapLift({ viewportWidth: 0, dockWidth: 690, dockHeight: 40 })).toEqual({
      overlaps: false,
      lift: 0
    })
    expect(resolveMinimapLift({ viewportWidth: 900, dockWidth: 0, dockHeight: 40 })).toEqual({
      overlaps: false,
      lift: 0
    })
  })

  it('宽视口坞右缘够不到小地图，不上移', () => {
    // 坞右缘 =(1440+690)/2=1065，小地图左缘 =1440−12−168=1260
    expect(resolveMinimapLift({ viewportWidth: 1440, dockWidth: 690, dockHeight: 40 })).toEqual({
      overlaps: false,
      lift: 0
    })
    expect(resolveMinimapLift({ viewportWidth: 1080, dockWidth: 690, dockHeight: 40 })).toEqual({
      overlaps: false,
      lift: 0
    })
  })

  it('中等宽度（已知重叠带）上移 = 坞高 + 间隔', () => {
    // 坞右缘 =(900+690)/2=795 > 小地图左缘 900−180=720
    expect(resolveMinimapLift({ viewportWidth: 900, dockWidth: 690, dockHeight: 40 })).toEqual({
      overlaps: true,
      lift: 40 + DOCK_LIFT_GAP
    })
    // 坞更高时上移量随实测坞高走
    expect(resolveMinimapLift({ viewportWidth: 900, dockWidth: 690, dockHeight: 48 }).lift).toBe(
      48 + DOCK_LIFT_GAP
    )
  })

  it('坞右缘与小地图左缘相切时，净空要求仍判重叠', () => {
    // (1050+690)/2=870 与左缘 1050−180=870 相切，净空 8px 不满足
    expect(
      resolveMinimapLift({ viewportWidth: 1050, dockWidth: 690, dockHeight: 40 }).overlaps
    ).toBe(true)
  })

  it('收纳形态下按实测坞宽重算：仍重叠则上移，不重叠则不上移', () => {
    // 收纳后坞宽 540、视口 700：坞右缘 620 > 左缘 520，仍重叠
    expect(resolveMinimapLift({ viewportWidth: 700, dockWidth: 540, dockHeight: 40 })).toEqual({
      overlaps: true,
      lift: 40 + DOCK_LIFT_GAP
    })
    // 坞宽 500、视口 1000：坞右缘 750 + 净空 < 左缘 820，不重叠不多余上移
    expect(resolveMinimapLift({ viewportWidth: 1000, dockWidth: 500, dockHeight: 40 })).toEqual({
      overlaps: false,
      lift: 0
    })
  })

  it('坞高未测得时用兜底高度计算上移量', () => {
    expect(resolveMinimapLift({ viewportWidth: 900, dockWidth: 690, dockHeight: 0 }).lift).toBe(
      DOCK_FALLBACK_HEIGHT + DOCK_LIFT_GAP
    )
  })
})
