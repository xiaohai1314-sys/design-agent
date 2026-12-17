/** MCP 宿主状态、服务器描述与熔断条目（由 protocol.ts 统一转出）。 */
export interface McpHostState {
  state: 'ready' | 'plugin-missing' | 'host-not-running' | 'handshake-failed'
  hostRunning?: boolean
  pluginInstalled?: boolean
  reason?: string
}

export interface RuntimeMcpServerSpec {
  name: string
  label: string
  description: string
  command: string
  args: string[]
  env?: Record<string, string>
  hostState?: McpHostState
}

/** 运行时侧 MCP 熔断状态（同一连接器连续握手失败后暂停重连） */
export interface McpQuarantineEntry {
  name: string
  /** 熔断到期时间戳（ms） */
  until: number
  /** 查询时刻的剩余毫秒数 */
  remainingMs: number
}
