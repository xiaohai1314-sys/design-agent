import React from 'react'
import {
  addColumn,
  addOpening,
  addRoom,
  addWall,
  clone,
  dist,
  isOrtho,
  moveRoofRidgeEnd,
  moveRoofVertex,
  moveWallEnd,
  projectOnWall,
  roundPt,
  setRoofOutline,
  setRoofRidge,
  snapPoint,
  sub,
  tempId,
  translateSiteItem,
  translateWall,
  wallLength,
  type PlanDoc,
  type Pt,
  type Selection
} from './planReviewModel'
import type { Drag, RoofDraw, SideTab, SiteDraw, Tool, View } from './planReviewShared'

export interface PlanPointerHandlers {
  beginDrag: (e: React.PointerEvent, drag: Drag) => void
  onBackgroundDown: (e: React.PointerEvent<SVGSVGElement>) => void
  onMove: (e: React.PointerEvent<SVGSVGElement>) => void
  onUp: (e: React.PointerEvent<SVGSVGElement>) => void
  onWallDown: (e: React.PointerEvent, wallId: string) => void
  onPick: (e: React.PointerEvent, next: Selection, drag?: Drag) => void
}

interface UsePlanPointerHandlersParams {
  doc: PlanDoc | null
  setDoc: React.Dispatch<React.SetStateAction<PlanDoc | null>>
  px: number
  toPlan: (clientX: number, clientY: number) => Pt
  siteDraw: SiteDraw | null
  setSiteDraw: React.Dispatch<React.SetStateAction<SiteDraw | null>>
  roofDraw: RoofDraw | null
  setRoofDraw: React.Dispatch<React.SetStateAction<RoofDraw | null>>
  tool: Tool
  wallStart: Pt | null
  setWallStart: React.Dispatch<React.SetStateAction<Pt | null>>
  newWallThickness: number
  commit: (next: PlanDoc, prev?: PlanDoc) => void
  updateDoc: (mutate: (draft: PlanDoc) => void) => void
  setToast: React.Dispatch<React.SetStateAction<string | null>>
  setSel: React.Dispatch<React.SetStateAction<Selection | null>>
  setTab: React.Dispatch<React.SetStateAction<SideTab>>
  setTool: React.Dispatch<React.SetStateAction<Tool>>
  view: View
  setView: React.Dispatch<React.SetStateAction<View>>
  dragRef: { current: Drag | null }
  dragStartRef: { current: { client: Pt; moved: boolean } | null }
  svgRef: { current: SVGSVGElement | null }
  setCursor: React.Dispatch<React.SetStateAction<Pt | null>>
  setSnapHint: React.Dispatch<React.SetStateAction<string | undefined>>
}

export function usePlanPointerHandlers({
  doc,
  setDoc,
  px,
  toPlan,
  siteDraw,
  setSiteDraw,
  roofDraw,
  setRoofDraw,
  tool,
  wallStart,
  setWallStart,
  newWallThickness,
  commit,
  updateDoc,
  setToast,
  setSel,
  setTab,
  setTool,
  view,
  setView,
  dragRef,
  dragStartRef,
  svgRef,
  setCursor,
  setSnapHint
}: UsePlanPointerHandlersParams): PlanPointerHandlers {
  const beginDrag = (e: React.PointerEvent, drag: Drag): void => {
    dragRef.current = drag
    dragStartRef.current = { client: [e.clientX, e.clientY], moved: drag.kind === 'pan' }
    svgRef.current?.setPointerCapture(e.pointerId)
  }

  const onBackgroundDown = (e: React.PointerEvent<SVGSVGElement>): void => {
    if (!doc) return
    const p = toPlan(e.clientX, e.clientY)
    const tol = 10 * px
    // 室外场地绘制（对角两点画矩形台阶/雨篷/壁柱，折线画坡道）
    if (siteDraw && e.button === 0) {
      const anchor = siteDraw.points[siteDraw.points.length - 1]
      const snapped = snapPoint(p, doc, { anchor, ortho: siteDraw.kind === 'ramp', tol }).point
      if (siteDraw.kind === 'ramp') {
        if (siteDraw.points.length > 0 && dist(snapped, anchor) < 150) return
        setSiteDraw({ ...siteDraw, points: [...siteDraw.points, snapped] })
        return
      }
      if (siteDraw.points.length === 0) {
        setSiteDraw({ ...siteDraw, points: [snapped] })
        return
      }
      const p0 = siteDraw.points[0]
      if (Math.abs(snapped[0] - p0[0]) < 150 || Math.abs(snapped[1] - p0[1]) < 150) return
      const [x0, x1] = [Math.min(p0[0], snapped[0]), Math.max(p0[0], snapped[0])]
      const [y0, y1] = [Math.min(p0[1], snapped[1]), Math.max(p0[1], snapped[1])]
      const box: Pt[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
      const gz = doc.site?.ground_elevation && doc.site.ground_elevation < -20 ? doc.site.ground_elevation : -450
      if (siteDraw.kind === 'step') {
        const id = tempId('ST')
        const dvec: [number, number] = Math.abs(snapped[1] - p0[1]) >= Math.abs(snapped[0] - p0[0]) ? [0, snapped[1] >= p0[1] ? 1 : -1] : [snapped[0] >= p0[0] ? 1 : -1, 0]
        updateDoc((d) => {
          d.site = d.site ?? {}
          d.site.steps = [...(d.site.steps ?? []), { id, kind: 'straight', box, direction: dvec, count: 3, z_top: -20, z_bottom: gz, manual: true }]
        })
        setSel({ kind: 'site-step', id })
      } else if (siteDraw.kind === 'canopy') {
        const id = tempId('CP')
        updateDoc((d) => {
          d.site = d.site ?? {}
          d.site.canopies = [...(d.site.canopies ?? []), { id, polygon: box, z: 2700, thickness: 150, fascia: 220, manual: true }]
        })
        setSel({ kind: 'site-canopy', id })
      } else {
        const id = tempId('TR')
        updateDoc((d) => {
          d.site = d.site ?? {}
          d.site.trims = [...(d.site.trims ?? []), { id, kind: 'pilaster', polygon: box, z0: gz, z1: doc.storey?.height ?? 2800, manual: true }]
        })
        setSel({ kind: 'site-trim', id })
      }
      setSiteDraw(null)
      setTab('props')
      return
    }
    // 屋顶绘制要排在平移前面：画屋顶时工具是「选择」，左键不然会被当成拖动画布
    if (roofDraw && e.button === 0) {
      // 屋顶绘制不强制横平竖直（坡屋顶常有斜翼），但吸墙端点和墙线，方便照着建筑外轮廓描
      const anchor = roofDraw.points[roofDraw.points.length - 1]
      const snapped = snapPoint(p, doc, { anchor, ortho: false, tol }).point
      if (roofDraw.kind === 'ridge') {
        if (roofDraw.points.length === 0) {
          setRoofDraw({ ...roofDraw, points: [snapped] })
          return
        }
        if (dist(snapped, roofDraw.points[0]) < 100) return
        commit(setRoofRidge(doc, roofDraw.id, [roofDraw.points[0], snapped]))
        setRoofDraw(null)
        setToast('屋脊画好了')
        return
      }
      if (roofDraw.points.length >= 3 && dist(snapped, roofDraw.points[0]) <= Math.max(tol * 2, 200)) {
        commit(setRoofOutline(doc, roofDraw.id, roofDraw.points))
        setRoofDraw(null)
        setToast(`檐口轮廓 ${roofDraw.points.length} 点`)
        return
      }
      if (roofDraw.points.length > 0 && dist(snapped, anchor) < 100) return
      setRoofDraw({ ...roofDraw, points: [...roofDraw.points, snapped] })
      return
    }
    if (e.button === 1 || e.button === 2 || (tool === 'select' && e.button === 0)) {
      if (tool === 'select' && e.button === 0) setSel(null)
      beginDrag(e, { kind: 'pan', startClient: [e.clientX, e.clientY], startView: view })
      return
    }
    if (e.button !== 0) return
    if (tool === 'wall') {
      const snapped = snapPoint(p, doc, { anchor: wallStart ?? undefined, ortho: true, tol }).point
      if (!wallStart) {
        setWallStart(snapped)
        return
      }
      if (dist(snapped, wallStart) < 100) return
      const res = addWall(doc, wallStart, snapped, newWallThickness)
      commit(res.doc)
      setSel({ kind: 'wall', id: res.id })
      setWallStart(snapped) // 连续画：上一段终点是下一段起点，Esc 结束
      return
    }
    if (tool === 'column') {
      const c = (doc.columns ?? [])[0]
      const snapped = snapPoint(p, doc, { tol }).point
      const res = addColumn(doc, snapped, c?.width ?? 600, c?.depth ?? 600)
      commit(res.doc)
      setSel({ kind: 'column', id: res.id })
      setTab('props')
      return
    }
    if (tool === 'room') {
      const res = addRoom(doc, roundPt(p), '新房间')
      commit(res.doc)
      setSel({ kind: 'room', id: res.id })
      setTab('props')
      setTool('select')
      return
    }
    if (tool === 'door' || tool === 'window') {
      setToast('点在墙上加门窗')
    }
  }

  const onMove = (e: React.PointerEvent<SVGSVGElement>): void => {
    if (!doc) return
    const p = toPlan(e.clientX, e.clientY)
    const tol = 10 * px
    const drag = dragRef.current
    if (!drag) {
      if (roofDraw) {
        const anchor = roofDraw.points[roofDraw.points.length - 1]
        const s = snapPoint(p, doc, { anchor, ortho: false, tol })
        setCursor(s.point)
        setSnapHint(s.hint)
      } else if (tool === 'wall') {
        const s = snapPoint(p, doc, { anchor: wallStart ?? undefined, ortho: true, tol })
        setCursor(s.point)
        setSnapHint(s.hint)
      } else {
        setCursor(p)
      }
      return
    }
    const start = dragStartRef.current
    if (start && !start.moved) {
      if (Math.hypot(e.clientX - start.client[0], e.clientY - start.client[1]) < 4) return
      start.moved = true
    }
    switch (drag.kind) {
      case 'pan': {
        const k = px
        setView({
          ...drag.startView,
          x: drag.startView.x - (e.clientX - drag.startClient[0]) * k,
          y: drag.startView.y - (e.clientY - drag.startClient[1]) * k
        })
        break
      }
      case 'wall-end': {
        const w = drag.base.walls.find((x) => x.id === drag.id)
        if (!w) break
        const anchor = drag.end === 'start' ? w.end : w.start
        const s = snapPoint(p, drag.base, { anchor, ortho: isOrtho(w), tol, excludeWall: w.id, excludeEnd: drag.end })
        setSnapHint(s.hint)
        if (dist(s.point, anchor) >= 100) setDoc(moveWallEnd(drag.base, drag.id, drag.end, s.point))
        break
      }
      case 'wall-move': {
        const delta = sub(p, drag.grab)
        setDoc(translateWall(drag.base, drag.id, [Math.round(delta[0] / 10) * 10, Math.round(delta[1] / 10) * 10]))
        break
      }
      case 'opening': {
        const o = drag.base.openings.find((x) => x.id === drag.id)
        const w = o && drag.base.walls.find((x) => x.id === o.wall)
        if (!o || !w) break
        const t = projectOnWall(p, w).t - drag.grabT
        const offset = Math.round(Math.min(Math.max(0, t), wallLength(w) - o.width) / 10) * 10
        const next = clone(drag.base)
        const target = next.openings.find((x) => x.id === drag.id)
        if (target) {
          target.offset = Math.max(0, offset)
          target.manual = true
        }
        setDoc(next)
        break
      }
      case 'column': {
        const next = clone(drag.base)
        const c = (next.columns ?? []).find((x) => x.id === drag.id)
        const orig = (drag.base.columns ?? []).find((x) => x.id === drag.id)
        if (c && orig) {
          const d = sub(p, drag.grab)
          c.center = [Math.round((orig.center[0] + d[0]) / 10) * 10, Math.round((orig.center[1] + d[1]) / 10) * 10]
          c.manual = true
        }
        setDoc(next)
        break
      }
      case 'room-seed': {
        const next = clone(drag.base)
        const r = next.rooms.find((x) => x.id === drag.id)
        if (r) {
          r.seed = roundPt(p)
          r.manual = true
        }
        setDoc(next)
        break
      }
      case 'room-vertex': {
        const next = clone(drag.base)
        const r = next.rooms.find((x) => x.id === drag.id)
        if (r) {
          const poly = r.polygon
          const prev = poly[(drag.index - 1 + poly.length) % poly.length]
          const nxt = poly[(drag.index + 1) % poly.length]
          // 顶点吸到相邻顶点的横 / 纵坐标，保持轮廓横平竖直
          let q: Pt = [Math.round(p[0] / 10) * 10, Math.round(p[1] / 10) * 10]
          for (const n of [prev, nxt]) {
            if (Math.abs(q[0] - n[0]) <= tol) q = [n[0], q[1]]
            if (Math.abs(q[1] - n[1]) <= tol) q = [q[0], n[1]]
          }
          poly[drag.index] = q
          r.manual_polygon = true
          r.manual = true
        }
        setDoc(next)
        break
      }
      case 'roof-vertex': {
        const s = snapPoint(p, drag.base, { tol })
        setSnapHint(s.hint)
        setDoc(moveRoofVertex(drag.base, drag.id, drag.index, s.point))
        break
      }
      case 'roof-ridge': {
        const s = snapPoint(p, drag.base, { tol })
        setSnapHint(s.hint)
        setDoc(moveRoofRidgeEnd(drag.base, drag.id, drag.end, s.point))
        break
      }
      case 'site-step':
      case 'site-ramp':
      case 'site-canopy':
      case 'site-trim': {
        setDoc(translateSiteItem(drag.base, drag.kind, drag.id, sub(p, drag.grab)))
        break
      }
    }
  }

  const onUp = (e: React.PointerEvent<SVGSVGElement>): void => {
    const drag = dragRef.current
    dragRef.current = null
    dragStartRef.current = null
    setSnapHint(undefined)
    try {
      svgRef.current?.releasePointerCapture(e.pointerId)
    } catch {
      // 指针没被捕获
    }
    if (!drag || drag.kind === 'pan' || !doc) return
    if (JSON.stringify(drag.base) !== JSON.stringify(doc)) commit(doc, drag.base)
  }

  const onWallDown = (e: React.PointerEvent, wallId: string): void => {
    if (!doc || e.button !== 0) return
    if (tool === 'wall' || roofDraw) return // 画墙 / 画屋顶时点在墙上也当作画图的点，交给背景处理
    e.stopPropagation()
    const p = toPlan(e.clientX, e.clientY)
    if (tool === 'door' || tool === 'window') {
      const w = doc.walls.find((x) => x.id === wallId)
      if (!w) return
      const res = addOpening(doc, wallId, projectOnWall(p, w).t, tool)
      if (res.error) {
        setToast(res.error)
        return
      }
      commit(res.doc)
      if (res.id) setSel({ kind: 'opening', id: res.id })
      setTab('props')
      return
    }
    if (tool !== 'select') return
    setSel({ kind: 'wall', id: wallId })
    setTab('props')
    beginDrag(e, { kind: 'wall-move', id: wallId, grab: p, base: doc })
  }

  const onPick = (e: React.PointerEvent, next: Selection, drag?: Drag): void => {
    if (!doc || e.button !== 0) return
    if (tool === 'wall' || roofDraw) return
    if (tool !== 'select') {
      if (next.kind === 'opening' && (tool === 'door' || tool === 'window')) setToast('这里已经有洞口了')
      return
    }
    e.stopPropagation()
    setSel(next)
    setTab('props')
    if (drag) beginDrag(e, drag)
  }

  return { beginDrag, onBackgroundDown, onMove, onUp, onWallDown, onPick }
}
