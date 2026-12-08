#!/usr/bin/env node
/**
 * 生图渠道配置体检（只读，不打印任何 Key 内容）：
 * 判断当前机器上的 app-settings.json 是否已具备跑「真实渠道出图验证」的条件。
 *
 * 用法：node scripts/check-image-config.mjs
 * 退出码：0 = 已配置可用渠道；1 = 未配置（需要先在应用内设置页添加）
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const settingsPath = join(process.env.APPDATA || '', 'design-agent-desktop', 'app-settings.json')

const mask = (secret) => (secret ? `已填(${String(secret).length} 字符)` : '空')

if (!existsSync(settingsPath)) {
  console.log(`未找到配置文件：${settingsPath}`)
  console.log('结论：请先启动应用，在设置页添加生图渠道并保存。')
  process.exit(1)
}

let settings
try {
  settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
} catch (err) {
  console.log(`配置文件解析失败：${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}

const model = settings.modelSettings ?? {}
const profiles = model.profiles ?? []
const imageGen = model.imageGen ?? {}
const channels = (imageGen.channels ?? []).filter((c) => c?.enabled !== false)

console.log(`配置文件：${settingsPath}`)
console.log(`主对话模型：${profiles.length} 个配置，当前激活 ${model.activeProfileId || '（未选择）'}`)
profiles.forEach((p) => {
  console.log(`  - ${p.label || p.model || p.id}｜协议 ${p.protocol || '-'}｜Key ${mask(p.apiKey)}`)
})

console.log(`生图总开关：${imageGen.enabled ? '已启用' : '未启用'}`)
console.log(`生图渠道：${channels.length} 个`)
channels.forEach((c, i) => {
  const keyState = c.protocol === 'controlnet' ? '免 Key' : mask(c.apiKey || c.ccUid)
  console.log(
    `  ${i + 1}. ${c.name || c.id}｜协议 ${c.protocol || '-'}｜模型 ${c.model || '-'}` +
      `｜Key ${keyState}｜参考图上限 ${c.maxRefImages ?? (c.protocol === 'ark' ? 10 : 1)}`
  )
})

const usable = imageGen.enabled && channels.length > 0
console.log('')
if (usable) {
  console.log('结论：可跑真实渠道验证（会消耗额度，建议单次 ≤6 请求）。')
  process.exit(0)
}
console.log('结论：尚不可跑——需要「生图总开关启用 + 至少 1 个渠道有 Key」。')
process.exit(1)
