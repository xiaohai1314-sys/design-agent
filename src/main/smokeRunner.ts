import type { AgentRuntimeHost } from './runtimeHost'
import type { LocalAppStore } from './store'
import type { ResourceProvisionReport } from './resourceProvision'
import { runSmokeMode } from './smokeMode'
import type { RuntimeInbound, RuntimeOutbound } from '@shared/protocol'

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
        // 直接经 runtimeHost 发送（与 AgentSend handler 的最终路径一致）
        runtimeHost.send({
          type: 'agent_send',
          requestId: `smoke_req_${Date.now()}`,
          threadId,
          text: '请回复"冒烟测试通过"四个字，不要执行任何工具。',
          modelProfile: modelSettings.profiles.find((p) => p.id === modelSettings.activeProfileId) ?? modelSettings.profiles[0]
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
