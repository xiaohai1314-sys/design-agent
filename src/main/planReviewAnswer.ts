import type { PlanReviewAnswer } from '@shared/protocol'

/** 平面审核回复来自渲染进程：确认时的 plan 必须是对象、不超过 8MB；重新识别的图层表只收字符串数组 */
export function sanitizePlanReviewAnswer(raw: PlanReviewAnswer): PlanReviewAnswer {
  if (raw?.action === 'confirm') {
    const plan = raw.plan
    if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('审核结果不是有效的 plan.json')
    if (JSON.stringify(plan).length > 8 * 1024 * 1024) throw new Error('审核结果超过 8MB')
    return { action: 'confirm', plan }
  }
  if (raw?.action === 'reextract') {
    const roles = ['wall', 'door', 'window', 'column', 'room', 'axis', 'stair', 'railing', 'ground', 'canopy', 'trim']
    const layers: Record<string, string[]> = {}
    for (const role of roles) {
      const names = (raw.layers ?? {})[role]
      if (Array.isArray(names)) {
        layers[role] = names.filter((n): n is string => typeof n === 'string' && n.length > 0 && n.length < 256).slice(0, 64)
      }
    }
    return { action: 'reextract', layers }
  }
  return { action: 'cancel' }
}
