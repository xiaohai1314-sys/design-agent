import { BrowserWindow } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import type { RuntimeOutbound } from '@shared/protocol'

/**
 * 把运行时事件广播给所有窗口（主窗口 + 任务独立窗口）：
 * 多窗口各自维护渲染层 store，主进程仍是唯一事件源；exceptWebContentsId 用于
 * 跳过发起方（例如某窗口自己发出的用户消息，本地已乐观追加，不再重复回灌）。
 */
export function broadcastAgentEvent(event: RuntimeOutbound, exceptWebContentsId?: number): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    if (exceptWebContentsId !== undefined && win.webContents.id === exceptWebContentsId) continue
    win.webContents.send(IPC_CHANNELS.AgentEvent, event)
  }
}
