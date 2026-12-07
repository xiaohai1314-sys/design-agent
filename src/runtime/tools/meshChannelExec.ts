/**
 * 图生 3D（网格毛坯）通道执行（建模真实度第 4 项）：把渠道 meshGen 协议
 * 解析成「提交 → 轮询 → 下载网格文件」的异步任务，支持 Tripo / Meshy / 混元 3D 预设与自定义。
 */
import { getMeshVendorMeta } from '../../shared/modelingPresets'
import type { MeshGenProtocol, MeshVendorPreset } from '../../shared/modelingTypes'
import { getByPath, setByPath } from './videoChannelExec'
import { withRequestTimeout } from './imageChannelExec'
import { assertSafeResultUrlForChannel, readLimitedBuffer } from './resultDownloadGuard'

export interface ResolvedMeshGenProtocol {
  model: string
  submitPath: string
  pollPath: string
  taskIdField: string
  statusField: string
  resultField: string
  imageField: string
  preset?: MeshVendorPreset
  pollMethod?: 'GET' | 'POST'
}

export function resolveMeshGenProtocol(
  meshGen: MeshGenProtocol | undefined,
  channelModel: string
): ResolvedMeshGenProtocol | null {
  if (!meshGen || meshGen.enabled !== true) return null
  const meta = getMeshVendorMeta(meshGen.preset)
  const base: ResolvedMeshGenProtocol = {
    model: meshGen.model?.trim() || channelModel,
    submitPath: meshGen.submitPath?.trim() || meta?.submitPath || '/mesh-generations',
    pollPath: meshGen.pollPath?.trim() || meta?.pollPath || '/mesh-generations/{taskId}',
    taskIdField: meshGen.taskIdField?.trim() || meta?.taskIdField || 'id',
    statusField: meshGen.statusField?.trim() || meta?.statusField || 'status',
    resultField: meshGen.resultField?.trim() || meta?.resultField || 'model_url',
    imageField: meshGen.imageField?.trim() || meta?.imageField || 'image'
  }
  if (meshGen.preset && meshGen.preset !== 'custom') base.preset = meshGen.preset
  const pollMethod = meshGen.pollMethod || meta?.pollMethod
  if (pollMethod && pollMethod !== 'GET') base.pollMethod = pollMethod
  return base
}

function stripDataUrlPrefix(dataUrl: string): { mime: string; ext: string; base64: string } {
  const m = /^data:image\/([a-z0-9+.-]+);base64,(.+)$/i.exec(dataUrl)
  if (!m) return { mime: 'image/png', ext: 'png', base64: dataUrl }
  const sub = m[1].toLowerCase()
  const ext = sub === 'jpeg' ? 'jpg' : sub
  return { mime: `image/${sub}`, ext, base64: m[2] }
}

export function buildMeshSubmitBody(input: {
  proto: ResolvedMeshGenProtocol
  imageDataUrl?: string
  prompt?: string
  tripoFileToken?: string
}): Record<string, unknown> {
  const { proto } = input
  if (proto.preset === 'tripo') {
    if (input.tripoFileToken) {
      const ext = input.imageDataUrl ? stripDataUrlPrefix(input.imageDataUrl).ext : 'png'
      return {
        type: 'image_to_model',
        ...(proto.model ? { model_version: proto.model } : {}),
        file: { type: ext === 'jpg' ? 'jpeg' : ext, file_token: input.tripoFileToken }
      }
    }
    if (input.prompt && !input.imageDataUrl) {
      return {
        type: 'text_to_model',
        ...(proto.model ? { model_version: proto.model } : {}),
        prompt: input.prompt
      }
    }
  }
  if (proto.preset === 'meshy') {
    if (input.imageDataUrl) {
      return {
        image_url: input.imageDataUrl,
        ...(proto.model ? { ai_model: proto.model } : {}),
        ...(input.prompt ? { texture_prompt: input.prompt } : {})
      }
    }
    return {
      mode: 'preview',
      prompt: input.prompt ?? '',
      ...(proto.model ? { ai_model: proto.model } : {})
    }
  }
  if (proto.preset === 'hunyuan3d') {
    const body: Record<string, unknown> = {}
    if (input.imageDataUrl) {
      setByPath(body, proto.imageField, stripDataUrlPrefix(input.imageDataUrl).base64)
    }
    if (input.prompt) body.Prompt = input.prompt
    return body
  }

  const body: Record<string, unknown> = {}
  if (proto.model) body.model = proto.model
  if (input.imageDataUrl) setByPath(body, proto.imageField, input.imageDataUrl)
  if (input.prompt) body.prompt = input.prompt
  return body
}

export function resolveMeshBaseUrl(baseUrl: string, proto: ResolvedMeshGenProtocol): string {
  const trimmed = baseUrl.trim()
  if (trimmed) return trimmed.replace(/\/+$/, '')
  const meta = getMeshVendorMeta(proto.preset)
  const chosen = trimmed || meta?.defaultBaseUrl || ''
  if (!chosen) {
    throw new Error(`图生 3D 渠道「${proto.preset ?? '自定义'}」未配置 baseUrl（混元 3D 兼容中转必须填写中转地址）`)
  }
  return chosen.replace(/\/+$/, '')
}

export function buildMeshPollUrl(
  baseUrl: string,
  proto: ResolvedMeshGenProtocol,
  taskId: string
): string {
  if (proto.pollMethod === 'POST') return joinMeshUrl(baseUrl, proto.pollPath)
  const path = proto.pollPath.includes('{taskId}')
    ? proto.pollPath.replace('{taskId}', encodeURIComponent(taskId))
    : `${proto.pollPath.replace(/\/+$/, '')}/${encodeURIComponent(taskId)}`
  return joinMeshUrl(baseUrl, path)
}

export function parseMeshTaskId(json: unknown, proto: ResolvedMeshGenProtocol): string | null {
  const value = getByPath(json, proto.taskIdField)
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (typeof value === 'number') return String(value)
  return null
}

export type MeshTaskState =
  | { state: 'success'; url: string }
  | { state: 'failed'; message: string }
  | { state: 'pending'; rawStatus: string }

const PENDING_STATUSES = new Set([
  'queued',
  'queueing',
  'pending',
  'processing',
  'running',
  'in_progress',
  'generating',
  'created',
  'wait',
  'run',
  ''
])
const SUCCESS_STATUSES = new Set(['succeeded', 'success', 'completed', 'complete', 'done', 'finished'])
const FAILED_STATUSES = new Set([
  'failed',
  'fail',
  'failure',
  'error',
  'cancelled',
  'canceled',
  'expired',
  'timeout',
  'rejected'
])

/** 只认明确成功状态；未知状态即使带结果字段也按 pending，避免拿旧 URL 冒充本轮结果 */
export function isMeshSuccessStatus(status: string): boolean {
  return SUCCESS_STATUSES.has(status.trim().toLowerCase())
}

export function parseMeshPoll(json: unknown, proto: ResolvedMeshGenProtocol): MeshTaskState {
  const rawStatus = getByPath(json, proto.statusField)
  const status =
    typeof rawStatus === 'string'
      ? rawStatus.trim().toLowerCase()
      : typeof rawStatus === 'number'
        ? String(rawStatus)
        : typeof rawStatus === 'boolean'
          ? rawStatus
            ? 'succeeded'
            : 'pending'
          : ''
  if (FAILED_STATUSES.has(status)) {
    const errMsg =
      (typeof getByPath(json, 'error.message') === 'string' &&
        (getByPath(json, 'error.message') as string)) ||
      (typeof getByPath(json, 'Response.Error.Message') === 'string' &&
        (getByPath(json, 'Response.Error.Message') as string)) ||
      (typeof getByPath(json, 'message') === 'string' && (getByPath(json, 'message') as string)) ||
      `图生 3D 任务失败（status=${status || '未知'}）`
    return { state: 'failed', message: errMsg }
  }
  if (SUCCESS_STATUSES.has(status)) {
    const url = getByPath(json, proto.resultField)
    if (typeof url === 'string' && url.trim()) return { state: 'success', url: url.trim() }
    return { state: 'failed', message: `任务已完成但结果字段 ${proto.resultField} 未取到网格地址` }
  }
  if (status && PENDING_STATUSES.has(status)) return { state: 'pending', rawStatus: status }
  if (!status) {
    const url = getByPath(json, proto.resultField)
    if (typeof url === 'string' && url.trim()) return { state: 'success', url: url.trim() }
  }
  return { state: 'pending', rawStatus: status }
}

/** 网格文件扩展名：从结果 URL 后缀取（glb/gltf/obj/fbx/stl），取不到按 glb */
export function meshExtFromUrl(url: string): string {
  const clean = url.split(/[?#]/)[0]
  const match = /\.([a-z0-9]+)$/i.exec(clean)
  const ext = match?.[1]?.toLowerCase()
  return ext && ['glb', 'gltf', 'obj', 'fbx', 'stl'].includes(ext) ? ext : 'glb'
}

/** 下载内容的魔数校验：拒绝把 HTML/ZIP/JSON 错存成 .glb */
export function meshMagicExt(buf: Buffer): 'glb' | 'gltf' | 'obj' | 'fbx' | 'stl' | null {
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'glTF') return 'glb'
  if (buf.length >= 4 && buf.toString('utf8', 0, 1) === '{') {
    try {
      if (buf.length <= 10 * 1024 * 1024) {
        const json = JSON.parse(buf.toString('utf8')) as unknown
        if (
          json &&
          typeof json === 'object' &&
          'asset' in json &&
          typeof (json as { asset?: unknown }).asset === 'object' &&
          (json as { asset?: unknown }).asset !== null &&
          'version' in (json as { asset: Record<string, unknown> }).asset
        ) {
          return 'gltf'
        }
      } else if (/"asset"\s*:\s*\{[^}]*"version"\s*:/.test(buf.toString('utf8', 0, 64 * 1024))) {
        return 'gltf'
      }
    } catch {
      return null
    }
    return null
  }
  const text = buf.toString('utf8', 0, Math.min(buf.length, 4096))
  if (/^\s*(v |vt |vn |f |o |g |mtllib |usemtl )/m.test(text)) return 'obj'
  if (buf.length >= 23 && buf.toString('latin1', 0, 23).includes('Kaydara FBX Binary')) return 'fbx'
  if (/^\s*solid\s/m.test(text)) return 'stl'
  return null
}

function joinMeshUrl(baseUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) {
    const target = new URL(path)
    const base = new URL(baseUrl)
    if (target.origin !== base.origin) {
      throw new Error(`图生 3D 端点与渠道 baseUrl 不同源，已拒绝：${path.slice(0, 120)}`)
    }
    return target.toString()
  }
  let base = baseUrl.replace(/\/+$/, '')
  let suffix = path.startsWith('/') ? path : `/${path}`
  const versionPrefixes = ['/v2/openapi', '/openapi/v2', '/openapi/v1', '/v1/openapi', '/v1', '/v2', '/openapi']
  const baseTail = versionPrefixes.find((prefix) => base.toLowerCase().endsWith(prefix.toLowerCase()))
  if (baseTail) {
    const candidate = suffix.startsWith('/') ? suffix : `/${suffix}`
    if (candidate.toLowerCase().startsWith(baseTail.toLowerCase())) {
      const nextChar = candidate.slice(baseTail.length, baseTail.length + 1)
      if (!nextChar || nextChar === '/') suffix = candidate.slice(baseTail.length)
    }
    if (!suffix || suffix === '/') suffix = '/'
  }
  return base + suffix
}

export interface MeshRunDeps {
  fetchFn?: typeof fetch
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  pollIntervalMs?: number
  timeoutMs?: number
  maxDownloadBytes?: number
  allowedHosts?: ReadonlySet<string>
}

const DEFAULT_MAX_MESH_DOWNLOAD_BYTES = 256 * 1024 * 1024
const MESH_REQUEST_TIMEOUT_MS = 60_000

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('操作已取消'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('操作已取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

async function uploadTripoImage(
  fetchFn: typeof fetch,
  baseUrl: string,
  apiKey: string,
  imageDataUrl: string,
  signal: AbortSignal
): Promise<string> {
  const { mime, ext, base64 } = stripDataUrlPrefix(imageDataUrl)
  const bytes = Uint8Array.from(Buffer.from(base64, 'base64'))
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: mime }), `reference.${ext}`)
  const resp = await fetchFn(joinMeshUrl(baseUrl, '/v2/openapi/upload'), {
    method: 'POST',
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    body: form,
    signal: withRequestTimeout(signal, MESH_REQUEST_TIMEOUT_MS),
    redirect: 'error'
  })
  if (!resp.ok) {
    const text = (await resp.text().catch(() => '')).slice(0, 220)
    throw new Error(`Tripo 图片上传失败：HTTP ${resp.status}${text ? `：${text}` : ''}`)
  }
  const json = (await resp.json().catch(() => null)) as unknown
  const token = getByPath(json, 'data.image_token')
  if (typeof token !== 'string' || !token.trim()) {
    throw new Error('Tripo 图片上传响应缺少 data.image_token')
  }
  return token.trim()
}

/** 跑一次图生 3D：提交 → 轮询 → 下载，返回网格字节与结果 URL；失败抛带原因的 Error */
export async function runMeshGeneration(params: {
  baseUrl: string
  apiKey: string
  proto: ResolvedMeshGenProtocol
  imageDataUrl?: string
  prompt?: string
  signal?: AbortSignal
  deps?: MeshRunDeps
}): Promise<{ buf: Buffer; model: string; resultUrl: string }> {
  const { signal } = params
  let { proto } = params
  // Meshy 文生 3D 需切到 /openapi/v2/text-to-3d
  if (proto.preset === 'meshy' && !params.imageDataUrl && params.prompt) {
    proto = {
      ...proto,
      submitPath: proto.submitPath.replace('/openapi/v1/image-to-3d', '/openapi/v2/text-to-3d'),
      pollPath: proto.pollPath.replace('/openapi/v1/image-to-3d', '/openapi/v2/text-to-3d')
    }
  }
  const baseUrl = resolveMeshBaseUrl(params.baseUrl, proto)
  const fetchFn = params.deps?.fetchFn ?? fetch
  const sleep = params.deps?.sleep ?? defaultSleep
  const pollIntervalMs = params.deps?.pollIntervalMs ?? 5000
  const timeoutMs = params.deps?.timeoutMs ?? 600_000
  const authHeader: Record<string, string> = params.apiKey ? { Authorization: `Bearer ${params.apiKey}` } : {}
  const headers = { 'Content-Type': 'application/json', ...authHeader }
  const parentSignal = signal ?? new AbortController().signal

  let tripoFileToken: string | undefined
  if (proto.preset === 'tripo' && params.imageDataUrl) {
    tripoFileToken = await uploadTripoImage(fetchFn, baseUrl, params.apiKey, params.imageDataUrl, parentSignal)
  }

  const submitResp = await fetchFn(joinMeshUrl(baseUrl, proto.submitPath), {
    method: 'POST',
    headers,
    body: JSON.stringify(
      buildMeshSubmitBody({
        proto,
        imageDataUrl: params.imageDataUrl,
        prompt: params.prompt,
        tripoFileToken
      })
    ),
    signal: withRequestTimeout(parentSignal, MESH_REQUEST_TIMEOUT_MS),
    redirect: 'error'
  })
  if (!submitResp.ok) {
    const text = (await submitResp.text().catch(() => '')).slice(0, 220)
    throw new Error(`图生 3D 任务提交失败：HTTP ${submitResp.status}${text ? `：${text}` : ''}`)
  }
  const submitJson: unknown = await submitResp.json().catch(() => null)
  const taskId = parseMeshTaskId(submitJson, proto)
  if (!taskId) {
    throw new Error(
      `图生 3D 提交响应里没找到任务 id（字段路径 ${proto.taskIdField}），请在渠道图生 3D 协议里核对 taskIdField`
    )
  }

  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (signal?.aborted) throw new Error('操作已取消')
    if (Date.now() > deadline) {
      throw new Error(`图生 3D 任务轮询超时（${Math.round(timeoutMs / 1000)} 秒未完成，任务 id ${taskId}）`)
    }
    await sleep(pollIntervalMs, signal)
    const pollResp =
      proto.pollMethod === 'POST'
        ? await fetchFn(buildMeshPollUrl(baseUrl, proto, taskId), {
            method: 'POST',
            headers,
            body: JSON.stringify({ JobId: taskId }),
            signal: withRequestTimeout(parentSignal, MESH_REQUEST_TIMEOUT_MS),
            redirect: 'error'
          })
        : await fetchFn(buildMeshPollUrl(baseUrl, proto, taskId), {
            method: 'GET',
            headers: authHeader,
            signal: withRequestTimeout(parentSignal, MESH_REQUEST_TIMEOUT_MS),
            redirect: 'error'
          })
    if (!pollResp.ok) {
      const text = (await pollResp.text().catch(() => '')).slice(0, 220)
      throw new Error(`图生 3D 任务轮询失败：HTTP ${pollResp.status}${text ? `：${text}` : ''}`)
    }
    const pollJson: unknown = await pollResp.json().catch(() => null)
    const state = parseMeshPoll(pollJson, proto)
    if (state.state === 'failed') throw new Error(state.message)
    if (state.state === 'success') {
      const dlUrl = assertSafeResultUrlForChannel(state.url, baseUrl, params.deps?.allowedHosts)
      const dlHeaders: Record<string, string> = {}
      // 与渠道同源的下载地址可带鉴权头；跨源 CDN 一律不带，避免泄露 Key
      if (dlUrl.origin === new URL(baseUrl).origin) Object.assign(dlHeaders, authHeader)
      const dl = await fetchFn(state.url, {
        headers: dlHeaders,
        signal: withRequestTimeout(parentSignal, MESH_REQUEST_TIMEOUT_MS),
        redirect: 'error'
      })
      if (!dl.ok) throw new Error(`下载生成的网格失败：HTTP ${dl.status}`)
      const maxBytes = params.deps?.maxDownloadBytes ?? DEFAULT_MAX_MESH_DOWNLOAD_BYTES
      const buf = await readLimitedBuffer(dl, maxBytes)
      return { buf, model: proto.model, resultUrl: state.url }
    }
  }
}
