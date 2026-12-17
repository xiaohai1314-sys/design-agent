/** 单轮用量统计（从 protocol.ts 拆出，避免协议主文件继续膨胀） */
export interface TurnUsageStats {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  totalTokens: number
  modelCalls: number
  /** 最后一次模型调用的 inputTokens：上下文用量显示用它（整轮累计会把多调用轮次虚高成 100%） */
  lastInputTokens?: number
  model?: string
}
