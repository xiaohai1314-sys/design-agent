import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * UpdateService 下载状态机：取消下载 / 立即重下 / 自动退避重试的竞态回归。
 * electron 与 electron-updater 用内存桩替代，事件由测试手动触发。
 */
const state = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void
  const listeners = new Map<string, Listener[]>()
  const autoUpdater = {
    autoDownload: false,
    autoInstallOnAppQuit: true,
    downloadUpdate: async (_token?: unknown): Promise<void> => {},
    checkForUpdates: async (): Promise<void> => {},
    getFeedURL: (): string => '',
    on(event: string, cb: Listener): void {
      const list = listeners.get(event) ?? []
      list.push(cb)
      listeners.set(event, list)
    },
    emit(event: string, ...args: unknown[]): void {
      for (const cb of [...(listeners.get(event) ?? [])]) cb(...args)
    },
    reset(): void {
      listeners.clear()
      autoUpdater.downloadUpdate = async (): Promise<void> => {}
      autoUpdater.checkForUpdates = async (): Promise<void> => {}
    }
  }
  return {
    autoUpdater,
    app: {
      isPackaged: true,
      getVersion: () => '1.0.0',
      getPath: () => 'nonexistent-update-service-test-dir'
    },
    tokenCancels: 0
  }
})

vi.mock('electron', () => ({
  app: state.app,
  BrowserWindow: { getAllWindows: () => [] }
}))

vi.mock('electron-updater', () => ({
  autoUpdater: state.autoUpdater,
  CancellationToken: class {
    cancel(): void {
      state.tokenCancels += 1
    }
  }
}))

import { UpdateService } from '../src/main/updateService'

function available(svc: UpdateService): void {
  state.autoUpdater.emit('update-available', { version: '2.0.0', releaseNotes: '' })
  expect(svc.getState().status).toBe('available')
}

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (e: Error) => void } {
  let resolve: () => void = () => {}
  let reject: (e: Error) => void = () => {}
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  state.autoUpdater.reset()
  state.tokenCancels = 0
})

afterEach(() => {
  vi.useRealTimers()
})

describe('UpdateService 取消与重下竞态', () => {
  it('取消后残留进度 / 下载完成 / 错误事件不会改写 available 状态', async () => {
    const svc = new UpdateService()
    available(svc)
    const first = deferred()
    state.autoUpdater.downloadUpdate = vi.fn(() => first.promise)
    const pending = svc.download()
    expect(svc.getState().status).toBe('downloading')

    state.autoUpdater.emit('download-progress', {
      percent: 10,
      bytesPerSecond: 100,
      transferred: 1,
      total: 10
    })
    expect(svc.getState().percent).toBe(10)

    const cancelled = svc.cancelDownload()
    expect(cancelled.status).toBe('available')
    expect(state.tokenCancels).toBe(1)

    // 底层流残留事件：全部忽略
    state.autoUpdater.emit('download-progress', {
      percent: 60,
      bytesPerSecond: 100,
      transferred: 6,
      total: 10
    })
    state.autoUpdater.emit('update-downloaded', { version: '2.0.0' })
    state.autoUpdater.emit('error', new Error('net::ERR_CONNECTION_RESET'))
    expect(svc.getState().status).toBe('available')

    first.reject(new Error('cancelled'))
    await pending
    expect(svc.getState().status).toBe('available')
  })

  it('取消后立刻重下：旧一轮迟到 reject / finally 不影响新一轮下载', async () => {
    const svc = new UpdateService()
    available(svc)
    const first = deferred()
    state.autoUpdater.downloadUpdate = vi.fn(() => first.promise)
    const pending1 = svc.download()
    svc.cancelDownload()

    const second = deferred()
    state.autoUpdater.downloadUpdate = vi.fn(() => second.promise)
    const pending2 = svc.download()
    expect(svc.getState().status).toBe('downloading')
    expect(svc.getState().retryAttempt).toBe(1)

    // 旧一轮此时才失败并进入 finally：不得把新一轮状态改成 error，也不得清掉新句柄
    first.reject(new Error('ENOSPC: stale error from old attempt'))
    await pending1
    await flush()
    expect(svc.getState().status).toBe('downloading')
    expect(svc.getState().retrying).toBe(false)
    expect(svc.getState().error).toBeUndefined()

    // 新一轮进度照常生效，并能正常完成
    state.autoUpdater.emit('download-progress', {
      percent: 35,
      bytesPerSecond: 200,
      transferred: 35,
      total: 100
    })
    expect(svc.getState().percent).toBe(35)
    second.resolve()
    await pending2
    expect(svc.getState().status).toBe('downloaded')
  })
})

describe('UpdateService 自动重试', () => {
  it('可重试错误按退避间隔自动重试，第二次成功后进入 downloaded', async () => {
    vi.useFakeTimers()
    const svc = new UpdateService()
    available(svc)
    let calls = 0
    state.autoUpdater.downloadUpdate = vi.fn(() => {
      calls += 1
      return calls === 1
        ? Promise.reject(new Error('net::ERR_CONNECTION_RESET'))
        : Promise.resolve()
    })
    await svc.download()
    expect(calls).toBe(1)
    expect(svc.getState().status).toBe('downloading')
    expect(svc.getState().retrying).toBe(true)
    expect(svc.getState().retryAttempt).toBe(2)
    expect(svc.getState().lastError).toContain('ERR_CONNECTION_RESET')

    await vi.advanceTimersByTimeAsync(1999)
    expect(calls).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toBe(2)
    expect(svc.getState().status).toBe('downloaded')
  })

  it('退避等待中取消：回到 available，定时器不再触发', async () => {
    vi.useFakeTimers()
    const svc = new UpdateService()
    available(svc)
    const downloadUpdate = vi.fn(() => Promise.reject(new Error('request timed out')))
    state.autoUpdater.downloadUpdate = downloadUpdate
    await svc.download()
    expect(svc.getState().retrying).toBe(true)

    const cancelled = svc.cancelDownload()
    expect(cancelled.status).toBe('available')
    await vi.advanceTimersByTimeAsync(30000)
    expect(downloadUpdate).toHaveBeenCalledTimes(1)
    expect(svc.getState().status).toBe('available')
  })

  it('不可重试错误直接失败并给出分类提示，不自动重试', async () => {
    vi.useFakeTimers()
    const svc = new UpdateService()
    available(svc)
    const downloadUpdate = vi.fn(() => Promise.reject(new Error('ENOSPC: no space left on device')))
    state.autoUpdater.downloadUpdate = downloadUpdate
    await svc.download()
    expect(svc.getState().status).toBe('error')
    expect(svc.getState().errorCategory).toBe('disk')
    expect(svc.getState().errorHint).toContain('磁盘')
    await vi.advanceTimersByTimeAsync(30000)
    expect(downloadUpdate).toHaveBeenCalledTimes(1)
  })
})
