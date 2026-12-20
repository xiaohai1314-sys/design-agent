import { app } from 'electron'
import { findDebugSwitches, isDevToolsShortcut } from './security'

/**
 * 打包版调试防护：
 * - 拒绝携带 --inspect / --inspect-brk / --remote-debugging-* 启动；
 * - 拦截所有窗口的 DevTools 快捷键，并在开发者工具被打开时立即关闭。
 * 返回是否因调试启动参数阻止了本次启动。
 */
export function installProductionHardening(): boolean {
  if (!app.isPackaged) return false
  // 通过 NODE_OPTIONS 注入 --inspect 等参数时 argv 里不会出现，需一并检查
  const nodeOptions = (process.env.NODE_OPTIONS ?? '').trim()
  const inspectTargets = nodeOptions
    ? [...process.argv, ...nodeOptions.split(/\s+/).filter(Boolean)]
    : process.argv
  const blocked = findDebugSwitches(inspectTargets)
  if (blocked.length > 0) {
    console.error(`[security] 打包版禁止调试启动参数：${blocked.join(' ')}`)
    app.exit(1)
    return true
  }
  app.on('web-contents-created', (_event, contents) => {
    contents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && isDevToolsShortcut(input)) event.preventDefault()
    })
    contents.on('devtools-opened', () => {
      try {
        contents.closeDevTools()
      } catch {
        // 窗口已销毁时忽略
      }
    })
  })
  return false
}
