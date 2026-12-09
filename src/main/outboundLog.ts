import {
  installOutboundMonitor,
  normalizeOutboundMethod,
  pushOutbound,
  sanitizeOutboundUrl,
  type OutboundRecord,
  type OutboundSource
} from '@shared/outboundLog'

let records: OutboundRecord[] = []

export function recordOutbound(
  source: OutboundSource,
  url: string,
  method = 'GET',
  at = Date.now()
): OutboundRecord | null {
  const clean = sanitizeOutboundUrl(url)
  if (!clean) return null
  const record: OutboundRecord = {
    at,
    source,
    method: normalizeOutboundMethod(method),
    ...clean
  }
  records = pushOutbound(records, record)
  return record
}

export function listOutboundRecords(): OutboundRecord[] {
  return [...records]
}

export function clearOutboundRecords(): void {
  records = []
}

// 主进程内的 fetch（模型下载、语料更新等）统一记录；electron-updater 走自己的
// transport，由 updateService 显式登记。
installOutboundMonitor((url, method) => recordOutbound('main', url, method))
