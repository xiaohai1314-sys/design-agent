import React from 'react'
import {
  Crosshair,
  Info,
  Layers,
  Maximize2,
  MousePointer,
  Ruler,
  Search,
  Shapes,
  SquarePen
} from 'lucide-react'
import clsx from 'clsx'
import type { CadEntity, CadPreviewResult } from '@shared/ipc'
import type { CadToolMode } from './cadViewerTypes'

interface CadToolbarProps {
  data: CadPreviewResult
  toolMode: CadToolMode
  setToolMode: React.Dispatch<React.SetStateAction<CadToolMode>>
  setMeasurePts: React.Dispatch<React.SetStateAction<Array<[number, number]>>>
  setAreaPts: React.Dispatch<React.SetStateAction<Array<[number, number]>>>
  setAreaClosed: React.Dispatch<React.SetStateAction<boolean>>
  snapEnabled: boolean
  setSnapEnabled: React.Dispatch<React.SetStateAction<boolean>>
  fitView: (bbox?: { minX: number; minY: number; maxX: number; maxY: number }) => void
  searchOpen: boolean
  setSearchOpen: React.Dispatch<React.SetStateAction<boolean>>
  layerPanelOpen: boolean
  setLayerPanelOpen: React.Dispatch<React.SetStateAction<boolean>>
  setInspectedEntity: React.Dispatch<React.SetStateAction<CadEntity | null>>
}

export const CadToolbar: React.FC<CadToolbarProps> = ({
  data,
  toolMode,
  setToolMode,
  setMeasurePts,
  setAreaPts,
  setAreaClosed,
  snapEnabled,
  setSnapEnabled,
  fitView,
  searchOpen,
  setSearchOpen,
  layerPanelOpen,
  setLayerPanelOpen,
  setInspectedEntity
}) => (
      <div className="flex items-center justify-between gap-1 px-2 py-1.5 rounded-xl bg-zinc-900 text-zinc-200 text-[11px]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setToolMode('pan')}
            className={clsx(
              'inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer',
              toolMode === 'pan' ? 'bg-brand text-white' : 'hover:bg-zinc-800'
            )}
          >
            <MousePointer className="w-3.5 h-3.5" />
            <span>漫游</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setToolMode('measure')
              setMeasurePts([])
            }}
            className={clsx(
              'inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer',
              toolMode === 'measure' ? 'bg-orange-600 text-white' : 'hover:bg-zinc-800'
            )}
          >
            <Ruler className="w-3.5 h-3.5" />
            <span>量尺</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setToolMode('area')
              setAreaPts([])
              setAreaClosed(false)
            }}
            title="逐点拾取围合区域，双击闭合"
            className={clsx(
              'inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer',
              toolMode === 'area' ? 'bg-emerald-600 text-white' : 'hover:bg-zinc-800'
            )}
          >
            <Shapes className="w-3.5 h-3.5" />
            <span>面积</span>
          </button>
          <button
            type="button"
            onClick={() => setToolMode('annotate')}
            className={clsx(
              'inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer',
              toolMode === 'annotate' ? 'bg-brand text-white' : 'hover:bg-zinc-800'
            )}
          >
            <SquarePen className="w-3.5 h-3.5" />
            <span>框选批注</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setToolMode(toolMode === 'inspect' ? 'pan' : 'inspect')
              setInspectedEntity(null)
            }}
            title="点击图纸对象查看图层与几何属性"
            className={clsx(
              'inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer',
              toolMode === 'inspect' ? 'bg-indigo-600 text-white' : 'hover:bg-zinc-800'
            )}
          >
            <Info className="w-3.5 h-3.5" />
            <span>属性</span>
          </button>
          <button
            type="button"
            onClick={() => setSnapEnabled(!snapEnabled)}
            title="端点/中点/圆心自动捕捉"
            className={clsx(
              'inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer',
              snapEnabled ? 'text-emerald-400 bg-zinc-800' : 'text-zinc-500 hover:bg-zinc-800'
            )}
          >
            <Crosshair className="w-3.5 h-3.5" />
            <span>捕捉</span>
          </button>
        </div>

        <div className="flex items-center gap-1">
          {data.frames && data.frames.length > 0 && (
            <select
              value=""
              onChange={(e) => {
                const frame = data.frames?.[Number(e.target.value)]
                if (frame) fitView(frame)
              }}
              title="跳转到识别到的图幅"
              className="bg-zinc-800 border border-zinc-700 rounded-md px-1.5 py-1 text-[11px] text-zinc-200 cursor-pointer"
            >
              <option value="" disabled>
                图幅 ({data.frames.length})
              </option>
              {data.frames.map((f, idx) => (
                <option key={`${f.name}-${idx}`} value={idx}>
                  {f.name} #{idx + 1}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setSearchOpen(!searchOpen)}
            title="搜索图纸文字并定位"
            className={clsx(
              'p-1 rounded-md cursor-pointer',
              searchOpen ? 'bg-zinc-700 text-white' : 'hover:bg-zinc-800'
            )}
          >
            <Search className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setLayerPanelOpen(!layerPanelOpen)}
            className={clsx(
              'inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer',
              layerPanelOpen ? 'bg-zinc-700 text-white' : 'hover:bg-zinc-800'
            )}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>图层 ({data.layers?.length ?? 0})</span>
          </button>
          <button
            type="button"
            onClick={() => fitView()}
            title="全图居中"
            className="p-1 rounded-md hover:bg-zinc-800 cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
)
