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
const FAILED_STATUSES = new Set(['failed', 'failure', 'error', 'cancelled', 'canceled', 'expired', 'rejected'])

export function parseMeshPoll(json: unknown, proto: ResolvedMeshGenProtocol): MeshTaskState {
  const rawStatus = getByPath(json, proto.statusField)
  const status = typeof rawStatus === 'string' ? rawStatus.trim().toLowerCase() : ''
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

  const submitResp = await fetchFn(joinMeshUrl(params.baseUrl, proto.submitPath), {
    method: 'POST',
    headers,
    body: JSON.stringify(
      buildMeshSubmitBody({ proto, imageDataUrl: params.imageDataUrl, prompt: params.prompt })
    ),
    signal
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
      signal
    })
    if (!pollResp.ok) {
      const text = (await pollResp.text().catch(() => '')).slice(0, 220)
      throw new Error(`图生 3D 任务轮询失败：HTTP ${pollResp.status}${text ? `：${text}` : ''}`)
    }
    const pollJson: unknown = await pollResp.json().catch(() => null)
    const state = parseMeshPoll(pollJson, proto)
    if (state.state === 'failed') throw new Error(state.message)
    if (state.state === 'success') {
      const dl = await fetchFn(state.url, { signal })
      if (!dl.ok) throw new Error(`下载生成的网格失败：HTTP ${dl.status}`)
      return { buf: Buffer.from(await dl.arrayBuffer()), model: proto.model, resultUrl: state.url }
    }
  }
}
