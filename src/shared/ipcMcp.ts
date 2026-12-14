/** MCP 连接器状态与更新检查的共享类型。由 ipc.ts 统一转出。 */
export interface McpConnectorInfo {
  name: string
  label: string
  requirement: string
  description: string
  enabled: boolean
  available: boolean
  hostInstalled: boolean
  hostPath?: string
  /** 从安装路径解析出的宿主版本（如 2024 / 8 / 4.2），解析不出时为空 */
  hostVersion?: string
  /** 宿主版本低于连接器支持的最低版本时为 true */
  hostOutdated?: boolean
  hostMinVersion?: string
  hostRunning: boolean
  canInstallPlugin: boolean
  pluginInstalled?: boolean
  /** 宿主插件应放置的目录（有值时可在界面上一键打开） */
  pluginTargetDir?: string
  /** 内置连接器包版本（.design-agent-mcp.json） */
  packageVersion?: string
  statusText: string
}

export interface McpUpdateEntry {
  name: string
  label: string
  current?: string
  latest: string
  notes?: string
}

export interface McpUpdateCheckResult {
  /** 是否配置了更新源（DESIGN_AGENT_MCP_INDEX_URL） */
  configured: boolean
  indexUrl?: string
  checkedAt?: string
  updates: McpUpdateEntry[]
  error?: string
}
