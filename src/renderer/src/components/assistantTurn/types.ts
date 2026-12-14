import type {
  EstimateDepthToolData,
  GenerateMeshDraftToolData,
  ImageCompareToolData,
  ModelingGateToolData,
  PerspectiveCalibrationToolData,
  DimensionCorrectionToolData
} from '@shared/modelingTypes'

export type PreviewDeliverableFn = (
  path: string,
  title: string,
  options?: { compareBeforePath?: string; compareMode?: boolean }
) => void

/** 「再来一张」恢复用的出图元数据（来自该图的 generate_image 工具数据） */
export interface ReuseImageMeta {
  prompt: string
  size?: string
  seed?: number
  negative?: string
  strength?: number
  channelId?: string
}

/** 建模类工具数据的联合类型（image_compare / estimate_depth / generate_mesh_draft / modeling_gate / perspective_calibration / dimension_correction） */
export type ModelingToolData =
  | ImageCompareToolData
  | EstimateDepthToolData
  | GenerateMeshDraftToolData
  | ModelingGateToolData
  | PerspectiveCalibrationToolData
  | DimensionCorrectionToolData
