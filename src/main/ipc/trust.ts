import { ipcMain } from 'electron'
import { isTrustedIpcSender, type TrustedRendererConfig } from '@shared/ipcTrust'

export {
  buildTrustedRendererConfig,
  isTrustedIpcSender,
  isTrustedRendererUrl,
  type TrustedRendererConfig
} from '@shared/ipcTrust'

type IpcListener = (event: unknown, ...args: unknown[]) => unknown

/**
 * 统一包装 ipcMain.handle / handleOnce / on / once：来源不可信的调用直接拒绝
 * （handle 系列抛错，on 系列静默丢弃）。必须在注册任何 IPC handler 之前调用一次。
 */
export function installIpcSenderGuard(config: TrustedRendererConfig): void {
  const ipc = ipcMain as unknown as {
    handle: (channel: string, listener: IpcListener) => void
    handleOnce: (channel: string, listener: IpcListener) => void
    on: (channel: string, listener: IpcListener) => unknown
    once: (channel: string, listener: IpcListener) => unknown
  }
  const originalHandle = ipc.handle.bind(ipcMain)
  const originalHandleOnce = ipc.handleOnce.bind(ipcMain)
  const originalOn = ipc.on.bind(ipcMain)
  const originalOnce = ipc.once.bind(ipcMain)

  const wrapHandle = (
    original: (channel: string, listener: IpcListener) => void
  ): ((channel: string, listener: IpcListener) => void) => {
    return (channel, listener) =>
      original(channel, (event, ...args) => {
        if (!isTrustedIpcSender(event as { senderFrame?: { url?: string } | null }, config)) {
          throw new Error(`拒绝来自非受信页面的 IPC 调用：${channel}`)
        }
        return listener(event, ...args)
      })
  }

  const wrapOn = (
    original: (channel: string, listener: IpcListener) => unknown
  ): ((channel: string, listener: IpcListener) => unknown) => {
    return (channel, listener) =>
      original(channel, (event, ...args) => {
        if (!isTrustedIpcSender(event as { senderFrame?: { url?: string } | null }, config)) return
        return listener(event, ...args)
      })
  }

  ipc.handle = wrapHandle(originalHandle) as typeof ipc.handle
  ipc.handleOnce = wrapHandle(originalHandleOnce) as typeof ipc.handleOnce
  ipc.on = wrapOn(originalOn) as typeof ipc.on
  ipc.once = wrapOn(originalOnce) as typeof ipc.once
}
