import { utilityProcess, type UtilityProcess } from 'electron'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { appLog, logRuntimePipe } from './appLogger'
import { buildChildEnv, redactSecrets } from '@shared/childEnv'
import type {
  DirectImageProgress,
  McpQuarantineEntry,
  ModelProviderProfile,
  RuntimeInbound,
  RuntimeMcpServerSpec,
  RuntimeOutbound
} from '@shared/protocol'
import type { DirectImageResult, ForceCompactResult, SideAskPayload, SideAskResult } from '@shared/ipc'

export class AgentRuntimeHost extends EventEmitter {
  private child: UtilityProcess | null = null
  /** 在飞的直连出图：threadId → requestId（供「停止」定位） */
  private directImageInFlight = new Map<string, string>()
  /** 直连出图分步进度转发：requestId → 回调（批量模式在运行时侧边生成边推送） */
  private directImageProgress = new Map<string, (progress: DirectImageProgress) => void>()
  private ready = false
  private queue: RuntimeInbound[] = []
  private disposing = false
  private pendingMcpChecks = new Map<
    string,
    (res: { ok: boolean; toolCount?: number; reason?: string }) => void
  >()
  /** 强制压缩 / 旁问的请求-响应等待表（与 mcp_check 同款模式，按 requestId 对账） */
  private pendingReplies = new Map<string, (msg: RuntimeOutbound) => void>()

  constructor(
    private readonly options: {
      skillsRoot: string
      skillsOverlayRoot?: string
      presetsRoot: string
      workspacesDir: string
      runtimeDir: string
      userDataDir?: string
      /** 主进程解析出的代理环境变量（NODE_USE_ENV_PROXY / HTTP(S)_PROXY / NO_PROXY） */
      proxyEnv?: Record<string, string>
    }
  ) {
    super()
  }

  get running(): boolean {
    return Boolean(this.child) && !this.disposing
  }

  /** runtime worker 是否已完成 ready 握手（打包冒烟模式用） */
  isReady(): boolean {
    return this.ready
  }

  ensureStarted(): void {
    if (this.child || this.disposing) return
    const runtimeEntry = join(__dirname, 'runtime.js')
    const proc = utilityProcess.fork(runtimeEntry, [], {
      serviceName: 'design-agent-runtime',
      stdio: 'pipe',
      // 密钥隔离：runtime 只通过消息拿模型配置，进程环境里不保留任何 API Key / Token
      env: buildChildEnv(process.env, {
        LANG: 'C.UTF-8',
        LC_ALL: 'C.UTF-8',
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        DESIGN_AGENT_SKILLS_ROOT: this.options.skillsRoot,
        DESIGN_AGENT_SKILLS_OVERLAY_ROOT: this.options.skillsOverlayRoot ?? '',
        DESIGN_AGENT_PRESETS_ROOT: this.options.presetsRoot,
        DESIGN_AGENT_WORKSPACES_DIR: this.options.workspacesDir,
        DESIGN_AGENT_RT_DIR: this.options.runtimeDir,
        DESIGN_AGENT_GLOBAL_PREFS: this.options.userDataDir
          ? join(this.options.userDataDir, 'global-preferences.md')
          : '',
        DESIGN_AGENT_PRICE_LIBRARY: this.options.userDataDir
          ? join(this.options.userDataDir, 'price-library.json')
          : '',
        ...(this.options.proxyEnv ?? {})
      })
    })

    this.child = proc
    this.ready = false

    proc.stdout?.on('data', (chunk: Buffer) => {
      const text = redactSecrets(chunk.toString('utf8'))
      process.stdout.write(`[runtime] ${text}`)
      logRuntimePipe('stdout', text)
    })
    proc.stderr?.on('data', (chunk: Buffer) => {
      const text = redactSecrets(chunk.toString('utf8'))
      process.stderr.write(`[runtime:err] ${text}`)
      logRuntimePipe('stderr', text)
    })

    proc.on('message', (data: unknown) => {
      const msg = data as RuntimeOutbound
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'ready') {
        this.ready = true
        while (this.queue.length > 0) {
          const next = this.queue.shift()!
          proc.postMessage(next)
        }
        return
      }
      if (msg.type === 'mcp_check_done') {
        const cb = this.pendingMcpChecks.get(msg.requestId)
        if (cb) {
          this.pendingMcpChecks.delete(msg.requestId)
          cb({ ok: msg.ok, toolCount: msg.toolCount, reason: msg.reason })
        }
        return
      }
      if (msg.type === 'mcp_quarantine') {
        const cb = msg.requestId ? this.pendingReplies.get(msg.requestId) : undefined
        if (cb && msg.requestId) {
          this.pendingReplies.delete(msg.requestId)
          cb(msg)
        }
        // 主动推送同样转发给渲染进程，连接器面板才能实时显示「已暂停」
        this.emit('outbound', msg)
        return
      }
      if (msg.type === 'direct_image_progress') {
        this.directImageProgress.get(msg.requestId)?.(msg.progress)
        return
      }
      if (msg.type === 'force_compact_done' || msg.type === 'side_answer' || msg.type === 'direct_image_done') {
        const cb = this.pendingReplies.get(msg.requestId)
        if (cb) {
          this.pendingReplies.delete(msg.requestId)
          cb(msg)
        }
        return
      }
      this.emit('outbound', msg)
    })

    proc.on('exit', (code) => {
      if (this.child === proc) {
        this.child = null
        this.ready = false
      }
      // 进程退出后，等待中的连接检测不会再有回音，直接以失败结束
      for (const [id, cb] of this.pendingMcpChecks) {
        this.pendingMcpChecks.delete(id)
        cb({ ok: false, reason: '智能体进程已退出' })
      }
      for (const [id, cb] of this.pendingReplies) {
        this.pendingReplies.delete(id)
        this.directImageProgress.delete(id)
        cb({ type: 'side_answer', requestId: id, threadId: '', ok: false, error: '智能体进程已退出' })
      }
      if (!this.disposing) {
        appLog.error('runtimeHost', `agent-runtime exited with code ${code}, will respawn on next message.`, { code })
        console.warn(`[main] agent-runtime exited with code ${code}, will respawn on next message.`)
        // R5：通知主进程把仍在运行中的任务标记为中断，避免界面一直停在“运行中”
        this.emit('crashed', code)
      }
    })
  }

  send(msg: RuntimeInbound): void {
    this.ensureStarted()
    if (this.child && this.ready) {
      this.child.postMessage(msg)
    } else {
      this.queue.push(msg)
    }
  }

  checkMcpServer(spec: RuntimeMcpServerSpec): Promise<{ ok: boolean; toolCount?: number; reason?: string }> {
    const requestId = randomUUID()
    return new Promise((resolveCheck) => {
      const timer = setTimeout(() => {
        this.pendingMcpChecks.delete(requestId)
        resolveCheck({ ok: false, reason: '检测连接超时' })
      }, 15000)
      this.pendingMcpChecks.set(requestId, (res) => {
        clearTimeout(timer)
        resolveCheck(res)
      })
      this.send({ type: 'mcp_check', requestId, server: spec })
    })
  }

  /**
   * 查询 / 解除运行时侧 MCP 熔断（连续握手失败后暂停重连）。
   * 运行时就绪前不做等待：直接返回空快照，避免打开面板时卡住。
   */
  getMcpQuarantine(): Promise<McpQuarantineEntry[]> {
    if (!this.running) return Promise.resolve([])
    const requestId = randomUUID()
    return new Promise((resolveEntries) => {
      const timer = setTimeout(() => {
        this.pendingReplies.delete(requestId)
        resolveEntries([])
      }, 3000)
      this.pendingReplies.set(requestId, (msg) => {
        clearTimeout(timer)
        resolveEntries(msg.type === 'mcp_quarantine' ? msg.entries : [])
      })
      this.send({ type: 'mcp_quarantine_get', requestId })
    })
  }

  /** 解除熔断；缺省 name 时清空全部。返回解除后的快照 */
  resetMcpQuarantine(name?: string): Promise<McpQuarantineEntry[]> {
    if (!this.running) return Promise.resolve([])
    const requestId = randomUUID()
    return new Promise((resolveEntries) => {
      const timer = setTimeout(() => {
        this.pendingReplies.delete(requestId)
        resolveEntries([])
      }, 3000)
      this.pendingReplies.set(requestId, (msg) => {
        clearTimeout(timer)
        resolveEntries(msg.type === 'mcp_quarantine' ? msg.entries : [])
      })
      this.send({ type: 'mcp_quarantine_reset', requestId, name })
    })
  }

  /** 画布直连出图（与 mcp_check 同款请求-回执）；超时后发取消（批量生成模式放宽到 10 分钟） */
  directImage(
    payload: Omit<Extract<RuntimeInbound, { type: 'direct_image' }>, 'type' | 'requestId'>,
    threadId: string,
    onProgress?: (progress: DirectImageProgress) => void
  ): Promise<DirectImageResult> {
    const requestId = randomUUID()
    this.directImageInFlight.set(threadId, requestId)
    if (onProgress) this.directImageProgress.set(requestId, onProgress)
    const batchMode =
      payload.mode === 'layerSplit' ||
      payload.mode === 'multiAngle' ||
      payload.mode === 'storyboard' ||
      payload.mode === 'furnitureThreeView'
    const timeoutMs = batchMode ? 600000 : 300000
    const timeoutMin = Math.round(timeoutMs / 60000)
    return new Promise((resolveReply) => {
      const timer = setTimeout(() => {
        this.pendingReplies.delete(requestId)
        this.directImageProgress.delete(requestId)
        this.directImageInFlight.delete(threadId)
        this.send({ type: 'direct_image_cancel', requestId })
        resolveReply({ ok: false, error: `直连出图超时（${timeoutMin} 分钟）` })
      }, timeoutMs)
      this.pendingReplies.set(requestId, (msg) => {
        clearTimeout(timer)
        this.directImageProgress.delete(requestId)
        this.directImageInFlight.delete(threadId)
        if (msg.type === 'direct_image_done') {
          resolveReply({
            ok: msg.ok,
            paths: msg.paths,
            channelName: msg.channelName,
            model: msg.model,
            usedRefCount: msg.usedRefCount,
            requestedRefCount: msg.requestedRefCount,
            note: msg.note,
            error: msg.error
          })
        } else {
          resolveReply({ ok: false, error: '智能体进程已退出' })
        }
      })
      this.send({ type: 'direct_image', requestId, ...payload })
    })
  }

  /** 用户点「停止」：给运行时下发取消，回执由 pendingReplies 正常结算 */
  cancelDirectImage(threadId: string): void {
    const requestId = this.directImageInFlight.get(threadId)
    if (!requestId) return
    this.send({ type: 'direct_image_cancel', requestId })
  }

  /** 手动强制压缩某任务的上下文（运行时既有压缩机制，force 触发）；超时 70 秒（摘要生成较慢） */
  forceCompact(payload: {
    threadId: string
    rootDir: string
    transcriptPath?: string
    modelProfile: ModelProviderProfile
  }): Promise<ForceCompactResult> {
    const requestId = randomUUID()
    return new Promise((resolveReply) => {
      const timer = setTimeout(() => {
        this.pendingReplies.delete(requestId)
        resolveReply({ ok: false, compacted: false, reason: '压缩超时，运行时没有回音' })
      }, 70000)
      this.pendingReplies.set(requestId, (msg) => {
        clearTimeout(timer)
        if (msg.type === 'force_compact_done') {
          resolveReply({ ok: msg.ok, compacted: msg.compacted, archivePath: msg.archivePath, reason: msg.reason })
        } else {
          resolveReply({ ok: false, compacted: false, reason: '智能体进程已退出' })
        }
      })
      this.send({ type: 'force_compact', requestId, ...payload })
    })
  }

  /** 旁问：一次性模型调用（带主会话只读上下文摘要），不写入主任务 turns */
  sideAsk(payload: SideAskPayload & { modelProfile: ModelProviderProfile }): Promise<SideAskResult> {
    const requestId = randomUUID()
    return new Promise((resolveReply) => {
      const timer = setTimeout(() => {
        this.pendingReplies.delete(requestId)
        resolveReply({ ok: false, error: '旁问超时，运行时没有回音' })
      }, 60000)
      this.pendingReplies.set(requestId, (msg) => {
        clearTimeout(timer)
        if (msg.type === 'side_answer') {
          resolveReply({ ok: msg.ok, text: msg.text, error: msg.error })
        } else {
          resolveReply({ ok: false, error: '智能体进程已退出' })
        }
      })
      this.send({
        type: 'side_question',
        requestId,
        threadId: payload.threadId,
        question: payload.question,
        history: payload.history,
        contextDigest: payload.contextDigest,
        modelProfile: payload.modelProfile
      })
    })
  }

  dispose(): Promise<void> {
    this.disposing = true
    const child = this.child
    this.child = null
    if (!child) return Promise.resolve()
    // 先请运行时关闭池化的 MCP 子进程再退出：Windows 上 kill 是 TerminateProcess，不会触发 SIGTERM 清理
    return new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }
      child.once('exit', finish)
      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          // ignore
        }
        finish()
      }, 400)
      timer.unref?.()
      try {
        child.postMessage({ type: 'shutdown' } satisfies RuntimeInbound)
      } catch {
        // 进程已退出时直接结束等待
        finish()
      }
    })
  }
}
