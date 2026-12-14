import React from 'react'
import { Search } from 'lucide-react'
import type { CadLayerInfo, CadPreviewResult } from '@shared/ipc'

interface CadLayerPanelProps {
  data: CadPreviewResult
  layerPanelOpen: boolean
  layerVis: Record<string, boolean>
  setLayerVis: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  layerSearch: string
  setLayerSearch: React.Dispatch<React.SetStateAction<string>>
}

export const CadLayerPanel: React.FC<CadLayerPanelProps> = ({
  data,
  layerPanelOpen,
  layerVis,
  setLayerVis,
  layerSearch,
  setLayerSearch
}) => {
  if (!layerPanelOpen || !data.layers) return null
  return (
          <div className="absolute right-2 top-2 bottom-2 w-56 rounded-xl bg-zinc-900/95 border border-zinc-700 p-2.5 flex flex-col shadow-xl">
            <div className="flex items-center justify-between pb-1.5 mb-1.5 border-b border-zinc-800 text-[11px] text-zinc-300">
              <span className="font-semibold">图层列表</span>
              <div className="flex gap-1.5 text-[10px]">
                <button
                  type="button"
                  onClick={() => {
                    const next: Record<string, boolean> = {}
                    for (const l of data.layers ?? []) next[l.name] = true
                    setLayerVis(next)
                  }}
                  className="text-teal-400 hover:underline cursor-pointer"
                >
                  全部显示
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next: Record<string, boolean> = {}
                    for (const l of data.layers ?? []) next[l.name] = false
                    setLayerVis(next)
                  }}
                  className="text-zinc-400 hover:underline cursor-pointer"
                >
                  全隐
                </button>
              </div>
            </div>
            <div className="relative mb-1.5">
              <Search className="w-3 h-3 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={layerSearch}
                onChange={(e) => setLayerSearch(e.target.value)}
                placeholder="搜索图层…"
                className="w-full pl-6 pr-2 py-1 rounded bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-teal-400"
              />
            </div>
            <div className="flex-1 overflow-y-auto space-y-1">
              {data.layers
                .filter((l: CadLayerInfo) =>
                  layerSearch.trim()
                    ? l.name.toLowerCase().includes(layerSearch.trim().toLowerCase())
                    : true
                )
                .map((l: CadLayerInfo) => (
                  <div
                    key={l.name}
                    className="group flex items-center gap-1.5 px-1.5 py-1 rounded hover:bg-zinc-800 text-[11px] text-zinc-200"
                  >
                    <label className="flex items-center gap-1.5 flex-1 min-w-0 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={layerVis[l.name] !== false}
                        onChange={(e) =>
                          setLayerVis((prev) => ({ ...prev, [l.name]: e.target.checked }))
                        }
                      />
                      <span
                        className="w-2.5 h-2.5 rounded-xs shrink-0"
                        style={{ backgroundColor: l.color }}
                      />
                      <span className="truncate flex-1" title={l.name}>
                        {l.name}
                      </span>
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        const next: Record<string, boolean> = {}
                        for (const item of data.layers ?? []) next[item.name] = item.name === l.name
                        setLayerVis(next)
                      }}
                      title="仅显示此图层"
                      className="opacity-0 group-hover:opacity-100 text-[10px] text-teal-400 hover:underline cursor-pointer shrink-0"
                    >
                      单显
                    </button>
                    <span className="text-[10px] text-zinc-500 tabular-nums">{l.entityCount}</span>
                  </div>
                ))}
            </div>
          </div>
  )
}
