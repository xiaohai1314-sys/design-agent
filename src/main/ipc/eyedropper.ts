import { clipboard, globalShortcut, ipcMain } from 'electron'
import { IPC_CHANNELS, type EyedropperCapturePayload } from '@shared/ipc'
import type { MainIpcDeps } from './types'

const EYEDROPPER_ACCELERATOR = 'Alt+F2'
let eyedropperWindow: import('electron').BrowserWindow | null = null
let eyedropperCapture: EyedropperCapturePayload | null = null
let eyedropperShortcutRegistered = false
let eyedropperShortcutError: string | null = null

async function openEyedropper(deps: MainIpcDeps): Promise<void> {
  if (eyedropperWindow && !eyedropperWindow.isDestroyed()) {
    eyedropperWindow.focus()
    return
  }
  const { app, BrowserWindow, desktopCapturer, screen } = await import('electron')
  const { join } = await import('node:path')
  try {
    const cursor = screen.getCursorScreenPoint()
    const display = screen.getDisplayNearestPoint(cursor)
    const scaleFactor = display.scaleFactor || 1
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(display.size.width * scaleFactor),
        height: Math.round(display.size.height * scaleFactor)
      },
      fetchWindowIcons: false
    })
    const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0]
    if (!source || source.thumbnail.isEmpty()) {
      console.warn('[eyedropper] 没有可用的屏幕截图')
      return
    }
    eyedropperCapture = {
      dataUrl: source.thumbnail.toDataURL(),
      display: {
        id: display.id,
        width: display.size.width,
        height: display.size.height,
        scaleFactor,
        bounds: display.bounds
      },
      cursor: { x: cursor.x - display.bounds.x, y: cursor.y - display.bounds.y }
    }

    const win = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.size.width,
      height: display.size.height,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      backgroundColor: '#000000',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    eyedropperWindow = win
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setBounds(display.bounds)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.on('closed', () => {
      eyedropperWindow = null
      eyedropperCapture = null
    })
    win.once('ready-to-show', () => {
      win.show()
      win.focus()
    })
    if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
      const base = process.env.ELECTRON_RENDERER_URL.replace(/\/+$/, '')
      void win.loadURL(`${base}/?eyedropper=1`)
    } else {
      void win.loadFile(join(__dirname, '../renderer/index.html'), { query: { eyedropper: '1' } })
    }
  } catch (err) {
    console.warn('[eyedropper] 打开失败', err)
    eyedropperCapture = null
  }
}

function closeEyedropper(deps: MainIpcDeps): void {
  if (eyedropperWindow && !eyedropperWindow.isDestroyed()) {
    eyedropperWindow.close()
  }
  eyedropperWindow = null
  eyedropperCapture = null
  deps.getMainWindow()?.focus()
}

function unregisterEyedropperShortcut(): void {
  try {
    if (globalShortcut.isRegistered(EYEDROPPER_ACCELERATOR)) {
      globalShortcut.unregister(EYEDROPPER_ACCELERATOR)
    }
  } catch {
    // ignore
  }
  eyedropperShortcutRegistered = false
}

/** 按设置里的开关注册/取消全局取色器快捷键；注册失败的原因记录到 eyedropperShortcutError，供设置页展示 */
export function applyEyedropperShortcutSetting(deps: MainIpcDeps): void {
  unregisterEyedropperShortcut()
  eyedropperShortcutError = null
  const enabled = deps.store.getGeneralSettings().eyedropperShortcutEnabled
  if (!enabled) return
  try {
    const ok = globalShortcut.register(EYEDROPPER_ACCELERATOR, () => {
      void openEyedropper(deps)
    })
    eyedropperShortcutRegistered = ok
    if (!ok) {
      eyedropperShortcutError = `快捷键 ${EYEDROPPER_ACCELERATOR} 可能已被其他应用占用，注册失败`
      console.warn(`[eyedropper] 全局快捷键 ${EYEDROPPER_ACCELERATOR} 注册失败（可能被其他应用占用）`)
    }
  } catch (err) {
    eyedropperShortcutRegistered = false
    eyedropperShortcutError = err instanceof Error ? err.message : String(err)
    console.warn('[eyedropper] 注册全局快捷键失败', err)
  }
}

/** 全局取色器域（Alt+F2）：截屏覆盖窗取色 + 全局快捷键 */
export function registerEyedropperIpc(deps: MainIpcDeps): void {
  const { store } = deps

  ipcMain.handle(IPC_CHANNELS.EyedropperOpen, () => openEyedropper(deps))
  ipcMain.handle(IPC_CHANNELS.EyedropperCapture, () => eyedropperCapture)
  ipcMain.handle(IPC_CHANNELS.EyedropperPick, (_e, hex: string) => {
    const ok = typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex)
    if (ok) clipboard.writeText(hex.toUpperCase())
    closeEyedropper(deps)
    return { ok }
  })
  ipcMain.handle(IPC_CHANNELS.EyedropperCancel, () => {
    closeEyedropper(deps)
  })
  ipcMain.handle(IPC_CHANNELS.EyedropperShortcutStatus, () => ({
    accelerator: EYEDROPPER_ACCELERATOR,
    enabled: store.getGeneralSettings().eyedropperShortcutEnabled,
    registered: eyedropperShortcutRegistered,
    error: eyedropperShortcutError
  }))
}
