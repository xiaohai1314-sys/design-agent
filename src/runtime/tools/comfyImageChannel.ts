import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import type { ImageGenChannel } from '@shared/protocol'

/**
 * 本地 ComfyUI（ControlNet）渠道。
 *
 * 只负责把「参考图 + 提示词」变成一次 /prompt 调用，模型和 workflow 都由用户自己的
 * ComfyUI 提供：`model` 填 checkpoint 名，`editModel` 填 ControlNet 模型名。
 * 不随包分发任何模型权重。
 */

export const COMFY_DEFAULT_BASE_URL = 'http://127.0.0.1:8188'
const COMFY_TIMEOUT_MS = 300000
const COMFY_POLL_MS = 1500

export type ControlType = 'depth' | 'canny' | 'lineart'

export function normalizeComfyBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '')
  return trimmed || COMFY_DEFAULT_BASE_URL
}

/** 按文件名猜控制类型：深度图走 depth，线稿走 canny */
export function inferControlType(path: string): ControlType {
  const name = basename(path).toLowerCase()
  if (name.includes('depth') || name.includes('深度')) return 'depth'
  if (name.includes('lineart') || name.includes('线稿')) return 'lineart'
  return 'canny'
}

export interface ComfyWorkflowParams {
  checkpoint: string
  controlnetModel: string
  controlImage: string
  prompt: string
  negativePrompt?: string
  width: number
  height: number
  steps?: number
  cfg?: number
  seed?: number
  strength?: number
  /** 预处理：canny 走 ComfyUI 内置 Canny 节点；depth/lineart 视为已是控制图，不再处理 */
  controlType?: ControlType
}

/** 构建 ComfyUI API 格式的 workflow（node id → { class_type, inputs }） */
export function buildComfyWorkflow(params: ComfyWorkflowParams): Record<string, unknown> {
  const negative = params.negativePrompt ?? 'low quality, blurry, distorted structure, watermark, text'
  // 原图（非现成深度图/线稿）先过内置 Canny 预处理，再喂给 ControlNet
  // 未指定类型时保持旧行为（直接接控制图），只有明确判为 canny 才插预处理
  const needCanny = params.controlType === 'canny'
  const preprocess: Record<string, unknown> = needCanny
    ? {
        '12': {
          class_type: 'Canny',
          inputs: { image: ['4', 0], low_threshold: 0.4, high_threshold: 0.8 }
        }
      }
    : {}
  const controlSource = needCanny ? ['12', 0] : ['4', 0]
  return {
    ...preprocess,
    '1': {
      class_type: 'CheckpointLoaderSimple',
      inputs: { ckpt_name: params.checkpoint }
    },
    '2': {
      class_type: 'CLIPTextEncode',
      inputs: { text: params.prompt, clip: ['1', 1] }
    },
    '3': {
      class_type: 'CLIPTextEncode',
      inputs: { text: negative, clip: ['1', 1] }
    },
    '4': {
      class_type: 'LoadImage',
      inputs: { image: params.controlImage }
    },
    '5': {
      class_type: 'ControlNetLoader',
      inputs: { control_net_name: params.controlnetModel }
    },
    '6': {
      class_type: 'ControlNetApplyAdvanced',
      inputs: {
        positive: ['2', 0],
        negative: ['3', 0],
        control_net: ['5', 0],
        image: controlSource,
        strength: params.strength ?? 0.85,
        start_percent: 0,
        end_percent: 1
      }
    },
    '7': {
      class_type: 'EmptyLatentImage',
      inputs: { width: params.width, height: params.height, batch_size: 1 }
    },
    '8': {
      class_type: 'KSampler',
      inputs: {
        seed: params.seed ?? Math.floor(Math.random() * 1_000_000),
        steps: params.steps ?? 28,
        cfg: params.cfg ?? 7,
        sampler_name: 'euler',
        scheduler: 'normal',
        denoise: 1,
        model: ['1', 0],
        positive: ['6', 0],
        negative: ['6', 1],
        latent_image: ['7', 0]
      }
    },
    '9': {
      class_type: 'VAEDecode',
      inputs: { samples: ['8', 0], vae: ['1', 2] }
    },
    '10': {
      class_type: 'SaveImage',
      inputs: { filename_prefix: 'design_agent', images: ['9', 0] }
    }
  }
}

export function parseComfySize(size?: string): { width: number; height: number } {
  const m = /^(\d+)x(\d+)$/.exec((size || '').trim())
  if (m) return { width: Number(m[1]), height: Number(m[2]) }
  return { width: 1024, height: 1024 }
}

/**
 * 自定义 workflow 占位符替换（单遍正则 + 函数回调）：
 * 一次根治 `$&/$'/$` 模式展开和二次占位符替换（例如 prompt 里本身含 {{image}}）；
 * 字符串类占位符按 JSON 字符串转义，数字类（width/height/seed）直接替为数字文本。
 */
export function renderCustomComfyWorkflow(
  template: string,
  vars: {
    prompt: string
    negativePrompt: string
    image: string
    checkpoint: string
    controlnetModel: string
    width: number
    height: number
    seed: number
  }
): Record<string, unknown> {
  const esc = (v: string): string => JSON.stringify(v).slice(1, -1)
  const table: Record<string, string> = {
    prompt: esc(vars.prompt),
    negative_prompt: esc(vars.negativePrompt),
    image: esc(vars.image),
    checkpoint: esc(vars.checkpoint),
    controlnet_model: esc(vars.controlnetModel),
    width: String(vars.width),
    height: String(vars.height),
    seed: String(vars.seed)
  }
  const rendered = template.replace(
    /\{\{\s*(prompt|negative_prompt|image|checkpoint|controlnet_model|width|height|seed)\s*\}\}/g,
    (_m, key: string) => table[key] ?? ''
  )
  let parsed: unknown
  try {
    parsed = JSON.parse(rendered)
  } catch (err) {
    throw new Error(
      `自定义 ComfyUI workflow 不是有效 JSON：${err instanceof Error ? err.message : String(err)}`
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('自定义 ComfyUI workflow 必须是 node id → { class_type, inputs } 的 JSON 对象')
  }
  return parsed as Record<string, unknown>
}

function withTimeout(parentSignal: AbortSignal, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([parentSignal, timeoutSignal])
  const ac = new AbortController()
  const onAbort = (): void => ac.abort(parentSignal.reason)
  if (parentSignal.aborted) ac.abort(parentSignal.reason)
  else parentSignal.addEventListener('abort', onAbort, { once: true })
  timeoutSignal.addEventListener('abort', () => ac.abort(timeoutSignal.reason), { once: true })
  return ac.signal
}

async function uploadImage(baseUrl: string, path: string, signal: AbortSignal): Promise<string> {
  const form = new FormData()
  form.append(
    'image',
    new Blob([new Uint8Array(readFileSync(path))], { type: 'image/png' }),
    basename(path)
  )
  form.append('overwrite', 'true')
  const resp = await fetch(`${baseUrl}/upload/image`, {
    method: 'POST',
    body: form,
    signal: withTimeout(signal, 60000)
  })
  if (!resp.ok) throw new Error(`上传控制图到 ComfyUI 失败：HTTP ${resp.status}`)
  const json = (await resp.json()) as { name?: string; subfolder?: string }
  if (!json.name) throw new Error('ComfyUI 上传接口未返回文件名')
  return json.subfolder ? `${json.subfolder}/${json.name}` : json.name
}

interface ComfyHistoryEntry {
  outputs?: Record<string, { images?: Array<{ filename: string; subfolder?: string; type?: string }> }>
  status?: { status_str?: string; messages?: unknown }
}

async function waitForResult(
  baseUrl: string,
  promptId: string,
  signal: AbortSignal
): Promise<{ filename: string; subfolder: string; type: string }> {
  const deadline = Date.now() + COMFY_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (signal.aborted) throw new Error('操作已取消')
    const resp = await fetch(`${baseUrl}/history/${promptId}`, {
      signal: withTimeout(signal, 15000)
    })
    if (resp.ok) {
      const json = (await resp.json()) as Record<string, ComfyHistoryEntry>
      const entry = json[promptId]
      if (entry?.status?.status_str === 'error') {
        throw new Error('ComfyUI 执行失败，请检查 workflow 与模型名')
      }
      for (const node of Object.values(entry?.outputs ?? {})) {
        const img = node.images?.[0]
        if (img?.filename) {
          return {
            filename: img.filename,
            subfolder: img.subfolder ?? '',
            type: img.type ?? 'output'
          }
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(new Error('操作已取消'))
        return
      }
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }, COMFY_POLL_MS)
      const onAbort = (): void => {
        clearTimeout(timer)
        reject(new Error('操作已取消'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }
  throw new Error('ComfyUI 出图超时（300 秒内未完成）')
}

export async function runImageOnComfyChannel(params: {
  channel: ImageGenChannel
  req: { prompt: string; refPaths?: string[]; size?: string }
  signal: AbortSignal
  fallbackDefaultSize?: string
}): Promise<{ buf: Buffer; model: string }> {
  const { channel, req, signal } = params
  const baseUrl = normalizeComfyBaseUrl(channel.baseUrl)
  const custom = channel.comfyWorkflow?.trim() ?? ''
  const controlPath = req.refPaths?.[0]
  const checkpoint = channel.model.trim()
  // editModel 是独立的 ControlNet 模型名，不能回退到 checkpoint（底模名传给
  // ControlNetLoader 必崩）；此前 `||` 回退使下面的空值校验沦为死代码
  const controlnetModel = (channel.editModel || '').trim()
  if (!custom) {
    if (!controlPath) {
      throw new Error('ComfyUI ControlNet 渠道需要一张控制图（深度图或线稿）')
    }
    if (!checkpoint) throw new Error('ComfyUI 渠道未填写 checkpoint 名称（model 字段）')
    if (!controlnetModel) {
      throw new Error('ComfyUI 渠道未填写 ControlNet 模型名称（editModel 字段），不能拿底模 checkpoint 当 ControlNet 模型')
    }
  }

  const uploaded = controlPath ? await uploadImage(baseUrl, controlPath, signal) : ''
  const { width, height } = parseComfySize(req.size || channel.defaultSize || params.fallbackDefaultSize)
  const seed = Math.floor(Math.random() * 1_000_000)
  const negativePrompt = 'low quality, blurry, distorted structure, watermark, text'
  const workflow = custom
    ? renderCustomComfyWorkflow(custom, {
        prompt: req.prompt,
        negativePrompt,
        image: uploaded,
        checkpoint,
        controlnetModel,
        width,
        height,
        seed
      })
    : buildComfyWorkflow({
        checkpoint,
        controlnetModel,
        controlImage: uploaded,
        controlType: controlPath ? inferControlType(controlPath) : undefined,
        prompt: req.prompt,
        width,
        height,
        seed
      })

  // 取消时精确中止本次 prompt_id（从队列删除 + 通知中断当前执行），避免误伤队列里别的任务
  let activePromptId: string | null = null
  const onAbort = (): void => {
    if (!activePromptId) return
    const pid = activePromptId
    void fetch(`${baseUrl}/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delete: [pid] })
    }).catch(() => undefined)
    void fetch(`${baseUrl}/interrupt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt_id: pid })
    }).catch(() => undefined)
  }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const queued = await fetch(`${baseUrl}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: `design-agent-${Date.now()}` }),
      signal: withTimeout(signal, 30000)
    })
    if (!queued.ok) {
      const detail = (await queued.text().catch(() => '')).slice(0, 220)
      throw new Error(`ComfyUI 提交任务失败：HTTP ${queued.status}${detail ? `：${detail}` : ''}`)
    }
    const queuedJson = (await queued.json()) as { prompt_id?: string; error?: unknown }
    if (!queuedJson.prompt_id) {
      throw new Error(`ComfyUI 未返回 prompt_id：${JSON.stringify(queuedJson.error ?? queuedJson)}`)
    }
    activePromptId = queuedJson.prompt_id
    if (signal.aborted) {
      onAbort()
      throw new Error('操作已取消')
    }

    const result = await waitForResult(baseUrl, queuedJson.prompt_id, signal)
    const query = new URLSearchParams({
      filename: result.filename,
      subfolder: result.subfolder,
      type: result.type
    })
    const download = await fetch(`${baseUrl}/view?${query.toString()}`, {
      signal: withTimeout(signal, 60000)
    })
    if (!download.ok) throw new Error(`下载 ComfyUI 出图失败：HTTP ${download.status}`)
    return {
      buf: Buffer.from(await download.arrayBuffer()),
      model: `${checkpoint || 'custom'}+${controlnetModel || 'workflow'}`
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}
