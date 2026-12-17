import React from 'react'
import {
  Box,
  Camera,
  Grid3X3,
  Info,
  ListTree,
  MapPinPlus,
  RotateCcw,
  Ruler,
  Scissors,
  SunMedium
} from 'lucide-react'
import clsx from 'clsx'
import type { AgentAttachment } from '@shared/protocol'
import { MODEL_VIEW_PRESETS, type ModelViewPreset } from './modelViewerScene'

interface ModelViewerToolbarProps {
  annotateMode: boolean
  setAnnotateMode: React.Dispatch<React.SetStateAction<boolean>>
  measureMode: boolean
  setMeasureMode: React.Dispatch<React.SetStateAction<boolean>>
  setMeasurePts: React.Dispatch<React.SetStateAction<Array<[number, number, number]>>>
  clipEnabled: boolean
  setClipEnabled: React.Dispatch<React.SetStateAction<boolean>>
  wireframe: boolean
  setWireframe: React.Dispatch<React.SetStateAction<boolean>>
  iblEnabled: boolean
  setIblEnabled: React.Dispatch<React.SetStateAction<boolean>>
  showGrid: boolean
  setShowGrid: React.Dispatch<React.SetStateAction<boolean>>
  orthoMode: boolean
  setOrthoMode: React.Dispatch<React.SetStateAction<boolean>>
  onAttachScreenshot?: (att: AgentAttachment) => void
  capturingShot: boolean
  captureToChat: () => Promise<void>
  resetCamRef: { current: ((preset?: ModelViewPreset) => void) | null }
  treeOpen: boolean
  setTreeOpen: React.Dispatch<React.SetStateAction<boolean>>
  infoOpen: boolean
  setInfoOpen: React.Dispatch<React.SetStateAction<boolean>>
}

export const ModelViewerToolbar: React.FC<ModelViewerToolbarProps> = ({
  annotateMode,
  setAnnotateMode,
  measureMode,
  setMeasureMode,
  setMeasurePts,
  clipEnabled,
  setClipEnabled,
  wireframe,
  setWireframe,
  iblEnabled,
  setIblEnabled,
  showGrid,
  setShowGrid,
  orthoMode,
  setOrthoMode,
  onAttachScreenshot,
  capturingShot,
  captureToChat,
  resetCamRef,
  treeOpen,
  setTreeOpen,
  infoOpen,
  setInfoOpen
}) => (
      <div className="flex flex-wrap items-center justify-between gap-1 px-2 py-1.5 rounded-xl bg-zinc-900 text-zinc-200 text-[11px]">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => { setMeasureMode(false); setAnnotateMode(!annotateMode) }}
            className={clsx('inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer', annotateMode ? 'bg-brand text-white' : 'hover:bg-zinc-800')}
          >
            <MapPinPlus className="w-3.5 h-3.5" />
            <span>批注</span>
          </button>
          <button
            type="button"
            onClick={() => { setAnnotateMode(false); setMeasureMode(!measureMode); setMeasurePts([]) }}
            className={clsx('inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer', measureMode ? 'bg-orange-600 text-white' : 'hover:bg-zinc-800')}
          >
            <Ruler className="w-3.5 h-3.5" />
            <span>测距</span>
          </button>
          <button
            type="button"
            onClick={() => setClipEnabled(!clipEnabled)}
            className={clsx('inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer', clipEnabled ? 'bg-amber-600 text-white' : 'hover:bg-zinc-800')}
          >
            <Scissors className="w-3.5 h-3.5" />
            <span>剖切</span>
          </button>
          <button
            type="button"
            onClick={() => setWireframe(!wireframe)}
            className={clsx('inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer', wireframe ? 'bg-zinc-700 text-white' : 'hover:bg-zinc-800')}
          >
            <Box className="w-3.5 h-3.5" />
            <span>线框</span>
          </button>
          <button
            type="button"
            onClick={() => setIblEnabled(!iblEnabled)}
            className={clsx('inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer', iblEnabled ? 'text-amber-300 bg-zinc-800' : 'text-zinc-400 hover:bg-zinc-800')}
            title="IBL 环境光照（金属/玻璃反射）"
          >
            <SunMedium className="w-3.5 h-3.5" />
            <span>IBL</span>
          </button>
          <button
            type="button"
            onClick={() => setShowGrid(!showGrid)}
            className={clsx('inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer', showGrid ? 'text-emerald-400 bg-zinc-800' : 'text-zinc-400 hover:bg-zinc-800')}
          >
            <Grid3X3 className="w-3.5 h-3.5" />
            <span>网格</span>
          </button>
          <button
            type="button"
            onClick={() => setOrthoMode(!orthoMode)}
            className={clsx('px-2 py-1 rounded-md cursor-pointer', orthoMode ? 'bg-indigo-600 text-white' : 'hover:bg-zinc-800')}
            title="透视 / 正交相机切换"
          >
            {orthoMode ? '正交' : '透视'}
          </button>
          {onAttachScreenshot && (
            <button
              type="button"
              disabled={capturingShot}
              onClick={() => void captureToChat()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
              title="截图送入左侧对话"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>截图</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1">
          {MODEL_VIEW_PRESETS.map((vp) => (
            <button
              key={vp.id}
              type="button"
              onClick={() => resetCamRef.current?.(vp.id)}
              className="px-1.5 py-0.5 rounded hover:bg-zinc-800 text-zinc-300 cursor-pointer"
              title={`切换至${vp.label}视角`}
            >
              {vp.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setTreeOpen(!treeOpen)}
            className={clsx('inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer', treeOpen ? 'bg-zinc-700 text-white' : 'hover:bg-zinc-800')}
          >
            <ListTree className="w-3.5 h-3.5" />
            <span>构件</span>
          </button>
          <button
            type="button"
            onClick={() => setInfoOpen(!infoOpen)}
            className="p-1 rounded-md hover:bg-zinc-800 cursor-pointer"
            title="模型尺寸与面数统计"
          >
            <Info className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => resetCamRef.current?.('iso')}
            className="p-1 rounded-md hover:bg-zinc-800 cursor-pointer"
            title="重置视角"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
)
