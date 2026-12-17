/** 联网检索配置与结果类型（由 protocol.ts 统一转出）。 */
export interface WebSearchConfig {
  enabled: boolean
  provider: 'duckduckgo' | 'bing' | 'tavily' | 'bocha'
  apiKey?: string
}

export interface WebSearchResultItem {
  title: string
  url: string
  snippet: string
}

export interface WebSearchToolData {
  kind: 'web_search'
  query: string
  provider: string
  results: WebSearchResultItem[]
}
