import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import type { RuntimeMcpServerSpec } from '@shared/protocol'
import type { ApprovalGate } from './workspaceTools'
import { resolveToolCallId } from './callId'
import { TOOL_NAMES } from './toolNames'

export interface ConnectedMcpBundle {
  tools: DynamicStructuredTool[]
  serverPrompts: string[]
  failedServers: RuntimeMcpServerSpec[]
  /** 释放本轮持有的连接租约（连接归还到进程级连接池复用，空闲超时后自动回收） */
  closeAll: () => Promise<void>
}

export interface McpPoolEntrySnapshot {
  key: string
  name: string
  pid: number | null
  refCount: number
  dead: boolean
  toolCount: number
}

interface PooledMcpEntry {
  key: string
  spec: RuntimeMcpServerSpec
  client: Client
  transport: StdioClientTransport
  listedTools: Awaited<ReturnType<Client['listTools']>>['tools']
  refCount: number
  idleTimer: NodeJS.Timeout | null
  dead: boolean
  lastUsedAt: number
}

const DEFAULT_MCP_POOL_IDLE_TTL_MS = 5 * 60 * 1000
// MCP 工具调用超时：长任务（建模/渲染）可 resetTimeoutOnProgress 续期，静默挂死则 10 分钟截断
const MCP_TOOL_CALL_TIMEOUT_MS = 10 * 60 * 1000
let mcpPoolIdleTtlMs = DEFAULT_MCP_POOL_IDLE_TTL_MS

const mcpPool = new Map<string, PooledMcpEntry>()
const inflightConnects = new Map<string, Promise<PooledMcpEntry>>()

// 连续连接失败熔断：同一连接器连续 N 次握手失败后暂停重连，避免每轮重复等超时
const MCP_FAILURE_THRESHOLD = 3
const MCP_QUARANTINE_MS = 10 * 60 * 1000

const mcpFailureStreak = new Map<string, number>()
const mcpQuarantinedUntil = new Map<string, number>()

export class McpQuarantinedError extends Error {
  readonly until: number
  constructor(name: string, until: number) {
    const minutes = Math.ceil(MCP_QUARANTINE_MS / 60000)
    const remaining = Math.max(1, Math.ceil((until - Date.now()) / 1000))
    super(`连接器 ${name} 连续 ${MCP_FAILURE_THRESHOLD} 次连接失败，已暂停 ${minutes} 分钟（剩余约 ${remaining} 秒）`)
    this.name = 'McpQuarantinedError'
    this.until = until
  }
}

/** 熔断生效时返回剩余毫秒数，否则返回 0 */
function quarantineRemainingMs(name: string): number {
  const until = mcpQuarantinedUntil.get(name)
  if (!until) return 0
  const remaining = until - Date.now()
  if (remaining <= 0) {
    mcpQuarantinedUntil.delete(name)
    mcpFailureStreak.delete(name)
    return 0
  }
  return remaining
}

/** 记录一次连接失败；返回是否已触发熔断 */
function recordMcpConnectFailure(name: string): boolean {
  const streak = (mcpFailureStreak.get(name) ?? 0) + 1
  mcpFailureStreak.set(name, streak)
  if (streak < MCP_FAILURE_THRESHOLD) return false
  mcpQuarantinedUntil.set(name, Date.now() + MCP_QUARANTINE_MS)
  mcpFailureStreak.set(name, 0)
  return true
}

function clearMcpConnectFailure(name: string): void {
  mcpFailureStreak.delete(name)
  mcpQuarantinedUntil.delete(name)
}

/** 供诊断与测试查看当前熔断状态 */
export function getMcpQuarantineSnapshot(): Array<{ name: string; until: number; remainingMs: number }> {
  const out: Array<{ name: string; until: number; remainingMs: number }> = []
  for (const [name, until] of [...mcpQuarantinedUntil.entries()]) {
    const remaining = quarantineRemainingMs(name)
    if (remaining > 0) out.push({ name, until, remainingMs: remaining })
  }
  return out
}

/** 清空熔断与失败计数（测试或用户手动恢复时使用） */
export function resetMcpQuarantine(): void {
  mcpFailureStreak.clear()
  mcpQuarantinedUntil.clear()
}

/** 供测试调整空闲回收时间（生产默认 5 分钟） */
export function setMcpPoolIdleTtlMs(ms: number): void {
  mcpPoolIdleTtlMs = Math.max(10, Math.floor(ms))
}

export function resetMcpPoolIdleTtlMs(): void {
  mcpPoolIdleTtlMs = DEFAULT_MCP_POOL_IDLE_TTL_MS
}

export function getMcpPoolStats(): McpPoolEntrySnapshot[] {
  return [...mcpPool.values()].map((e) => ({
    key: e.key,
    name: e.spec.name,
    pid: e.transport.pid,
    refCount: e.refCount,
    dead: e.dead,
    toolCount: e.listedTools.length
  }))
}

export function computeMcpSpecKey(spec: RuntimeMcpServerSpec): string {
  const sortedEnv = Object.entries(spec.env ?? {})
    .filter(([, v]) => typeof v === 'string')
    .sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify({
    name: spec.name,
    command: spec.command,
    args: spec.args ?? [],
    env: sortedEnv
  })
}

function clearIdleTimer(entry: PooledMcpEntry): void {
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer)
    entry.idleTimer = null
  }
}

async function destroyPooledEntry(entry: PooledMcpEntry): Promise<void> {
  entry.dead = true
  clearIdleTimer(entry)
  if (mcpPool.get(entry.key) === entry) {
    mcpPool.delete(entry.key)
  }
  try {
    await entry.client.close()
  } catch {
    try {
      await entry.transport.close()
    } catch {
      // ignore
    }
  }
}

function releasePooledEntry(entry: PooledMcpEntry): void {
  entry.refCount = Math.max(0, entry.refCount - 1)
  entry.lastUsedAt = Date.now()
  if (entry.dead) {
    void destroyPooledEntry(entry)
    return
  }
  if (entry.refCount === 0 && mcpPool.get(entry.key) === entry) {
    clearIdleTimer(entry)
    entry.idleTimer = setTimeout(() => {
      if (entry.refCount === 0) {
        void destroyPooledEntry(entry)
      }
    }, mcpPoolIdleTtlMs)
    entry.idleTimer.unref?.()
  }
}

/** 进程退出前统一关闭所有池化 MCP 子进程，避免残留孤儿进程 */
export async function closeAllPooledMcpServers(): Promise<void> {
  const entries = [...mcpPool.values()]
  mcpPool.clear()
  await Promise.allSettled(entries.map((entry) => destroyPooledEntry(entry)))
}

/**
 * 将 MCP JSON Schema 动态映射为宽松透传的 Zod Object，保留每个属性的描述供大模型准确传参
 */
function jsonSchemaToZodObject(inputSchema?: Record<string, unknown>): z.ZodObject<any> {
  const props = (inputSchema?.properties ?? {}) as Record<
    string,
    { type?: string; description?: string; enum?: string[] }
  >
  const required = new Set<string>(Array.isArray(inputSchema?.required) ? inputSchema.required : [])
  const shape: Record<string, z.ZodTypeAny> = {}

  for (const [key, spec] of Object.entries(props)) {
    let field: z.ZodTypeAny
    if (Array.isArray(spec?.enum) && spec.enum.length > 0) {
      field = z.string()
    } else {
      switch (spec?.type) {
        case 'number':
        case 'integer':
          field = z.number()
          break
        case 'boolean':
          field = z.boolean()
          break
        case 'array':
          field = z.array(z.any())
          break
        case 'object':
          field = z.record(z.any())
          break
        default:
          field = z.any()
      }
    }
    if (spec?.description) {
      field = field.describe(spec.description)
    }
    if (!required.has(key)) {
      field = field.optional()
    }
    shape[key] = field
  }

  return z.object(shape).passthrough()
}

// 名称看起来像密钥的环境变量不传给第三方 MCP 子进程（连接器自身需要的变量应写在 spec.env 里显式传入）
const SECRET_ENV_RE = /(API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY)/i

function buildCleanMcpEnv(extra?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v !== 'string' || k === 'NODE_OPTIONS') continue
    if (SECRET_ENV_RE.test(k)) continue
    out[k] = v
  }
  for (const [k, v] of Object.entries(extra ?? {})) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

const TRANSPORT_BROKEN_RE =
  /(connection closed|not connected|epipe|broken pipe|err_stream_destroyed|eof|closed unexpectedly|transport closed)/i

function isTransportBrokenError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return TRANSPORT_BROKEN_RE.test(msg)
}

async function spawnAndHandshake(
  key: string,
  spec: RuntimeMcpServerSpec,
  timeoutMs: number
): Promise<PooledMcpEntry> {
  let transport: StdioClientTransport | null = null
  let client: Client | null = null
  let timer: NodeJS.Timeout | undefined
  try {
    transport = new StdioClientTransport({
      command: spec.command,
      args: spec.args,
      env: buildCleanMcpEnv(spec.env),
      stderr: 'pipe'
    })
    client = new Client({ name: 'design-agent-runtime', version: '1.0.0' })
    await Promise.race([
      client.connect(transport),
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error(`连接超时 (${Math.round(timeoutMs / 1000)}s)`)), timeoutMs)
      })
    ])
    clearTimeout(timer)
    const listed = await Promise.race([
      client.listTools(),
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error('拉取 MCP 工具清单超时')), timeoutMs)
      })
    ])
    clearTimeout(timer)

    const entry: PooledMcpEntry = {
      key,
      spec,
      client,
      transport,
      listedTools: listed.tools,
      refCount: 0,
      idleTimer: null,
      dead: false,
      lastUsedAt: Date.now()
    }

    const prevOnClose = client.onclose
    client.onclose = () => {
      entry.dead = true
      clearIdleTimer(entry)
      if (mcpPool.get(key) === entry) {
        mcpPool.delete(key)
      }
      prevOnClose?.()
    }

    mcpPool.set(key, entry)
    return entry
  } catch (err) {
    clearTimeout(timer)
    // 握手失败时立即关闭，不入池、不残留子进程
    try {
      if (client) await client.close()
      else await transport?.close()
    } catch {
      // ignore
    }
    throw err
  }
}

async function acquirePooledConnection(
  spec: RuntimeMcpServerSpec,
  timeoutMs = 12000,
  opts: { ignoreQuarantine?: boolean } = {}
): Promise<{ entry: PooledMcpEntry; reused: boolean }> {
  const key = computeMcpSpecKey(spec)
  const remaining = opts.ignoreQuarantine ? 0 : quarantineRemainingMs(spec.name)
  if (remaining > 0) {
    throw new McpQuarantinedError(spec.name, Date.now() + remaining)
  }

  const existing = mcpPool.get(key)
  if (existing) {
    if (!existing.dead) {
      clearIdleTimer(existing)
      existing.refCount += 1
      existing.lastUsedAt = Date.now()
      clearMcpConnectFailure(spec.name)
      return { entry: existing, reused: true }
    }
    mcpPool.delete(key)
  }

  const pending = inflightConnects.get(key)
  if (pending) {
    const entry = await pending
    if (!entry.dead) {
      clearIdleTimer(entry)
      entry.refCount += 1
      entry.lastUsedAt = Date.now()
      clearMcpConnectFailure(spec.name)
      return { entry, reused: true }
    }
  }

  const connectPromise = spawnAndHandshake(key, spec, timeoutMs)
  inflightConnects.set(key, connectPromise)
  try {
    const entry = await connectPromise
    clearIdleTimer(entry)
    entry.refCount += 1
    entry.lastUsedAt = Date.now()
    clearMcpConnectFailure(spec.name)
    return { entry, reused: false }
  } finally {
    if (inflightConnects.get(key) === connectPromise) {
      inflightConnects.delete(key)
    }
  }
}

export async function checkSingleMcpServer(
  spec: RuntimeMcpServerSpec
): Promise<{ ok: boolean; toolCount?: number; reason?: string }> {
  let acquired: { entry: PooledMcpEntry; reused: boolean } | null = null
  try {
    // 显式健康检查不受熔断限制，用户主动探测时可以恢复
    acquired = await acquirePooledConnection(spec, 10000, { ignoreQuarantine: true })
    // 复用池化连接时，真实调用一次 listTools 确认子进程和宿主通道仍然存活；若已失活则淘汰并重连一次
    if (acquired.reused) {
      let timer: NodeJS.Timeout | undefined
      try {
        const listed = await Promise.race([
          acquired.entry.client.listTools(),
          new Promise<never>((_, rej) => {
            timer = setTimeout(() => rej(new Error('MCP 存活探测超时')), 5000)
          })
        ])
        clearTimeout(timer)
        acquired.entry.listedTools = listed.tools
      } catch {
        clearTimeout(timer)
        await destroyPooledEntry(acquired.entry)
        acquired = await acquirePooledConnection(spec, 10000, { ignoreQuarantine: true })
      }
    }
    const toolCount = acquired.entry.listedTools.length
    releasePooledEntry(acquired.entry)
    return { ok: true, toolCount }
  } catch (err) {
    if (acquired) {
      await destroyPooledEntry(acquired.entry)
    }
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

/** 把 MCP 返回的图片落盘，只把路径交给模型，避免大段 base64 文本挤占上下文 */
function persistMcpImage(imageDir: string | undefined, data: string, mimeType?: string): string | null {
  if (!imageDir || !data) return null
  try {
    mkdirSync(imageDir, { recursive: true })
    const ext = mimeType?.includes('jpeg') || mimeType?.includes('jpg') ? 'jpg' : mimeType?.includes('webp') ? 'webp' : 'png'
    const filePath = join(imageDir, `mcp_${Date.now()}_${randomUUID().slice(0, 6)}.${ext}`)
    writeFileSync(filePath, Buffer.from(data, 'base64'))
    return filePath.replace(/\\/g, '/')
  } catch {
    return null
  }
}

type McpConnectResult =
  | {
      ok: true
      spec: RuntimeMcpServerSpec
      entry: PooledMcpEntry
      reused: boolean
      tools: DynamicStructuredTool[]
      prompt: string
    }
  | { ok: false; spec: RuntimeMcpServerSpec; reason: string; quarantined?: boolean }

export async function connectMcpServers(
  specs: RuntimeMcpServerSpec[],
  requireApproval: ApprovalGate,
  options: { imageDir?: string } = {}
): Promise<ConnectedMcpBundle> {
  // 用户关掉某个连接器后，它的失败计数与熔断一并清空；重新打开即从零开始
  const activeNames = new Set(specs.map((spec) => spec.name))
  for (const name of [...mcpFailureStreak.keys()]) {
    if (!activeNames.has(name)) mcpFailureStreak.delete(name)
  }
  for (const name of [...mcpQuarantinedUntil.keys()]) {
    if (!activeNames.has(name)) mcpQuarantinedUntil.delete(name)
  }

  const leasedEntries: PooledMcpEntry[] = []
  const tools: DynamicStructuredTool[] = []
  const serverPrompts: string[] = []
  const failedLines: string[] = []
  const failedServers: RuntimeMcpServerSpec[] = []

  // 各连接器并行获取（已建连的直接复用进程级连接池，免去重复 spawn + 握手）
  const connectOne = async (spec: RuntimeMcpServerSpec): Promise<McpConnectResult> => {
    try {
      const { entry, reused } = await acquirePooledConnection(spec, 12000)
      const serverTools: DynamicStructuredTool[] = []

      for (const mcpTool of entry.listedTools) {
        // 严格采用原版命名规则：<server>__<tool>，例如 sketchup__eval_ruby / blender__execute_blender_code
        const fullToolName = `${spec.name}__${mcpTool.name}`
        const schema = jsonSchemaToZodObject(mcpTool.inputSchema as Record<string, unknown>)

        serverTools.push(
          new DynamicStructuredTool({
            name: fullToolName,
            description: `[${spec.label}] ${mcpTool.description ?? mcpTool.name}`,
            schema,
            func: async (args, runManager, config) => {
              const callId = resolveToolCallId(runManager, config)
              await requireApproval(fullToolName, args as Record<string, unknown>, callId)
              let result: Awaited<ReturnType<Client['callTool']>>
              // 透传回合取消信号 + 自定义超时（SDK 默认仅 60s 兜底，无法通过「停止」中断长任务）。
              // signal 在 LangChain 的第 3 参 RunnableConfig 上（runManager 没有该字段）；
              // SDK 只有设置了 onprogress 才会下发 progressToken，resetTimeoutOnProgress 才真正生效。
              const callSignal = config?.signal instanceof AbortSignal ? config.signal : undefined
              const timeoutMs = MCP_TOOL_CALL_TIMEOUT_MS
              result = await entry.client.callTool(
                { name: mcpTool.name, arguments: args as Record<string, unknown> },
                undefined,
                {
                  signal: callSignal,
                  timeout: timeoutMs,
                  resetTimeoutOnProgress: true,
                  onprogress: () => {}
                }
              ).catch((callErr) => {
                if (entry.dead || isTransportBrokenError(callErr)) {
                  void destroyPooledEntry(entry)
                }
                throw callErr
              })
              const contentArr = Array.isArray(result.content) ? result.content : []
              const texts = contentArr
                .map((c: any) => {
                  if (c.type === 'text') return String(c.text ?? '')
                  if (c.type === 'image' && typeof c.data === 'string') {
                    const saved = persistMcpImage(options.imageDir, c.data, c.mimeType)
                    return saved
                      ? `[图片已保存：${saved}，需要查看时可用 read_file 读取]`
                      : '[返回了一张图片，但保存失败]'
                  }
                  return JSON.stringify(c)
                })
                .join('\n')
              if (result.isError) {
                throw new Error(texts || 'MCP 工具返回错误')
              }
              return texts || '执行成功'
            }
          })
        )
      }
      return {
        ok: true,
        spec,
        entry,
        reused,
        tools: serverTools,
        prompt: `- **${spec.name}** (${spec.label})：${spec.description}（已就绪，共 ${entry.listedTools.length} 个工具）`
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      const quarantined =
        err instanceof McpQuarantinedError ? true : recordMcpConnectFailure(spec.name)
      return { ok: false, spec, reason, quarantined }
    }
  }

  const results = await Promise.all(specs.map((spec) => connectOne(spec)))

  for (const res of results) {
    if (res.ok) {
      leasedEntries.push(res.entry)
      tools.push(...res.tools)
      serverPrompts.push(res.prompt)
      continue
    }
    const { spec, reason, quarantined } = res
    const prevHost = spec.hostState
    const state =
      prevHost?.state === 'plugin-missing' || prevHost?.state === 'host-not-running'
        ? prevHost.state
        : 'handshake-failed'
    const attribution =
      state === 'plugin-missing'
        ? prevHost?.reason || `${spec.label} 宿主插件未安装或未启用`
        : state === 'host-not-running'
          ? prevHost?.reason || `${spec.label} 宿主软件未启动`
          : prevHost?.hostRunning
            ? `${spec.label} 进程运行中，但 MCP 端口握手失败/超时`
            : `${spec.label} MCP 握手失败（${reason}）`

    failedLines.push(
      `- ${spec.name} (${spec.label})：连接失败 [hostState=${state}] — ${attribution}（详情：${reason}）${
        quarantined ? '（连续失败已达上限，已暂停自动重连 10 分钟；请用户检查宿主后手动重新启用）' : ''
      }`
    )
    failedServers.push({
      ...spec,
      hostState: {
        state,
        hostRunning: prevHost?.hostRunning,
        pluginInstalled: prevHost?.pluginInstalled,
        reason: attribution
      }
    })
  }

  const promptSections: string[] = []
  if (serverPrompts.length > 0) {
    promptSections.push(`<mcp-servers>\n已启用的本机设计软件连接器：\n${serverPrompts.join('\n')}\n</mcp-servers>`)
  }
  if (failedLines.length > 0) {
    promptSections.push(`<mcp-status>\n本轮未能启动的连接器：\n${failedLines.join('\n')}\n</mcp-status>`)
  }

  let released = false
  return {
    tools,
    serverPrompts: promptSections,
    failedServers,
    closeAll: async () => {
      if (released) return
      released = true
      for (const entry of leasedEntries) {
        releasePooledEntry(entry)
      }
    }
  }
}

/**
 * 对齐原版 DeferredToolFilter + mcp_tools / tool_search：
 * 当同时开启多个三维软件导致 MCP 工具 > 15 个时，只暴露检索/按需加载工具，避免撑爆主模型上下文。
 */
export function createDeferredMcpTools(
  mcpTools: DynamicStructuredTool[],
  activeToolsRef: DynamicStructuredTool[]
): { initialTools: DynamicStructuredTool[]; summaryHint: string } {
  if (mcpTools.length <= 15) {
    return { initialTools: mcpTools, summaryHint: '' }
  }

  const toolMap = new Map(mcpTools.map((t) => [t.name, t]))

  const listMcpTools = new DynamicStructuredTool({
    name: TOOL_NAMES.MCP_TOOLS,
    description:
      '按连接器名或关键词检索当前已连接的本地软件 MCP 工具列表（返回 tool_name 与简短功能说明）。如需实际调用某工具，请再用 tool_search 将其加载激活。',
    schema: z.object({
      query: z.string().optional().describe('关键词或软件前缀，如 sketchup、blender、wall、render；留空列出概览')
    }),
    func: async ({ query }) => {
      const q = (query ?? '').trim().toLowerCase()
      const matched = mcpTools.filter((t) => {
        if (!q) return true
        return t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)
      })
      const items = matched.slice(0, 30).map((t) => ({
        name: t.name,
        description: t.description.slice(0, 120)
      }))
      return JSON.stringify({ totalMatched: matched.length, tools: items }, null, 2)
    }
  })

  const loadMcpTool = new DynamicStructuredTool({
    name: TOOL_NAMES.TOOL_SEARCH,
    description:
      '按名称按需加载激活指定的 MCP 工具（支持一次加载 1~8 个），加载完成后下一轮即可直接调用这些工具。',
    schema: z.object({
      names: z.array(z.string().min(1)).min(1).max(8).describe('要加载激活的完整 MCP 工具名列表')
    }),
    func: async ({ names }) => {
      const loaded: string[] = []
      const missing: string[] = []
      for (const n of names) {
        const target = toolMap.get(n)
        if (!target) {
          missing.push(n)
          continue
        }
        if (!activeToolsRef.some((existing) => existing.name === n)) {
          activeToolsRef.push(target)
        }
        loaded.push(n)
      }
      return JSON.stringify({ loaded, missing }, null, 2)
    }
  })

  return {
    initialTools: [listMcpTools, loadMcpTool],
    summaryHint: `\n（注：当前已连接 ${mcpTools.length} 个 MCP 软件工具，已启用按需延迟加载；请先调用 mcp_tools 检索并用 tool_search 激活需要使用的工具名。）`
  }
}
