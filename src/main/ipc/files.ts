import { app, clipboard, ClipboardItem, dialog, ipcMain, nativeImage, shell } from 'electron'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { IPC_CHANNELS, type WorkspaceEntry } from '@shared/ipc'
import type { PptOperation, PptProposal } from '@shared/protocol'
import { applyPptProposalToFile } from '../pptPatcher'
import { PptEditService } from '../pptEditService'
import { isPathWithinRoot, resolvePathWithinRoot, samePath } from '@shared/workspacePaths'
import { isBlockedOpenExtension } from '../security'
import type { MainIpcDeps } from './types'

/** 文件域：文件库、缩略图/预览/字节读取、另存为、Shell 打开、画布持久化、PPT 工作台 */
export function registerFilesIpc(deps: MainIpcDeps): void {
  const { store, guards, assertAuthorizedReadPath, pickedFiles, mcpManager } = deps

  ipcMain.handle(
    IPC_CHANNELS.FilesListWorkspace,
    (_e, payload: { dirPath: string; rootDir: string }): WorkspaceEntry[] => {
      const root = guards().assertWorkspaceRoot(payload?.rootDir)
      const dirPath = resolvePathWithinRoot(root, payload?.dirPath)
      if (!existsSync(dirPath)) return []
      try {
        const entries = readdirSync(dirPath, { withFileTypes: true })
        return entries
          .filter((item) => !item.isSymbolicLink() && item.name !== 'node_modules' && item.name !== '.git')
          .map((item) => {
            const full = join(dirPath, item.name)
            let size = 0
            let updatedAt = 0
            try {
              const st = statSync(full)
              size = st.size
              updatedAt = st.mtimeMs
            } catch {
              // ignore
            }
            return {
              name: item.name,
              path: full,
              isDirectory: item.isDirectory(),
              size,
              updatedAt
            }
          })
          .sort((a, b) => {
            if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
            return a.name.localeCompare(b.name, 'zh-CN')
          })
      } catch {
        return []
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.FilesListLibrary, () => store.scanLocalLibrary())

  ipcMain.handle(IPC_CHANNELS.FilesAddLibraryFolder, (_e, folderPath: string) => {
    const alreadyAdded = store.getLibraryFolders().some((folder) => samePath(folder, folderPath))
    if (!guards().isApprovedPickedFolder(folderPath) && !alreadyAdded) {
      throw new Error('文件库目录必须由系统文件夹选择器选中')
    }
    return store.addLibraryFolder(resolve(folderPath))
  })

  ipcMain.handle(IPC_CHANNELS.FilesRemoveLibraryFolder, (_e, folderPath: string) => {
    if (!store.getLibraryFolders().some((folder) => samePath(folder, folderPath))) {
      throw new Error('只能移除已添加到文件库的文件夹')
    }
    return store.removeLibraryFolder(folderPath)
  })

  ipcMain.handle(IPC_CHANNELS.FilesReadThumb, (_e, filePath: string) => {
    try {
      filePath = assertAuthorizedReadPath(filePath)
      if (!filePath || !existsSync(filePath)) return { ok: false, error: '文件不存在' }
      const st = statSync(filePath)
      const ext = extname(filePath).toLowerCase()
      if (ext === '.svg' && st.size <= 2 * 1024 * 1024) {
        const b64 = readFileSync(filePath).toString('base64')
        return { ok: true, dataUrl: `data:image/svg+xml;base64,${b64}` }
      }
      const img = nativeImage.createFromPath(filePath)
      if (!img.isEmpty()) {
        const { width, height } = img.getSize()
        const resized = width > 720 ? img.resize({ width: 720, quality: 'good' }) : img
        if (ext === '.png' || ext === '.webp' || ext === '.gif') {
          return {
            ok: true,
            width,
            height,
            dataUrl: `data:image/png;base64,${resized.toPNG().toString('base64')}`
          }
        }
        return {
          ok: true,
          width,
          height,
          dataUrl: `data:image/jpeg;base64,${resized.toJPEG(85).toString('base64')}`
        }
      }
      const fallbackMimes: Record<string, string> = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.bmp': 'image/bmp'
      }
      if (fallbackMimes[ext] && st.size <= 20 * 1024 * 1024) {
        return {
          ok: true,
          dataUrl: `data:${fallbackMimes[ext]};base64,${readFileSync(filePath).toString('base64')}`
        }
      }
      return { ok: false, error: '不支持缩略图解码' }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(IPC_CHANNELS.FilesReadPreview, (_e, filePath: string) => {
    filePath = assertAuthorizedReadPath(filePath)
    if (!existsSync(filePath)) throw new Error('文件不存在')
    const st = statSync(filePath)
    const ext = extname(filePath).toLowerCase()
    const imgMimes: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.svg': 'image/svg+xml',
      '.bmp': 'image/bmp'
    }
    if (imgMimes[ext] && st.size <= 20 * 1024 * 1024) {
      const base64 = readFileSync(filePath).toString('base64')
      return {
        kind: 'image' as const,
        mime: imgMimes[ext],
        content: `data:${imgMimes[ext]};base64,${base64}`,
        size: st.size
      }
    }
    const textExts = new Set([
      '.md',
      '.txt',
      '.json',
      '.py',
      '.rb',
      '.ms',
      '.js',
      '.ts',
      '.tsx',
      '.css',
      '.html',
      '.htm',
      '.csv',
      '.tsv',
      '.yaml',
      '.yml',
      '.xml'
    ])
    if (textExts.has(ext) && st.size <= 2 * 1024 * 1024) {
      return {
        kind: 'text' as const,
        content: readFileSync(filePath, 'utf8'),
        size: st.size
      }
    }
    return { kind: 'binary' as const, size: st.size }
  })

  ipcMain.handle(IPC_CHANNELS.FilesReadBytes, (_e, filePath: string) => {
    try {
      filePath = assertAuthorizedReadPath(filePath)
      if (!existsSync(filePath)) return { ok: false, error: '文件不存在' }
      const st = statSync(filePath)
      if (st.size > 40 * 1024 * 1024) {
        return { ok: false, error: `文件较大 (${Math.round(st.size / 1024 / 1024)}MB)，超出面板内预览上限 40MB` }
      }
      const bytes = readFileSync(filePath)
      return { ok: true, base64: bytes.toString('base64'), size: st.size }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(IPC_CHANNELS.ShellOpenPath, (_e, targetPath: string) => {
    const pluginDir = mcpManager.resolveAllowedPluginDirForOpen(targetPath)
    if (pluginDir) {
      return shell.openPath(pluginDir)
    }
    const authorized = assertAuthorizedReadPath(targetPath)
    // S2：可执行文件与脚本不直接运行（否则会绕过 execute 的审批），改为在资源管理器中定位
    if (isBlockedOpenExtension(authorized)) {
      shell.showItemInFolder(authorized)
      return '出于安全考虑，可执行文件和脚本不会被直接打开，已在资源管理器中定位该文件。'
    }
    return shell.openPath(authorized)
  })
  ipcMain.handle(IPC_CHANNELS.ShellShowItemInFolder, (_e, targetPath: string) => {
    shell.showItemInFolder(assertAuthorizedReadPath(targetPath))
  })

  ipcMain.handle(IPC_CHANNELS.FilesSaveAs, async (_e, filePath: string) => {
    try {
      filePath = assertAuthorizedReadPath(filePath)
      if (!existsSync(filePath)) return { ok: false, error: '源文件不存在' }
      const mainWindow = deps.getMainWindow()
      if (!mainWindow) return { ok: false, error: '窗口不可用' }
      const res = await dialog.showSaveDialog(mainWindow, {
        title: '文件另存为',
        defaultPath: basename(filePath)
      })
      if (res.canceled || !res.filePath) return { ok: false, canceled: true }
      copyFileSync(filePath, res.filePath)
      pickedFiles.add(resolve(res.filePath))
      return { ok: true, savedPath: res.filePath }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(IPC_CHANNELS.ClipboardWriteImage, async (_e, filePath: string) => {
    try {
      filePath = assertAuthorizedReadPath(filePath)
      if (!existsSync(filePath)) return { ok: false, error: '图片不存在' }
      const img = nativeImage.createFromPath(filePath)
      if (img.isEmpty()) return { ok: false, error: '无法解析图片格式' }
      // Electron 45 起 clipboard 改为 W3C 风格的异步 API，旧的 writeImage 已移除
      const pngBuffer = img.toPNG()
      const png = pngBuffer.buffer.slice(
        pngBuffer.byteOffset,
        pngBuffer.byteOffset + pngBuffer.byteLength
      ) as ArrayBuffer
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })])
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(IPC_CHANNELS.PptWorkbenchApplyProposal, (_e, proposal: PptProposal) => {
    proposal.pptPath = guards().assertWritableWorkspacePath(proposal.pptPath)
    return applyPptProposalToFile(proposal)
  })

  ipcMain.handle(
    IPC_CHANNELS.PptWorkbenchApplyEdits,
    (_e, payload: {
      pptPath: string
      operations: PptOperation[]
      operationId?: string
      expectedRevision?: number
    }) => {
      const pptPath = guards().assertWritableWorkspacePath(payload?.pptPath ?? '')
      if (!Array.isArray(payload?.operations) || payload.operations.length === 0) {
        return { ok: false, appliedCount: 0, canUndo: false, error: '没有要应用的编辑' }
      }
      deps.pptEditService ??= new PptEditService(join(app.getPath('userData'), 'ppt-undo'))
      return deps.pptEditService.apply(pptPath, payload.operations, {
        operationId: payload.operationId,
        expectedRevision: payload.expectedRevision
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.PptWorkbenchUndo, (_e, pptPath: string) => {
    const target = guards().assertWritableWorkspacePath(pptPath)
    deps.pptEditService ??= new PptEditService(join(app.getPath('userData'), 'ppt-undo'))
    return deps.pptEditService.undo(target)
  })

  ipcMain.handle(
    IPC_CHANNELS.CanvasExportPng,
    async (
      _e,
      payload: { rect: { x: number; y: number; width: number; height: number }; suggestedName?: string }
    ) => {
      const mainWindow = deps.getMainWindow()
      if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '窗口不可用' }
      const rect = payload?.rect
      if (
        !rect ||
        ![rect.x, rect.y, rect.width, rect.height].every((value) => Number.isFinite(value))
      ) {
        return { ok: false, error: '导出区域不合法' }
      }
      const [contentWidth, contentHeight] = mainWindow.getContentSize()
      const x = Math.max(0, Math.min(Math.round(rect.x), contentWidth - 1))
      const y = Math.max(0, Math.min(Math.round(rect.y), contentHeight - 1))
      const width = Math.max(1, Math.min(Math.round(rect.width), contentWidth - x))
      const height = Math.max(1, Math.min(Math.round(rect.height), contentHeight - y))
      const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
        defaultPath: payload.suggestedName || 'AI画布.png',
        filters: [{ name: 'PNG 图片', extensions: ['png'] }]
      })
      if (canceled || !filePath) return { ok: false, canceled: true }
      const image = await mainWindow.webContents.capturePage({ x, y, width, height })
      writeFileSync(filePath, image.toPNG())
      return { ok: true, savedPath: filePath }
    }
  )

  const resolveCanvasFilePath = (scope: 'task' | 'global', rootDir?: string): string => {
    if (scope === 'task' && rootDir?.trim()) {
      const root = guards().assertWorkspaceRoot(rootDir)
      return resolvePathWithinRoot(root, join(root, '.design-agent', 'canvas.json'))
    }
    return join(app.getPath('userData'), 'canvas', 'global.json')
  }

  ipcMain.handle(
    IPC_CHANNELS.CanvasLoad,
    (_e, payload: { scope: 'task' | 'global'; rootDir?: string }) => {
      try {
        const storagePath = resolveCanvasFilePath(payload.scope, payload.rootDir)
        if (!existsSync(storagePath)) return { ok: true, storagePath }
        if (statSync(storagePath).size > 8 * 1024 * 1024) {
          return { ok: false, error: '画布文件超过 8MB，已忽略' }
        }
        return { ok: true, raw: readFileSync(storagePath, 'utf8'), storagePath }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CanvasSave,
    (_e, payload: { scope: 'task' | 'global'; rootDir?: string; raw: string }) => {
      try {
        if (typeof payload.raw !== 'string' || payload.raw.length > 8 * 1024 * 1024) {
          return { ok: false, error: '画布数据超出限制' }
        }
        const storagePath = resolveCanvasFilePath(payload.scope, payload.rootDir)
        mkdirSync(dirname(storagePath), { recursive: true })
        const tmpPath = `${storagePath}.${process.pid}.${Date.now()}.tmp`
        try {
          writeFileSync(tmpPath, payload.raw, 'utf8')
          renameSync(tmpPath, storagePath)
        } catch (writeErr) {
          try {
            rmSync(tmpPath, { force: true })
          } catch {
            // ignore cleanup failure
          }
          throw writeErr
        }
        return { ok: true, storagePath }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CanvasSavePngData,
    async (_e, payload: { dataUrl: string; suggestedName?: string }) => {
      try {
        const mainWindow = deps.getMainWindow()
        if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '窗口不可用' }
        const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(payload?.dataUrl ?? '')
        if (!match) return { ok: false, error: '无效的 PNG 图像数据' }
        const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
          defaultPath: payload.suggestedName || 'AI画布_高清.png',
          filters: [{ name: 'PNG 图片', extensions: ['png'] }]
        })
        if (canceled || !filePath) return { ok: false, canceled: true }
        writeFileSync(filePath, Buffer.from(match[1], 'base64'))
        return { ok: true, savedPath: filePath }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )
}
