// 自动更新：查版本、按用户确认下载、退出后安装。
// main 进程持有唯一状态，界面通过 updates:changed 拿快照。
import { app, BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateInfo, ProgressInfo } from 'electron-updater'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UpdateState } from '@shared/protocol'
import { IPC_CHANNELS } from '@shared/ipc'
import { recordOutbound } from './outboundLog'
import {
  decideUpdateInstall,
  evaluatePendingUpdate,
  parsePendingUpdateMarker,
  type PendingUpdateMarker,
  type UpdateInstallResult
} from '@shared/updatePolicy'

const AUTO_CHECK_DELAY_MS = 15_000

/** 把更新状态广播给所有窗口（主进程持有唯一状态） */
export function broadcastUpdateState(state: UpdateState): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC_CHANNELS.UpdatesChanged, state)
  }
}

/** electron-updater 的 releaseNotes 可能是字符串，也可能是按版本拆的数组 */
function notesToText(info: UpdateInfo): string | undefined {
  const notes = info.releaseNotes
  if (!notes) return undefined
  if (typeof notes === 'string') return notes.trim() || undefined
  const text = notes
    .map((n) => (typeof n === 'string' ? n : n.note ?? ''))
    .join('\n')
    .trim()
  return text || undefined
}

export class UpdateService {
  private state: UpdateState
  private readonly listeners = new Set<(state: UpdateState) => void>()
  private autoCheckTimer: NodeJS.Timeout | null = null
  /** 启动时那次自动检查：失败不弹错，用户没主动要 */
  private silentCheck = false
  private wired = false
  /** 由主进程注入：安装前统计进行中的后台任务（索引重建 / 模型下载 / 校准等） */
  private readonly countActiveJobs?: () => number
  /** 上次安装未生效的提示：保留到发现新版本或用户主动处理 */
  private markerError: string | null = null

  constructor(options: { countActiveJobs?: () => number } = {}) {
    this.countActiveJobs = options.countActiveJobs
    this.state = {
      status: app.isPackaged ? 'idle' : 'disabled',
      currentVersion: app.getVersion()
    }
    if (!app.isPackaged) return
    this.wire()
    this.consumePendingMarker()
  }

  private wire(): void {
    // 不在后台偷偷拉：安装包几百 MB，等用户点
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = true

    autoUpdater.on('checking-for-update', () => this.set({ status: 'checking', error: undefined }))
    autoUpdater.on('update-available', (info) => {
      this.silentCheck = false
      this.markerError = null
      this.set({
        status: 'available',
        version: info.version,
        releaseNotes: notesToText(info),
        error: undefined
      })
    })
    autoUpdater.on('update-not-available', () => {
      this.silentCheck = false
      // 上次更新未生效的提示不能被一次「已是最新」检查悄悄抹掉
      if (this.markerError) {
        this.set({ status: 'error', error: this.markerError })
        return
      }
      this.set({ status: 'up-to-date', version: undefined, error: undefined })
    })
    autoUpdater.on('download-progress', (p: ProgressInfo) =>
      this.set({
        status: 'downloading',
        percent: p.percent,
        bytesPerSecond: p.bytesPerSecond,
        transferred: p.transferred,
        total: p.total
      })
    )
    autoUpdater.on('update-downloaded', (info) =>
      this.set({ status: 'downloaded', version: info.version, percent: 100, error: undefined })
    )
    autoUpdater.on('error', (err) => {
      if (this.silentCheck) {
        this.silentCheck = false
        this.set({ status: 'idle', error: undefined })
        return
      }
      this.set({ status: 'error', error: err?.message ?? String(err) })
    })
    this.wired = true
  }

  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch }
    const snapshot = this.getState()
    for (const cb of this.listeners) {
      try {
        cb(snapshot)
      } catch {
        // 单个监听器出错不影响其他窗口
      }
    }
  }

  getState(): UpdateState {
    return { ...this.state }
  }

  onChange(cb: (state: UpdateState) => void): () => void {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }

  async check(options: { silent?: boolean } = {}): Promise<UpdateState> {
    if (!this.wired) return this.getState()
    if (this.state.status === 'downloading') return this.getState()
    this.recordUpdateRequest()
    // 用局部变量判断：error 事件可能先把 silentCheck 清掉，catch 里再读就变成 false 了
    const silent = options.silent === true
    this.silentCheck = silent
    try {
      await autoUpdater.checkForUpdates()
    } catch (error) {
      if (silent) {
        this.silentCheck = false
        this.set({ status: 'idle', error: undefined })
      } else {
        this.set({ status: 'error', error: error instanceof Error ? error.message : String(error) })
      }
    }
    return this.getState()
  }

  async download(): Promise<UpdateState> {
    if (!this.wired || this.state.status !== 'available') return this.getState()
    this.recordUpdateRequest()
    this.set({ status: 'downloading', percent: 0, transferred: 0, error: undefined })
    try {
      await autoUpdater.downloadUpdate()
    } catch (error) {
      this.set({ status: 'error', error: error instanceof Error ? error.message : String(error) })
    }
    return this.getState()
  }

  install(options: { force?: boolean } = {}): UpdateInstallResult {
    const decision = decideUpdateInstall({
      wired: this.wired,
      status: this.state.status,
      activeJobs: this.countActiveJobs?.() ?? 0,
      force: options.force === true
    })
    if (!decision.ok) return decision
    this.writePendingMarker()
    // 第二个参数为 true：装完直接拉起新版本
    autoUpdater.quitAndInstall(false, true)
    return { ok: true }
  }

  /** electron-updater 走自己的 transport，显式登记一次外发请求（只记主机与路径） */
  private recordUpdateRequest(): void {
    try {
      const url = autoUpdater.getFeedURL?.()
      if (url) recordOutbound('updater', url, 'GET')
    } catch {
      // feed URL 未配置时不记录
    }
  }

  private pendingMarkerPath(): string | null {    try {
      return join(app.getPath('userData'), 'update-pending.json')
    } catch {
      return null
    }
  }

  /** 安装前记下「从哪个版本升到哪个版本」，下次启动据此判断是否真的生效 */
  private writePendingMarker(): void {
    const path = this.pendingMarkerPath()
    const toVersion = this.state.version
    if (!path || !toVersion) return
    const marker: PendingUpdateMarker = {
      fromVersion: app.getVersion(),
      toVersion,
      at: Date.now()
    }
    try {
      writeFileSync(path, `${JSON.stringify(marker, null, 2)}\n`, 'utf8')
    } catch {
      // 标记写不进去不影响安装本身
    }
  }

  private consumePendingMarker(): void {
    const path = this.pendingMarkerPath()
    if (!path) return
    let marker: PendingUpdateMarker | null = null
    try {
      marker = parsePendingUpdateMarker(JSON.parse(readFileSync(path, 'utf8')))
    } catch {
      marker = null
    }
    const outcome = evaluatePendingUpdate(marker, app.getVersion())
    try {
      if (marker) rmSync(path, { force: true })
    } catch {
      // 清理失败下次启动会再判一次，结果相同
    }
    if (outcome.outcome === 'failed') {
      this.markerError = outcome.error
      this.set({ status: 'error', error: outcome.error })
    }
  }

  /** 启动后延迟一会儿再查，别和窗口创建抢带宽和主线程 */
  startAutoCheck(delayMs = AUTO_CHECK_DELAY_MS): void {
    if (!this.wired || this.autoCheckTimer) return
    this.autoCheckTimer = setTimeout(() => {
      this.autoCheckTimer = null
      void this.check({ silent: true })
    }, delayMs)
    this.autoCheckTimer.unref?.()
  }

  dispose(): void {
    if (this.autoCheckTimer) {
      clearTimeout(this.autoCheckTimer)
      this.autoCheckTimer = null
    }
    this.listeners.clear()
  }
}
