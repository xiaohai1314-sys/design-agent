import { app } from 'electron'
import { appLog } from './appLogger'
import { initSystemProxy } from './networkProxy'
import { buildTrustedRendererConfig, installIpcSenderGuard } from './ipc/trust'

/**
 * 启动期网络与 IPC 安全初始化（须在注册 IPC handler 之前调用）：
 * - 系统代理：Electron session 跟随系统，解析结果写入环境变量并交给 runtime；
 * - IPC 来源校验：只接受应用自身渲染页面（dev server 同源 / 打包后的 renderer/index.html）。
 */
export async function initStartupSecurity(options: {
  rendererHtmlPath: string
  devServerUrl?: string
}): Promise<void> {
  const proxy = await initSystemProxy()
  appLog.info('network', 'proxy initialized', {
    source: proxy.source,
    proxyUrl: proxy.proxyUrl ? 'configured' : 'direct'
  })
  installIpcSenderGuard(
    buildTrustedRendererConfig({
      packaged: app.isPackaged,
      devServerUrl: options.devServerUrl,
      rendererHtmlPath: options.rendererHtmlPath
    })
  )
}
