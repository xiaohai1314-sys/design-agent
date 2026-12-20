// 自动更新：查版本、按用户确认下载、退出后安装。
// main 进程持有唯一状态，界面通过 updates:changed 拿快照。
import { app, BrowserWindow } from 'electron'
import { autoUpdater, CancellationToken } from 'electron-updater'
import type { UpdateInfo, ProgressInfo } from 'electron-updater'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UpdateState } from '@shared/protocol'
import { IPC_CHANNELS } from '@shared/ipc'
import { recordOutbound } from './outboundLog'
import {
  MAX_UPDATE_DOWNLOAD_ATTEMPTS,
  classifyUpdateError,
  decideUpdateInstall,
  evaluatePendingUpdate,
  parsePendingUpdateMarker,
  planUpdateRetry,
  updateErrorHint,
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
  /** 下载在飞标记：electron-updater 的 error 事件先于 Promise reject 触发，由 download catch 统一决策重试 */
  private downloadInFlight = false
  private downloadToken: CancellationToken | null = null
  /**
   * 下载世代号：每次开始下载 / 取消下载 / 退出都会自增。
   * 所有进度回调、catch、finally 与重试定时器都只在 gen === downloadGen 时生效，
   * 避免取消后残留事件把界面拉回 downloading，或旧一轮 finally 清掉新一轮的句柄。
   */
  private downloadGen = 0
  private retryTimer: NodeJS.Timeout | null = null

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
        error: undefined,
        errorCategory: undefined,
        errorHint: undefined,
        retrying: false,
        retryAttempt: undefined,
        lastError: undefined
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
    autoUpdater.on('download-progress', (p: ProgressInfo) => {
      // 已取消 / 没有在飞下载时，残留的进度包不得把状态重新拉回 downloading
      if (!this.downloadInFlight) return
      this.set({
        status: 'downloading',
        percent: p.percent,
        bytesPerSecond: p.bytesPerSecond,
        transferred: p.transferred,
        total: p.total,
        // 收到新进度说明重试已真正开始传输
        retrying: false,
        lastError: undefined
      })
    })
    autoUpdater.on('update-downloaded', (info) => {
      if (!this.downloadInFlight) return
      this.set({
        status: 'downloaded',
        version: info.version,
        percent: 100,
        error: undefined,
        errorCategory: undefined,
        errorHint: undefined,
        retrying: false,
        retryAttempt: undefined,
        lastError: undefined
      })
    })
    autoUpdater.on('error', (err) => {
      // 下载阶段（含退避重试等待）的错误由 attemptDownload 统一分类与决定是否重试，避免先弹错误再自动重试
      if (this.downloadInFlight) return
      if (this.state.status === 'downloading') return
      // 取消下载后底层流残留的 error 事件不得覆盖「可下载」状态
      if (this.state.status === 'available') return
      if (this.silentCheck) {
        this.silentCheck = false
        this.set({ status: 'idle', error: undefined })
        return
      }
      const message = err?.message ?? String(err)
      this.set({
        status: 'error',
        error: message,
        errorCategory: classifyUpdateError(message),
        errorHint: updateErrorHint(message),
        retrying: false
      })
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
        const message = error instanceof Error ? error.message : String(error)
        this.set({
          status: 'error',
          error: message,
          errorCategory: classifyUpdateError(message),
          errorHint: updateErrorHint(message)
        })
      }
    }
    return this.getState()
  }

  /** 开始（或重新开始）下载：网络/超时/校验失败自动退避重试，最多 MAX_UPDATE_DOWNLOAD_ATTEMPTS 次 */
  async download(): Promise<UpdateState> {
    if (!this.wired || this.state.status === 'downloading') return this.getState()
    const canStart =
      this.state.status === 'available' ||
      (this.state.status === 'error' && Boolean(this.state.version))
    if (!canStart) return this.getState()
    this.recordUpdateRequest()
    this.clearRetryTimer()
    const gen = ++this.downloadGen
    this.set({
      status: 'downloading',
      percent: 0,
      transferred: 0,
      total: undefined,
      bytesPerSecond: undefined,
      error: undefined,
      errorCategory: undefined,
      errorHint: undefined,
      lastError: undefined,
      retryAttempt: 1,
      maxAttempts: MAX_UPDATE_DOWNLOAD_ATTEMPTS,
      retrying: false
    })
    await this.attemptDownload(1, gen)
    return this.getState()
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  private async attemptDownload(attempt: number, gen: number): Promise<void> {
    if (!this.wired || gen !== this.downloadGen) return
    this.clearRetryTimer()
    this.downloadInFlight = true
    const token = new CancellationToken()
    this.downloadToken = token
    this.set({
      status: 'downloading',
      retrying: false,
      retryAttempt: attempt,
      maxAttempts: MAX_UPDATE_DOWNLOAD_ATTEMPTS
    })
    try {
      await autoUpdater.downloadUpdate(token)
      if (gen !== this.downloadGen) return
      if (this.state.status !== 'downloaded') {
        this.set({
          status: 'downloaded',
          percent: 100,
          error: undefined,
          errorCategory: undefined,
          errorHint: undefined,
          retrying: false,
          retryAttempt: undefined,
          lastError: undefined
        })
      }
    } catch (error) {
      // 已取消或被新一轮下载取代：旧一轮的失败不得改写当前状态
      if (gen !== this.downloadGen) return
      const message = error instanceof Error ? error.message : String(error)
      const plan = planUpdateRetry({
        attempt,
        maxAttempts: MAX_UPDATE_DOWNLOAD_ATTEMPTS,
        error: message
      })
      if (plan.retry) {
        this.set({
          status: 'downloading',
          retrying: true,
          retryAttempt: plan.nextAttempt,
          maxAttempts: MAX_UPDATE_DOWNLOAD_ATTEMPTS,
          lastError: message,
          error: undefined,
          errorCategory: plan.category,
          errorHint: updateErrorHint(message),
          bytesPerSecond: 0
        })
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null
          if (gen !== this.downloadGen) return
          void this.attemptDownload(plan.nextAttempt, gen)
        }, plan.delayMs)
        this.retryTimer.unref?.()
        return
      }
      this.set({
        status: 'error',
        error: message,
        errorCategory: plan.category,
        errorHint: plan.hint,
        retrying: false,
        retryAttempt: attempt,
        maxAttempts: MAX_UPDATE_DOWNLOAD_ATTEMPTS,
        lastError: message
      })
    } finally {
      // 只有当前世代才能清理句柄：取消后立刻重下时，旧一轮 finally 不得清掉新一轮的 inFlight/token
      if (gen === this.downloadGen) {
        this.downloadInFlight = false
        this.downloadToken = null
      }
    }
  }

  /** 取消正在进行的下载（含退避等待中的重试），回到「可下载」状态 */
  cancelDownload(): UpdateState {
    if (!this.wired || this.state.status !== 'downloading') return this.getState()
    // 自增世代号：旧一轮的进度 / 失败 / finally / 重试定时器全部失效
    this.downloadGen += 1
    this.clearRetryTimer()
    const token = this.downloadToken
    this.downloadToken = null
    this.downloadInFlight = false
    this.set({
      status: 'available',
      percent: undefined,
      transferred: undefined,
      total: undefined,
      bytesPerSecond: undefined,
      retrying: false,
      retryAttempt: undefined,
      lastError: undefined,
      error: undefined,
      errorCategory: undefined,
      errorHint: undefined
    })
    try {
      token?.cancel()
    } catch {
      // 取消失败不影响状态已回到可重新下载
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

  private pendingMarkerPath(): string | null {
    try {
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
    this.clearRetryTimer()
    this.downloadGen += 1
    this.downloadInFlight = false
    const token = this.downloadToken
    this.downloadToken = null
    try {
      token?.cancel()
    } catch {
      // 退出阶段忽略
    }
    this.listeners.clear()
  }
}
