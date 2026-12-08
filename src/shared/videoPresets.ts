import type { VideoVendorPreset } from './videoTypes'

export interface VideoVendorPresetMeta {
  value: Exclude<VideoVendorPreset, 'custom'>
  label: string
  defaultBaseUrl: string
  baseStyle: 'openai' | 'raw'
  submitPath: string
  pollPath: string
  downloadPath?: string
  encodeTaskId: 'full' | 'segment'
  bodyStyle: 'standard' | 'seedance' | 'veo'
  promptField: string
  taskIdField: string
  statusField: string
  resultField: string
  firstFrameField: string
  lastFrameField?: string
  durationField?: string
  ratioField?: string
  resolutionField?: string
  /** 该厂商支持的随机种子字段名；未声明表示不支持，工具会忽略 seed 参数 */
  seedField?: string
  /** 该厂商的运镜字段名（可灵 camera_control）；未声明则忽略 camera 参数 */
  cameraField?: string
  authScheme: 'bearer' | 'x-goog-api-key' | 'token' | 'kling-jwt'
  /** 无首帧（文生视频）时改用的提交端点；缺省沿用 submitPath */
  submitPathNoImage?: string
  /** 无首帧时的轮询端点；缺省沿用 pollPath */
  pollPathNoImage?: string
  /**
   * 图片载荷形态：data-url（默认，带 `data:image/...;base64,` 前缀）
   * 或 bare-base64（可灵官方要求裸 base64，带前缀会被判非法）
   */
  imagePayload?: 'data-url' | 'bare-base64'
  /** 提交与轮询均携带的额外请求头（例如 Runway 版本头） */
  commonHeaders?: Record<string, string>
  /** 仅提交 POST 携带、GET 轮询不带的请求头（例如 DashScope Async 开关） */
  submitOnlyHeaders?: Record<string, string>
}

export const VIDEO_VENDOR_PRESETS_META: Record<
  Exclude<VideoVendorPreset, 'custom'>,
  VideoVendorPresetMeta
> = {
  kling: {
    value: 'kling',
    label: '可灵 Kling（官方 AK/SK；Key 填 AK:SK，中转站填单个 Token）',
    defaultBaseUrl: 'https://api.klingai.com',
    baseStyle: 'raw',
    submitPath: '/v1/videos/image2video',
    submitPathNoImage: '/v1/videos/text2video',
    pollPath: '/v1/videos/image2video/{taskId}',
    pollPathNoImage: '/v1/videos/text2video/{taskId}',
    encodeTaskId: 'full',
    bodyStyle: 'standard',
    promptField: 'prompt',
    taskIdField: 'data.task_id',
    statusField: 'data.task_status',
    resultField: 'data.task_result.videos.0.url',
    firstFrameField: 'image',
    lastFrameField: 'image_tail',
    durationField: 'duration',
    ratioField: 'aspect_ratio',
    resolutionField: 'mode',
    cameraField: 'camera_control',
    authScheme: 'kling-jwt',
    imagePayload: 'bare-base64'
  },
  seedance: {
    value: 'seedance',
    label: '即梦 / Seedance（方舟）',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com',
    baseStyle: 'raw',
    submitPath: '/api/v3/contents/generations/tasks',
    pollPath: '/api/v3/contents/generations/tasks/{taskId}',
    encodeTaskId: 'full',
    bodyStyle: 'seedance',
    promptField: 'content',
    taskIdField: 'id',
    statusField: 'status',
    resultField: 'content.video_url',
    firstFrameField: 'content.0.image_url.url',
    lastFrameField: 'content.1.image_url.url',
    durationField: 'duration',
    ratioField: 'ratio',
    resolutionField: 'resolution',
    authScheme: 'bearer'
  },
  runway: {
    value: 'runway',
    label: 'Runway（image_to_video）',
    defaultBaseUrl: 'https://api.dev.runwayml.com',
    baseStyle: 'raw',
    submitPath: '/v1/image_to_video',
    pollPath: '/v1/tasks/{taskId}',
    encodeTaskId: 'full',
    bodyStyle: 'standard',
    promptField: 'promptText',
    taskIdField: 'id',
    statusField: 'status',
    resultField: 'output.0',
    firstFrameField: 'promptImage',
    lastFrameField: 'lastImage',
    durationField: 'duration',
    ratioField: 'ratio',
    seedField: 'seed',
    authScheme: 'bearer',
    commonHeaders: { 'X-Runway-Version': '2024-11-06' }
  },
  veo: {
    value: 'veo',
    label: 'Google Veo（predictLongRunning）',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    baseStyle: 'raw',
    submitPath: '/v1beta/models/{model}:predictLongRunning',
    pollPath: '/v1beta/{taskId}',
    encodeTaskId: 'segment',
    bodyStyle: 'veo',
    promptField: 'instances.0.prompt',
    taskIdField: 'name',
    statusField: 'done',
    resultField: 'response.generateVideoResponse.generatedSamples.0.video.uri',
    firstFrameField: 'instances.0.image',
    lastFrameField: 'instances.0.lastFrame',
    durationField: 'parameters.durationSeconds',
    ratioField: 'parameters.aspectRatio',
    resolutionField: 'parameters.resolution',
    seedField: 'parameters.seed',
    authScheme: 'x-goog-api-key'
  },
  sora: {
    value: 'sora',
    label: 'OpenAI Sora',
    defaultBaseUrl: 'https://api.openai.com',
    baseStyle: 'openai',
    submitPath: '/videos',
    pollPath: '/videos/{taskId}',
    downloadPath: '/videos/{taskId}/content',
    encodeTaskId: 'full',
    bodyStyle: 'standard',
    promptField: 'prompt',
    taskIdField: 'id',
    statusField: 'status',
    resultField: 'video_url',
    firstFrameField: 'input_reference',
    durationField: 'seconds',
    ratioField: 'size',
    resolutionField: 'size',
    authScheme: 'bearer'
  },
  wan: {
    value: 'wan',
    label: '通义万相 Wan（异步）',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com',
    baseStyle: 'raw',
    submitPath: '/api/v1/services/aigc/video-generation/video-synthesis',
    pollPath: '/api/v1/tasks/{taskId}',
    encodeTaskId: 'full',
    bodyStyle: 'standard',
    promptField: 'input.prompt',
    taskIdField: 'output.task_id',
    statusField: 'output.task_status',
    resultField: 'output.video_url',
    firstFrameField: 'input.img_url',
    lastFrameField: 'input.last_frame_url',
    durationField: 'parameters.duration',
    ratioField: 'parameters.size',
    resolutionField: 'parameters.resolution',
    seedField: 'parameters.seed',
    authScheme: 'bearer',
    submitOnlyHeaders: { 'X-DashScope-Async': 'enable' }
  },
  vidu: {
    value: 'vidu',
    label: 'Vidu（Token 鉴权）',
    defaultBaseUrl: 'https://api.vidu.cn',
    baseStyle: 'raw',
    submitPath: '/ent/v2/video-generation',
    pollPath: '/ent/v2/video-generation/{taskId}',
    encodeTaskId: 'full',
    bodyStyle: 'standard',
    promptField: 'prompt',
    taskIdField: 'task_id',
    statusField: 'state',
    resultField: 'creations.0.url',
    firstFrameField: 'images.0',
    lastFrameField: 'images.1',
    durationField: 'duration',
    ratioField: 'aspect_ratio',
    resolutionField: 'resolution',
    seedField: 'seed',
    authScheme: 'token'
  }
}

export const VALID_VIDEO_PRESETS: readonly VideoVendorPreset[] = [
  'custom',
  'kling',
  'seedance',
  'runway',
  'veo',
  'sora',
  'wan',
  'vidu'
]

export function isVideoVendorPreset(v: unknown): v is VideoVendorPreset {
  return typeof v === 'string' && (VALID_VIDEO_PRESETS as readonly string[]).includes(v)
}

export function getVideoVendorMeta(preset: VideoVendorPreset | undefined): VideoVendorPresetMeta | null {
  if (!preset || preset === 'custom') return null
  return VIDEO_VENDOR_PRESETS_META[preset] ?? null
}

export const VIDEO_VENDOR_PRESET_OPTIONS: Array<{ value: VideoVendorPreset; label: string }> = [
  { value: 'custom', label: '自定义（按下方字段配置）' },
  ...Object.values(VIDEO_VENDOR_PRESETS_META).map((m) => ({ value: m.value, label: m.label }))
]
