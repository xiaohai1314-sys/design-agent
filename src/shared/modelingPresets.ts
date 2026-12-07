import type { MeshVendorPreset } from './modelingTypes'

export interface MeshVendorPresetMeta {
  value: Exclude<MeshVendorPreset, 'custom'>
  label: string
  defaultBaseUrl: string
  submitPath: string
  pollPath: string
  pollMethod: 'GET' | 'POST'
  taskIdField: string
  statusField: string
  resultField: string
  imageField: string
}

export const MESH_VENDOR_PRESETS_META: Record<
  Exclude<MeshVendorPreset, 'custom'>,
  MeshVendorPresetMeta
> = {
  tripo: {
    value: 'tripo',
    label: 'Tripo 3D（v2 OpenAPI）',
    defaultBaseUrl: 'https://api.tripo3d.ai',
    submitPath: '/v2/openapi/task',
    pollPath: '/v2/openapi/task/{taskId}',
    pollMethod: 'GET',
    taskIdField: 'data.task_id',
    statusField: 'data.status',
    resultField: 'data.output.pbr_model',
    imageField: 'file.file_token'
  },
  meshy: {
    value: 'meshy',
    label: 'Meshy（image-to-3d）',
    defaultBaseUrl: 'https://api.meshy.ai',
    submitPath: '/openapi/v1/image-to-3d',
    pollPath: '/openapi/v1/image-to-3d/{taskId}',
    pollMethod: 'GET',
    taskIdField: 'result',
    statusField: 'status',
    resultField: 'model_urls.glb',
    imageField: 'image_url'
  },
  hunyuan3d: {
    value: 'hunyuan3d',
    label: '腾讯混元 3D（兼容中转）',
    defaultBaseUrl: 'https://hunyuan.tencentcloudapi.com',
    submitPath: '/SubmitHunyuanTo3DJob',
    pollPath: '/QueryHunyuanTo3DJob',
    pollMethod: 'POST',
    taskIdField: 'Response.JobId',
    statusField: 'Response.Status',
    resultField: 'Response.ResultFile3Ds.0.Url',
    imageField: 'ImageBase64'
  }
}

export const VALID_MESH_PRESETS: readonly MeshVendorPreset[] = [
  'custom',
  'tripo',
  'meshy',
  'hunyuan3d'
]

export function isMeshVendorPreset(v: unknown): v is MeshVendorPreset {
  return typeof v === 'string' && (VALID_MESH_PRESETS as readonly string[]).includes(v)
}

export function getMeshVendorMeta(preset: MeshVendorPreset | undefined): MeshVendorPresetMeta | null {
  if (!preset || preset === 'custom') return null
  return MESH_VENDOR_PRESETS_META[preset] ?? null
}

export const MESH_VENDOR_PRESET_OPTIONS: Array<{ value: MeshVendorPreset; label: string }> = [
  { value: 'custom', label: '自定义（按下方字段配置）' },
  ...Object.values(MESH_VENDOR_PRESETS_META).map((m) => ({ value: m.value, label: m.label }))
]
