import type { AgentRuntimeHost } from './runtimeHost'
import type { LocalAppStore } from './store'
import type { ResourceProvisionReport } from './resourceProvision'
import { runSmokeMode } from './smokeMode'
import type { ModelProviderProfile, RuntimeInbound, RuntimeOutbound } from '@shared/protocol'
import { createConnection } from 'node:net'
import { URL } from 'node:url'

/** 探测 baseUrl 主机端口是否可连（1.5s 超时）：冒烟自识别活渠道，不指定、不发真实请求 */
function probeReachable(baseUrl: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const u = new URL(baseUrl)
      const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80)
      const socket = createConnection({ host: u.hostname, port })
      const done = (ok: boolean): void => {
        socket.destroy()
        resolve(ok)
      }
      socket.setTimeout(1500, () => done(false))
      socket.once('connect', () => done(true))
      socket.once('error', () => done(false))
    } catch {
      resolve(false)
    }
  })
}

/**
 * 渠道自识别：按优先级选第一个 baseUrl 可连的 profile（active 优先，其余按存序）；
 * 全部不可连返回 null。本机中转（127.0.0.1）没启动就是连不上，跳过换下一个。
 */
async function pickLiveProfile(profiles: ModelProviderProfile[], activeId: string | null): Promise<ModelProviderProfile | null> {
  const ordered = [
    ...profiles.filter((p) => p.id === activeId),
    ...profiles.filter((p) => p.id !== activeId)
  ]
  for (const p of ordered) {
    if (!p.apiKey?.trim() || !p.model?.trim()) continue
    if (await probeReachable(p.baseUrl)) return p
  }
  return null
}

/**
 * 冒烟模式执行体（从 main/index.ts 外移以守住 600 行冻结线）。
 * 与 AgentSend handler 走同一 runtimeHost.send 路径发首轮消息。
 */
export function runSmoke(deps: {
  runtimeHost: AgentRuntimeHost
  getStore: () => LocalAppStore
  resourcesDir: string
  /** 启动体检已产出的报告：直接进冒烟摘要，资源判定与日志同源 */
  resourceReport?: ResourceProvisionReport
  mainWindowReady: () => boolean
}): void {
  const { runtimeHost, getStore, resourcesDir, resourceReport, mainWindowReady } = deps
  void runSmokeMode({
    resourcesDir,
    mainWindowReady,
    resourceReport,
    ensureRuntime: () =>
      new Promise<boolean>((resolve, reject) => {
        if (!runtimeHost.running) {
          reject(new Error('runtimeHost 未启动'))
          return
        }
        const deadline = Date.now() + 55000
        const timer = setInterval(() => {
          if (runtimeHost.isReady()) {
            clearInterval(timer)
            resolve(true)
          } else if (Date.now() > deadline || !runtimeHost.running) {
            clearInterval(timer)
            reject(new Error('runtime ready 轮询超时或进程已退出'))
          }
        }, 500)
      }),
    sendFirstMessage: async () => {
      const store = getStore()
      const threadId = `smoke_${Date.now()}`
      const events: RuntimeOutbound[] = []
      const onEvent = (event: RuntimeOutbound) => {
        if ('threadId' in event && event.threadId === threadId) events.push(event)
      }
      runtimeHost.on('outbound', onEvent)
      try {
        const modelSettings = store.getModelSettings()
        const smokeKey = process.env.DESIGN_AGENT_SMOKE_KEY ?? ''
        if (modelSettings.profiles.length === 0 && smokeKey) {
          // 冒烟环境无已存 Key：注入一个临时 profile（不落盘，仅本轮内存）
          modelSettings.profiles.push({
            id: 'smoke-profile',
            label: 'Smoke Test',
            protocol: 'openai',
            baseUrl: process.env.DESIGN_AGENT_SMOKE_BASE_URL ?? 'https://api.openai.com/v1',
            apiKey: smokeKey,
            model: process.env.DESIGN_AGENT_SMOKE_MODEL ?? 'gpt-4o-mini',
            subagentModel: '',
            supportsThinking: false,
            maxOutputTokens: 1024
          })
          modelSettings.activeProfileId = 'smoke-profile'
        }
        // 渠道自识别：active 优先，逐个探测连通性，第一个活的发真实请求；
        // 全死仍发 active（拿到真实 error 也算链路事件到达，判定走 gotStreamEvents）
        const live = await pickLiveProfile(modelSettings.profiles, modelSettings.activeProfileId)
        const chosen = live ?? modelSettings.profiles.find((p) => p.id === modelSettings.activeProfileId) ?? modelSettings.profiles[0]
        if (live) {
          process.stdout.write(`[smoke] 自识别渠道: ${chosen.label} (${chosen.baseUrl})\n`)
        } else {
          process.stdout.write('[smoke] 无可用渠道（全部不可连），走降级判定\n')
        }
        // 与 AgentSend handler 相同的装配：登记临时任务（workspace 正规分配）+ 写 transcript 首轮。
        // 缺这两步 runtime 拿不到有效 transcriptPath 会静默退场（曾导致冒烟恒 FAIL）。
        const task = store.getTask(threadId) ?? store.createTask({
          id: threadId,
          title: '打包冒烟测试',
          projectId: null,
          rootDir: store.getDefaultWorkspaceRoot()
        })
        const requestId = `smoke_req_${Date.now()}`
        store.appendUserTurn({
          threadId: task.id,
          requestId,
          text: '请回复"冒烟测试通过"四个字，不要执行任何工具。'
        })
        runtimeHost.send({
          type: 'chat',
          requestId,
          threadId: task.id,
          text: '请回复"冒烟测试通过"四个字，不要执行任何工具。',
          rootDir: task.rootDir,
          projectId: task.projectId,
          transcriptPath: store.getTranscriptPath(task.id),
          permissionMode: store.getPermissionMode(),
          modelProfile: chosen,
          profile: 'default'
        } as unknown as RuntimeInbound)
        // 等 token 或终态事件
        return await new Promise<{ ok: boolean; gotStreamEvents: boolean; error?: string }>((resolve) => {
          const deadline = Date.now() + 110000
          const timer = setInterval(() => {
            const hasEvents = events.some((e) => e.type === 'token' || e.type === 'done' || e.type === 'error')
            if (hasEvents || Date.now() > deadline) {
              clearInterval(timer)
              const gotStreamEvents = events.some((e) => e.type === 'token')
              const terminal = events.find((e) => e.type === 'done' || e.type === 'error')
              resolve({
                ok: Boolean(terminal && terminal.type === 'done'),
                gotStreamEvents,
                error: terminal?.type === 'error' ? terminal.message : undefined
              })
            }
          }, 500)
        })
      } finally {
        runtimeHost.off('outbound', onEvent)
      }
    }
  })
}
