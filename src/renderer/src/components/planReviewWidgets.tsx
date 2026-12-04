import React, { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { clearRoofDerived, type PlanDoc, type POpening, type PRoof } from './planReviewModel'

// ---------------------------------------------------------------------------
// 属性面板小部件与改值工具（自 PlanReviewModal.tsx 原样外移，P1-2）
// ---------------------------------------------------------------------------

export const PropBlock: React.FC<{ title: string; onDelete: () => void; children: React.ReactNode }> = ({ title, onDelete, children }) => (
  <div className="space-y-2">
    <div className="flex items-center justify-between">
      <div className="font-semibold text-ink">{title}</div>
      <button type="button" onClick={onDelete} className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-rose-600 hover:bg-rose-50 cursor-pointer">
        <Trash2 className="w-3 h-3" />
        删除
      </button>
    </div>
    {children}
  </div>
)

/** 数值框：失焦或回车才提交，打字过程中不进历史 */
export const NumRow: React.FC<{ label: string; value: number; onChange: (v: number) => void }> = ({ label, value, onChange }) => {
  const [text, setText] = useState(String(Math.round(value)))
  useEffect(() => setText(String(Math.round(value))), [value])
  const submit = (): void => {
    const v = Number(text)
    if (Number.isFinite(v) && Math.round(v) !== Math.round(value)) onChange(Math.round(v))
    else setText(String(Math.round(value)))
  }
  return (
    <label className="flex items-center justify-between gap-2">
      <span>{label}</span>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={submit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        }}
        className="w-24 px-1.5 py-0.5 rounded border border-line-strong text-right"
      />
    </label>
  )
}

export const TextRow: React.FC<{ label: string; value: string; onChange: (v: string) => void }> = ({ label, value, onChange }) => {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return (
    <label className="flex items-center justify-between gap-2">
      <span>{label}</span>
      <input
        value={text}
        autoFocus={value === '新房间'}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text.trim() && text.trim() !== value && onChange(text.trim())}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        }}
        className="w-36 px-1.5 py-0.5 rounded border border-line-strong"
      />
    </label>
  )
}

export function mutWall(doc: PlanDoc, id: string, fn: (w: PlanDoc['walls'][number]) => void): void {
  const w = doc.walls.find((x) => x.id === id)
  if (w) {
    fn(w)
    w.manual = true
  }
}

export function mutOpening(doc: PlanDoc, id: string, fn: (o: POpening) => void): void {
  const o = doc.openings.find((x) => x.id === id)
  if (o) {
    fn(o)
    o.manual = true
  }
}

export function mutColumn(doc: PlanDoc, id: string, fn: (c: NonNullable<PlanDoc['columns']>[number]) => void): void {
  const c = (doc.columns ?? []).find((x) => x.id === id)
  if (c) {
    fn(c)
    c.manual = true
  }
}

export function mutRoom(doc: PlanDoc, id: string, fn: (r: PlanDoc['rooms'][number]) => void): void {
  const r = doc.rooms.find((x) => x.id === id)
  if (r) {
    fn(r)
    r.manual = true
  }
}

export function mutStair(doc: PlanDoc, id: string, fn: (s: NonNullable<PlanDoc['stairs']>[number]) => void): void {
  const s = (doc.stairs ?? []).find((x) => x.id === id)
  if (s) {
    fn(s)
    s.manual = true
  }
}

export function mutRailing(doc: PlanDoc, id: string, fn: (r: NonNullable<PlanDoc['railings']>[number]) => void): void {
  const r = (doc.railings ?? []).find((x) => x.id === id)
  if (r) fn(r)
}

/** 改了形式 / 坡度 / 挑檐，上次算出来的坡面就作废了，一起清掉 */
export function mutRoof(doc: PlanDoc, id: string, fn: (b: PRoof) => void): void {
  const b = (doc.roofs ?? []).find((x) => x.id === id)
  if (b) {
    fn(b)
    b.manual = true
    clearRoofDerived(b)
  }
}
