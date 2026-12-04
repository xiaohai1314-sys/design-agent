import type {
  CalibrationFrameInfo,
  CalibrationInspectResult,
  CalibrationLayerTemplate
} from '@shared/ipc'
import React from 'react'

/** 四步向导的步号 */
export type WizardStep = 1 | 2 | 3 | 4

export const STEPS: Array<{ id: WizardStep; title: string; subtitle: string }> = [
  { id: 1, title: '1. 体检分幅', subtitle: '导图排雷与选定平立剖' },
  { id: 2, title: '2. 图层映射', subtitle: '悬停红线高亮与模板复用' },
  { id: 3, title: '3. 平立剖校准', subtitle: '冲突裁决与多层 2D 叠图' },
  { id: 4, title: '4. 异常精修', subtitle: '定位修正与场地屋顶补全' }
]

export const BUILDING_TYPES = [
  { value: '', label: '自动识别' },
  { value: 'residential', label: '住宅 / 家装' },
  { value: 'education', label: '教育建筑' },
  { value: 'office', label: '办公建筑' },
  { value: 'commercial', label: '商业建筑' },
  { value: 'medical', label: '医疗建筑' }
]

/** 2D 叠图配色：基准层 / 对比层。图例色块与 SVG 描边共用，避免两处各写一个色值后漂移。 */
export const OVERLAY_BASE_COLOR = '#2563eb'
export const OVERLAY_CMP_COLOR = '#f97316'

export interface FrameSelectionItem {
  key: string
  file: string
  fileName: string
  info: CalibrationFrameInfo
  selected: boolean
  kind: 'plan' | 'elevation' | 'section' | 'ignore'
  level: number | 'roof'
}

export interface GlbPreviewState {
  path: string
  name: string
  triangles: number
  bytes: number
}

/** Step 2 的预览视口状态 */
export interface PreviewViewState {
  x: number
  y: number
  w: number
  h: number
}

/** CalibrationWorkbench 四步向导各步视图组件的公共 props 形状（各视图按需取用） */
export interface CalibrationStepProps {
  rootDir?: string
  busyText: string | null
  error: string | null
  setError: (v: string | null) => void
  flashToast: (msg: string) => void
  templates: CalibrationLayerTemplate[]
}

export type { CalibrationInspectResult }
