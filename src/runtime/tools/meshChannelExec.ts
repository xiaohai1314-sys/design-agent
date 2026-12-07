/**
 * 图生 3D（网格毛坯）通道执行（建模真实度第 4 项）：把渠道 meshGen 协议
 * 解析成「提交 → 轮询 → 下载网格文件」的异步任务，范式与 videoChannelExec
 * 一致（纯逻辑 resolve/build/parse + fetch/sleep 注入）。
 *
 * 毛坯只是参考：本模块只负责把网格文件取回落盘，导入宿主后的锁定与
 * 「照毛坯重建干净模型」纪律在技能流程里（blender 技能 mesh-draft-workflow.md）。
 */
import type { MeshGenProtocol } from '../../shared/modelingTypes'
import { getByPath } from './videoChannelExec'
import { withRequestTimeout } from './imageChannelExec'

export interface ResolvedMeshGenProtocol {
  model: string
  submitPath: string
  pollPath: string
  taskIdField: string
  statusField: string
  resultField: string
  imageField: string
}

export function resolveMeshGenProtocol(
  meshGen: MeshGenProtocol | undefined,
  channelModel: string
): ResolvedMeshGenProtocol | null {
  if (!meshGen || meshGen.enabled !== true) return null
  return {
    model: meshGen.model?.trim() || channelModel,
    submitPath: meshGen.submitPath?.trim() || '/mesh-generations',
    pollPath: meshGen.pollPath?.trim() || '/mesh-generations/{taskId}',
    taskIdField: meshGen.taskIdField?.trim() || 'id',
    statusField: meshGen.statusField?.trim() || 'status',
    resultField: meshGen.resultField?.trim() || 'model_url',
    imageField: meshGen.imageField?.trim() || 'image'
  }
}

export function buildMeshSubmitBody(input: {
  proto: ResolvedMeshGenProtocol
  imageDataUrl?: string
  prompt?: string
}): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (input.proto.model) body.model = input.proto.model
  if (input.imageDataUrl) body[input.proto.imageField] = input.imageDataUrl
  if (input.prompt) body.prompt = input.prompt
  return body
}

export function buildMeshPollUrl(
  baseUrl: string,
  proto: ResolvedMeshGenProtocol,
  taskId: string
): string {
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
  ''
])
const SUCCESS_STATUSES = new Set(['succeeded', 'success', 'completed', 'complete', 'done', 'finished'])
const FAILED_STATUSES = new Set(['failed', 'failure', 'error', 'cancelled', 'canceled', 'expired', 'timeout', 'rejected'])

/** 只认明确成功状态；未知状态即使带结果字段也按 pending，避免拿旧 URL 冒充本轮结果 */
export function isMeshSuccessStatus(status: string): boolean {
  return SUCCESS_STATUSES.has(status.trim().toLowerCase())
}

export function parseMeshPoll(json: unknown, proto: ResolvedMeshGenProtocol): MeshTaskState {
  const rawStatus = getByPath(json, proto.statusField)
  // 数字状态码（0=pending/1=success…）与布尔：常见于国内厂商，字符串化后映射
  const status = typeof rawStatus === 'string'
    ? rawStatus.trim().toLowerCase()
    : typeof rawStatus === 'number'
      ? String(rawStatus)
      : typeof rawStatus === 'boolean'
        ? (rawStatus ? 'succeeded' : 'pending')
        : ''
  if (FAILED_STATUSES.has(status)) {
    const errMsg =
      (typeof getByPath(json, 'error.message') === 'string' &&
        (getByPath(json, 'error.message') as string)) ||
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
  const url = getByPath(json, proto.resultField)
  // 未知字符串状态 + 有结果地址：按成功（部分接口无状态字段、直接给结果）；无地址则 pending
  if (typeof url === 'string' && url.trim()) return { state: 'success', url: url.trim() }
  return { state: 'pending', rawStatus: status }
}

/** 网格文件扩展名：从结果 URL 后缀取（glb/obj/fbx/stl/usdz），取不到按 glb */
export function meshExtFromUrl(url: string): string {
  const clean = url.split(/[?#]/)[0]
  const match = /\.([a-z0-9]+)$/i.exec(clean)
  const ext = match?.[1]?.toLowerCase()
  return ext && ['glb', 'gltf', 'obj', 'fbx', 'stl', 'usdz'].includes(ext) ? ext : 'glb'
}

function joinMeshUrl(baseUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) return path
  const base = baseUrl.replace(/\/+$/, '')
  return base + (path.startsWith('/') ? path : `/${path}`)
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

function isPrivateHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h === '::1' || h.endsWith('.localhost')) return true
  if (/^127(?:\.\d{1,3}){3}$/.test(h) || /^10(?:\.\d{1,3}){3}$/.test(h)) return true
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(h)) return true
  return /^(169\.254|0\.|100\.64|192\.0\.0|192\.0\.2|198\.18|198\.51\.100|203\.0\.113)\./.test(h)
}

/** 结果地址 SSRF 防护：拒绝内网/本机；配置白名单时只放行白名单主机 */
export function assertSafeResultUrl(raw: string, allowedHosts?: ReadonlySet<string>): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`生成结果地址不是合法 URL：${raw.slice(0, 160)}`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`生成结果地址协议不允许：${url.protocol}`)
  }
  if (allowedHosts && !allowedHosts.has(url.hostname.toLowerCase())) {
    throw new Error(`生成结果主机不在白名单：${url.hostname}`)
  }
  if (!allowedHosts && isPrivateHost(url.hostname)) {
    throw new Error(`生成结果地址指向内网或本机，已拒绝：${url.hostname}`)
  }
  return url
}

/** 流式限量读取：超限即 cancel，避免 arrayBuffer 全量落内存 OOM */
export async function readLimitedBuffer(res: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`网格文件超过大小上限 ${Math.round(maxBytes / 1024 / 1024)}MB（声明 ${declared} bytes）`)
  }
  if (!res.body) return Buffer.from(await res.arrayBuffer())
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new Error(`网格文件超过大小上限 ${Math.round(maxBytes / 1024 / 1024)}MB`)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total)
}

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('操作已取消'))
      return
    }
    const t = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(new Error('操作已取消'))
      },
      { once: true }
    )
  })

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
  const { proto, signal } = params
  const fetchFn = params.deps?.fetchFn ?? fetch
  const sleep = params.deps?.sleep ?? defaultSleep
  const pollIntervalMs = params.deps?.pollIntervalMs ?? 5000
  const timeoutMs = params.deps?.timeoutMs ?? 600_000
  const headers = {
    'Content-Type': 'application/json',
    ...(params.apiKey ? { Authorization: `Bearer ${params.apiKey}` } : {})
  }
  // 单请求超时（signal 可能缺省：用 never-abort 的占位信号兜底）
  const parentSignal = signal ?? new AbortController().signal

  const submitResp = await fetchFn(joinMeshUrl(params.baseUrl, proto.submitPath), {
    method: 'POST',
    headers,
    body: JSON.stringify(
      buildMeshSubmitBody({ proto, imageDataUrl: params.imageDataUrl, prompt: params.prompt })
    ),
    signal: withRequestTimeout(parentSignal, MESH_REQUEST_TIMEOUT_MS)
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
    const pollResp = await fetchFn(buildMeshPollUrl(params.baseUrl, proto, taskId), {
      method: 'GET',
      headers: params.apiKey ? { Authorization: `Bearer ${params.apiKey}` } : {},
      signal: withRequestTimeout(parentSignal, MESH_REQUEST_TIMEOUT_MS)
    })
    if (!pollResp.ok) {
      const text = (await pollResp.text().catch(() => '')).slice(0, 220)
      throw new Error(`图生 3D 任务轮询失败：HTTP ${pollResp.status}${text ? `：${text}` : ''}`)
    }
    const pollJson: unknown = await pollResp.json().catch(() => null)
    const state = parseMeshPoll(pollJson, proto)
    if (state.state === 'failed') throw new Error(state.message)
    if (state.state === 'success') {
      assertSafeResultUrl(state.url, params.deps?.allowedHosts)
      const dl = await fetchFn(state.url, {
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
