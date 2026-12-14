import React from 'react'
import { LoaderCircle, Search } from 'lucide-react'
import clsx from 'clsx'
import type { Object3D } from 'three'
import { formatMeasureDistance, type MeasureUnit } from './modelViewerScene'
import type { TreeNodeItem } from './modelViewerTypes'

interface ModelViewerOverlaysProps {
  sceneLoading: boolean
  annotateMode: boolean
  measureMode: boolean
  measurePts: Array<[number, number, number]>
  setMeasurePts: React.Dispatch<React.SetStateAction<Array<[number, number, number]>>>
  measureUnit: MeasureUnit
  setMeasureUnit: React.Dispatch<React.SetStateAction<MeasureUnit>>
  measureSourceUnit: MeasureUnit
  setMeasureSourceUnit: React.Dispatch<React.SetStateAction<MeasureUnit>>
  stats: { meshes: number; triangles: number; size: [number, number, number] } | null
  clipEnabled: boolean
  clipAxis: 'x' | 'y' | 'z'
  setClipAxis: React.Dispatch<React.SetStateAction<'x' | 'y' | 'z'>>
  clipOffset: number
  setClipOffset: React.Dispatch<React.SetStateAction<number>>
  clipFlip: boolean
  setClipFlip: React.Dispatch<React.SetStateAction<boolean>>
  infoOpen: boolean
  treeOpen: boolean
  groupedTree: {
    total: number
    shown: number
    entries: Array<[string, TreeNodeItem[]]>
  }
  sceneObjectsMapRef: { current: Map<string, Object3D> }
  setTreeNodes: React.Dispatch<React.SetStateAction<TreeNodeItem[]>>
  renderDirtyRef: { current: boolean }
  treeSearch: string
  setTreeSearch: React.Dispatch<React.SetStateAction<string>>
  selectedUuid: string | null
  setSelectedUuid: React.Dispatch<React.SetStateAction<string | null>>
  focusObjRef: { current: ((uuid: string) => void) | null }
  pendingPin: { objectName: string; point: [number, number, number] } | null
  setPendingPin: React.Dispatch<
    React.SetStateAction<{ objectName: string; point: [number, number, number] } | null>
  >
  pinNote: string
  setPinNote: React.Dispatch<React.SetStateAction<string>>
  confirmPinAnnotation: () => void
}

export const ModelViewerOverlays: React.FC<ModelViewerOverlaysProps> = ({
  sceneLoading,
  annotateMode,
  measureMode,
  measurePts,
  setMeasurePts,
  measureUnit,
  setMeasureUnit,
  measureSourceUnit,
  setMeasureSourceUnit,
  stats,
  clipEnabled,
  clipAxis,
  setClipAxis,
  clipOffset,
  setClipOffset,
  clipFlip,
  setClipFlip,
  infoOpen,
  treeOpen,
  groupedTree,
  sceneObjectsMapRef,
  setTreeNodes,
  renderDirtyRef,
  treeSearch,
  setTreeSearch,
  selectedUuid,
  setSelectedUuid,
  focusObjRef,
  pendingPin,
  setPendingPin,
  pinNote,
  setPinNote,
  confirmPinAnnotation
}) => (
  <>
        {sceneLoading && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 bg-[#181a1f]/70 text-xs text-zinc-300 pointer-events-none">
            <LoaderCircle className="w-4 h-4 animate-spin text-brand" />
            <span>正在加载网格并构建场景…</span>
          </div>
        )}

        {annotateMode && !pendingPin && (
          <div className="absolute left-2.5 top-2.5 px-2.5 py-1 rounded-lg bg-brand/90 text-white text-[11px] pointer-events-none">
            请直接点击三维模型表面添加批注点
          </div>
        )}

        {measureMode && (
          <div className="absolute left-2.5 top-2.5 rounded-lg bg-zinc-900/95 border border-orange-500/60 px-2.5 py-1.5 text-[11px] text-orange-200 flex items-center gap-2">
            {measurePts.length === 0 ? (
              <span>在模型表面依次点击两个点进行测距</span>
            ) : measurePts.length === 1 ? (
              <span>已选第 1 点，请点击第 2 点</span>
            ) : (
              <>
                <span className="font-semibold text-orange-400">
                  直线距离：{formatMeasureDistance(Math.hypot(measurePts[1][0] - measurePts[0][0], measurePts[1][1] - measurePts[0][1], measurePts[1][2] - measurePts[0][2]), measureUnit, stats ? Math.max(...stats.size) : undefined, measureSourceUnit)}
                </span>
                <button
                  type="button"
                  onClick={() => setMeasurePts([])}
                  className="text-[10px] underline text-zinc-300 cursor-pointer"
                >
                  重测
                </button>
              </>
            )}
            <select
              value={measureUnit}
              onChange={(e) => setMeasureUnit(e.target.value as MeasureUnit)}
              className="bg-zinc-800 border border-zinc-700 rounded px-1 py-0.5 text-[10px] text-zinc-200 outline-none"
            >
              <option value="auto">自动</option>
              <option value="m">m</option>
              <option value="mm">mm</option>
            </select>
            <select
              value={measureSourceUnit}
              onChange={(e) => setMeasureSourceUnit(e.target.value as MeasureUnit)}
              title="模型源单位：GLB 无单位元数据，自动=按包围盒猜；米制大模型被误判时手动指定"
              className="bg-zinc-800 border border-zinc-700 rounded px-1 py-0.5 text-[10px] text-zinc-200 outline-none"
            >
              <option value="auto">源单位 自动</option>
              <option value="m">源 米</option>
              <option value="mm">源 毫米</option>
            </select>
          </div>
        )}

        {clipEnabled && (
          <div className="absolute left-2.5 bottom-2.5 rounded-xl bg-zinc-900/95 border border-amber-500/50 px-3 py-2 text-[11px] text-zinc-200 shadow-lg flex items-center gap-2">
            <span className="text-amber-400 font-semibold">剖切轴</span>
            {(['x', 'y', 'z'] as const).map((ax) => (
              <button
                key={ax}
                type="button"
                onClick={() => setClipAxis(ax)}
                className={clsx('px-1.5 py-0.5 rounded uppercase font-mono cursor-pointer', clipAxis === ax ? 'bg-amber-600 text-white' : 'bg-zinc-800 text-zinc-400')}
              >
                {ax}
              </button>
            ))}
            <input
              type="range"
              min={-1}
              max={1}
              step={0.02}
              value={clipOffset}
              onChange={(e) => setClipOffset(Number(e.target.value))}
              className="w-24 accent-amber-500"
            />
            <button
              type="button"
              onClick={() => setClipFlip(!clipFlip)}
              className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] cursor-pointer"
            >
              翻转
            </button>
          </div>
        )}

        {infoOpen && stats && (
          <div
            className={clsx(
              'absolute left-2.5 rounded-xl bg-zinc-900/95 border border-zinc-700 p-2.5 text-[11px] text-zinc-200 space-y-1 shadow-lg',
              clipEnabled ? 'bottom-14' : 'bottom-2.5'
            )}
          >
            <div>构件数量：{stats.meshes}</div>
            <div>三角面数：{stats.triangles.toLocaleString()}</div>
            <div className="font-mono text-[10px] text-zinc-400">
              尺寸：{stats.size[0]} × {stats.size[1]} × {stats.size[2]}
            </div>
          </div>
        )}

        {treeOpen && (
          <div className="absolute right-2 top-2 bottom-2 w-60 rounded-xl bg-zinc-900/95 border border-zinc-700 p-2 flex flex-col shadow-xl">
            <div className="flex items-center justify-between text-[11px] font-semibold text-zinc-300 pb-1.5 mb-1.5 border-b border-zinc-800">
              <span>
                模型构件 ({groupedTree.total}
                {groupedTree.total > groupedTree.shown ? ` · 显示前 ${groupedTree.shown}` : ''})
              </span>
              <button
                type="button"
                onClick={() => {
                  for (const obj of sceneObjectsMapRef.current.values()) obj.visible = true
                  setTreeNodes((prev) => prev.map((x) => ({ ...x, visible: true })))
                  renderDirtyRef.current = true
                }}
                className="text-[10px] text-teal-400 hover:underline font-normal cursor-pointer"
              >
                全部显示
              </button>
            </div>
            <div className="relative mb-1.5">
              <Search className="w-3 h-3 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={treeSearch}
                onChange={(e) => setTreeSearch(e.target.value)}
                placeholder="搜索构件或图层…"
                className="w-full pl-6 pr-2 py-1 rounded bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-teal-400"
              />
            </div>
            <div className="flex-1 overflow-y-auto space-y-2">
              {groupedTree.entries.map(([layer, list]) => (
                <div key={layer} className="space-y-0.5">
                  <div className="px-1 text-[10px] font-medium text-zinc-400 truncate">{layer} ({list.length})</div>
                  {list.map((n) => (
                    <div
                      key={n.uuid}
                      onClick={() => setSelectedUuid(n.uuid)}
                      className={clsx(
                        'group flex items-center gap-1.5 px-1.5 py-1 rounded text-[11px] cursor-pointer',
                        selectedUuid === n.uuid
                          ? 'bg-teal-900/60 text-teal-200'
                          : 'text-zinc-200 hover:bg-zinc-800'
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={n.visible}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          const obj = sceneObjectsMapRef.current.get(n.uuid)
                          if (obj) obj.visible = e.target.checked
                          renderDirtyRef.current = true
                          setTreeNodes((prev) =>
                            prev.map((x) => (x.uuid === n.uuid ? { ...x, visible: e.target.checked } : x))
                          )
                        }}
                      />
                      <span
                        className="truncate flex-1"
                        onDoubleClick={() => focusObjRef.current?.(n.uuid)}
                      >
                        {n.name}
                      </span>
                      <button
                        type="button"
                        title="单独显示并聚焦"
                        onClick={(e) => {
                          e.stopPropagation()
                          for (const [uid, obj] of sceneObjectsMapRef.current.entries()) obj.visible = uid === n.uuid
                          setTreeNodes((prev) => prev.map((x) => ({ ...x, visible: x.uuid === n.uuid })))
                          setSelectedUuid(n.uuid)
                          focusObjRef.current?.(n.uuid)
                        }}
                        className="opacity-0 group-hover:opacity-100 text-[10px] text-teal-400 hover:underline cursor-pointer shrink-0"
                      >
                        聚焦
                      </button>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}

        {pendingPin && (
          <div className="absolute inset-x-3 bottom-3 rounded-xl bg-zinc-900/95 border border-teal-500/60 p-2.5 shadow-xl space-y-2">
            <div className="text-[11px] text-teal-300">
              构件「{pendingPin.objectName}」坐标 ({pendingPin.point.join(', ')})：
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                autoFocus
                value={pinNote}
                onChange={(e) => setPinNote(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') confirmPinAnnotation() }}
                placeholder="输入针对该构件的修改意见…"
                className="flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 border border-zinc-700 text-xs text-white outline-none focus:border-teal-400"
              />
              <button type="button" onClick={() => setPendingPin(null)} className="px-2 py-1.5 text-xs text-zinc-400 hover:text-white cursor-pointer">
                取消
              </button>
              <button type="button" onClick={confirmPinAnnotation} className="px-3 py-1.5 rounded-lg bg-brand text-white text-xs font-medium hover:bg-brand-hover cursor-pointer">
                确定
              </button>
            </div>
          </div>
        )}
  </>
)
