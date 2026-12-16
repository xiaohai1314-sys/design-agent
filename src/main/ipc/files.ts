import { app, clipboard, ClipboardItem, dialog, ipcMain, nativeImage, shell, type NativeImage } from 'electron'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { IPC_CHANNELS, type WorkspaceEntry } from '@shared/ipc'
import type { PptOperation, PptProposal } from '@shared/protocol'
import JSZip from 'jszip'
import { PptEditService } from '../pptEditService'
import { isPathWithinRoot, resolvePathWithinRoot, samePath } from '@shared/workspacePaths'
import { isBlockedOpenExtension } from '../security'
import { validatePptProposal } from '@shared/pptProposalScope'
import { imageMayHaveAlpha } from '../imageAlphaHint'
import {
  parseThumbCacheMeta,
  planThumbCacheEviction,
  thumbCacheExtFor,
  thumbCacheKeyFor,
  type ThumbCacheEntryMeta
} from '../thumbCache'
import type { MainIpcDeps } from './types'

const CANVAS_PACKAGE_MAX_ASSET_BYTES = 512 * 1024 * 1024
const CANVAS_PACKAGE_MAX_ASSET_COUNT = 400
const CANVAS_PACKAGE_FORMAT = 'design-agent/canvas-package@1'

/** 缩略图磁盘缓存目录（userData/thumb-cache）：键含源路径+mtime+大小，源图变更自动失效 */
function thumbCacheDir(): string {
  return join(app.getPath('userData'), 'thumb-cache')
}

/**
 * 缓存未命中时的解码：文件头看不出透明通道时优先用系统缩略图接口（异步、不占主线程）；
 * 确实可能带透明的 PNG/WebP/GIF 才走同步解码保透明。只看头信息，不整图解码。
 */
async function loadThumbSource(filePath: string, ext: string): Promise<NativeImage> {
  const mayHaveAlpha = imageMayHaveAlpha(filePath, ext)
  if (!mayHaveAlpha) {
    try {
      const thumb = await nativeImage.createThumbnailFromPath(filePath, { width: 720, height: 720 })
      if (!thumb.isEmpty()) return thumb
    } catch {
      // 某些格式/平台不提供系统缩略图
    }
  }
  return nativeImage.createFromPath(filePath)
}

/** 有透明通道才存 PNG；否则存 JPEG（WebP/GIF/无透明 PNG 不再一律占无损 PNG 的体积） */
function imageHasAlpha(img: NativeImage): boolean {
  try {
    const bmp = img.toBitmap() // BGRA
    for (let i = 3; i < bmp.length; i += 4) {
      if (bmp[i] < 255) return true
    }
    return false
  } catch {
    // 读不出像素时保守存 PNG，避免把透明图压成黑底
    return true
  }
}

function readThumbCache(
  key: string
): { buf: Buffer; meta: ThumbCacheEntryMeta } | null {
  try {
    const dir = thumbCacheDir()
    const meta = parseThumbCacheMeta(readFileSync(join(dir, `${key}.json`), 'utf8'))
    if (!meta) return null
    const imgPath = join(dir, `${key}${thumbCacheExtFor(meta.mime)}`)
    if (!existsSync(imgPath)) return null
    return { buf: readFileSync(imgPath), meta }
  } catch {
    return null
  }
}

let thumbCacheWrites = 0

function writeThumbCache(key: string, buf: Buffer, meta: ThumbCacheEntryMeta): void {
  try {
    const dir = thumbCacheDir()
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${key}${thumbCacheExtFor(meta.mime)}`), buf)
    writeFileSync(join(dir, `${key}.json`), JSON.stringify(meta))
    // 每 50 次写做一次容量治理，避免缓存无限膨胀（失败无碍）
    thumbCacheWrites += 1
    if (thumbCacheWrites % 50 === 0) {
      const entries = readdirSync(dir)
        .filter((name) => /\.(jpg|png)$/i.test(name))
        .map((name) => {
          let mtimeMs = 0
          try {
            mtimeMs = statSync(join(dir, name)).mtimeMs
          } catch {
            // ignore
          }
          return { name, mtimeMs }
        })
      for (const name of planThumbCacheEviction(entries)) {
        try {
          rmSync(join(dir, name), { force: true })
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // 缓存写失败不影响缩略图返回
  }
}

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

  ipcMain.handle(IPC_CHANNELS.FilesReadThumb, async (_e, filePath: string) => {
    try {
      filePath = assertAuthorizedReadPath(filePath)
      if (!filePath || !existsSync(filePath)) return { ok: false, error: '文件不存在' }
      const st = statSync(filePath)
      const ext = extname(filePath).toLowerCase()
      if (ext === '.svg' && st.size <= 2 * 1024 * 1024) {
        const b64 = readFileSync(filePath).toString('base64')
        return { ok: true, dataUrl: `data:image/svg+xml;base64,${b64}`, mtimeMs: st.mtimeMs }
      }
      // 磁盘缓存命中：跳过 nativeImage 解码原图（大板重开时最耗时的部分）。
      // 缓存键用 (路径, mtime, size)：覆盖写/回滚 mtime 必变；不再每次读全文件算
      // SHA-1（百张图开画布 = 读盘近 GB，画布缩略图查询因此变成纯 stat）
      const cacheKey = thumbCacheKeyFor(filePath, {
        mtimeMs: st.mtimeMs,
        sizeBytes: st.size
      })
      const cached = readThumbCache(cacheKey)
      if (cached) {
        return {
          ok: true,
          width: cached.meta.width,
          height: cached.meta.height,
          mtimeMs: st.mtimeMs,
          dataUrl: `data:${cached.meta.mime};base64,${cached.buf.toString('base64')}`
        }
      }
      const img = await loadThumbSource(filePath, ext)
      if (!img.isEmpty()) {
        const { width, height } = img.getSize()
        const resized = width > 720 ? img.resize({ width: 720, quality: 'good' }) : img
        const mayHaveAlpha = imageMayHaveAlpha(filePath, ext)
        const asPng = mayHaveAlpha && imageHasAlpha(resized)
        const mime = asPng ? 'image/png' : 'image/jpeg'
        const buf = asPng ? resized.toPNG() : resized.toJPEG(85)
        writeThumbCache(cacheKey, buf, { width, height, mime })
        return {
          ok: true,
          width,
          height,
          mtimeMs: st.mtimeMs,
          dataUrl: `data:${mime};base64,${buf.toString('base64')}`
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
          mtimeMs: st.mtimeMs,
          dataUrl: `data:${fallbackMimes[ext]};base64,${(await readFile(filePath)).toString('base64')}`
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
    // JSON 放宽到 8MB：20-30 图层复杂施工图的 .review.json 超过 2MB 会被当二进制
    // 拒读，审核框彻底打不开；预览渲染端对大 JSON 自行折叠
    if (textExts.has(ext) && st.size <= (ext === '.json' ? 8 : 2) * 1024 * 1024) {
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

  ipcMain.handle(IPC_CHANNELS.PptWorkbenchApplyProposal, async (_e, proposal: PptProposal) => {
    if (
      !proposal ||
      typeof proposal !== 'object' ||
      typeof proposal.pptPath !== 'string' ||
      !proposal.pptPath.trim() ||
      typeof proposal.proposalId !== 'string' ||
      !proposal.proposalId.trim()
    ) {
      return { ok: false, appliedCount: 0, canUndo: false, error: '提案格式非法' }
    }
    // 接受提案前复核操作结构与生成时的选区范围，避免元素级授权被页面级/整页操作绕过
    const checked = validatePptProposal(proposal, { requireScope: true })
    if (!checked.ok) {
      return { ok: false, appliedCount: 0, canUndo: false, error: checked.error }
    }
    const pptPath = guards().assertWritableWorkspacePath(proposal.pptPath)
    // 接受 AI 提案与手动编辑走同一条写回通道：压撤销栈、bump revision，
    // 否则接受提案后无法撤销，且下一个手动编辑的乐观锁版本对不上
    deps.pptEditService ??= new PptEditService(join(app.getPath('userData'), 'ppt-undo'))
    return deps.pptEditService.apply(pptPath, checked.operations, {
      operationId: proposal.proposalId
    })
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

  ipcMain.handle(IPC_CHANNELS.PptWorkbenchRedo, (_e, pptPath: string) => {
    const target = guards().assertWritableWorkspacePath(pptPath)
    deps.pptEditService ??= new PptEditService(join(app.getPath('userData'), 'ppt-undo'))
    return deps.pptEditService.redo(target)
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

  // 整板打包导出：board.json + manifest.json + assets/* 打成一个 zip（JSZip 为既有依赖）
  ipcMain.handle(
    IPC_CHANNELS.CanvasExportPackage,
    async (
      _e,
      payload: {
        raw: string
        manifest: string
        assets: Array<{ sourcePath: string; packagePath: string }>
        suggestedName?: string
      }
    ) => {
      try {
        const mainWindow = deps.getMainWindow()
        if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '窗口不可用' }
        if (typeof payload?.raw !== 'string' || payload.raw.length > 8 * 1024 * 1024) {
          return { ok: false, error: '画布数据超出限制' }
        }
        const assets = Array.isArray(payload.assets) ? payload.assets : []
        if (assets.length > 400) return { ok: false, error: '资产数量超过 400，已拒绝导出' }
        let totalBytes = 0
        const prepared: Array<{ packagePath: string; buf: Buffer }> = []
        const missingFiles: string[] = []
        for (const asset of assets) {
          const packagePath = typeof asset?.packagePath === 'string' ? asset.packagePath : ''
          if (!/^assets\/[^\\]+$/.test(packagePath) || packagePath.includes('..')) {
            return { ok: false, error: '资产包内路径不合法' }
          }
          // 单个失效资产（越权/已删除/被占用）不拖垮整包：记入 missingFiles 继续导出其余资产
          try {
            const authorized = assertAuthorizedReadPath(asset.sourcePath)
            if (!existsSync(authorized)) {
              missingFiles.push(asset.sourcePath)
              continue
            }
            const buf = readFileSync(authorized)
            totalBytes += buf.length
            if (totalBytes > CANVAS_PACKAGE_MAX_ASSET_BYTES) {
              return { ok: false, error: '资产总量超过 512MB，已拒绝导出（请拆分为多个包）' }
            }
            prepared.push({ packagePath, buf })
          } catch {
            missingFiles.push(asset.sourcePath)
          }
        }
        const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
          defaultPath: payload.suggestedName || 'AI画布_整板包.zip',
          filters: [{ name: '画布整板包 (ZIP)', extensions: ['zip'] }]
        })
        if (canceled || !filePath) return { ok: false, canceled: true }
        const zip = new JSZip()
        zip.file('board.json', payload.raw)
        zip.file('manifest.json', typeof payload.manifest === 'string' ? payload.manifest : '{}')
        for (const preparedAsset of prepared) {
          zip.file(preparedAsset.packagePath, preparedAsset.buf)
        }
        const buf = await zip.generateAsync({ type: 'nodebuffer' })
        writeFileSync(filePath, buf)
        return { ok: true, savedPath: filePath, missingFiles }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  // 整板包导入：解包到目标画布资产目录，回传 board.json 原文与包内路径→本机路径映射
  ipcMain.handle(
    IPC_CHANNELS.CanvasImportPackage,
    async (_e, payload: { scope: 'task' | 'global'; rootDir?: string }) => {
      try {
        const mainWindow = deps.getMainWindow()
        if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '窗口不可用' }
        const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
          properties: ['openFile'],
          filters: [{ name: '画布整板包 (ZIP)', extensions: ['zip'] }]
        })
        if (canceled || filePaths.length === 0) return { ok: false, canceled: true }
        const zipBuffer = readFileSync(filePaths[0])
        if (zipBuffer.length > CANVAS_PACKAGE_MAX_ASSET_BYTES) {
          return { ok: false, error: '整板包文件超过 512MB，已拒绝' }
        }
        const zip = await JSZip.loadAsync(zipBuffer)
        const boardEntry = zip.file('board.json')
        const manifestEntry = zip.file('manifest.json')
        if (!boardEntry || !manifestEntry) return { ok: false, error: '包内缺少 board.json / manifest.json，不是有效的画布整板包' }
        let parsedManifest: { format?: unknown } = {}
        try {
          parsedManifest = JSON.parse(await manifestEntry.async('string'))
        } catch {
          return { ok: false, error: '整板包 manifest 解析失败' }
        }
        if (parsedManifest.format !== CANVAS_PACKAGE_FORMAT) {
          return { ok: false, error: `整板包版本不兼容（期望 ${CANVAS_PACKAGE_FORMAT}）` }
        }
        const boardRaw = await boardEntry.async('string')
        if (boardRaw.length > 8 * 1024 * 1024) {
          return { ok: false, error: '包内画布数据超过 8MB，已拒绝' }
        }
        const targetDir =
          payload.scope === 'task' && payload.rootDir?.trim()
            ? resolvePathWithinRoot(
                guards().assertWorkspaceRoot(payload.rootDir),
                join(guards().assertWorkspaceRoot(payload.rootDir), '.design-agent', 'canvas-assets')
              )
            : join(app.getPath('userData'), 'canvas', 'assets')
        mkdirSync(targetDir, { recursive: true })
        const pathMap: Record<string, string> = {}
        const assetEntries = Object.values(zip.files).filter(
          (entry) => !entry.dir && entry.name.startsWith('assets/') && !entry.name.includes('..')
        )
        if (assetEntries.length > CANVAS_PACKAGE_MAX_ASSET_COUNT) {
          return { ok: false, error: '整板包资产数量超过 400，已拒绝' }
        }
        let declaredBytes = 0
        for (const entry of assetEntries) {
          const size = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize
          declaredBytes += typeof size === 'number' && Number.isFinite(size) ? size : 0
        }
        if (declaredBytes > CANVAS_PACKAGE_MAX_ASSET_BYTES) {
          return { ok: false, error: '整板包解压后资产超过 512MB，已拒绝' }
        }
        let extractedBytes = 0
        for (const entry of assetEntries) {
          const buf = await entry.async('nodebuffer')
          extractedBytes += buf.length
          if (extractedBytes > CANVAS_PACKAGE_MAX_ASSET_BYTES) {
            return { ok: false, error: '整板包解压后资产超过 512MB，已拒绝' }
          }
          const ext = extname(entry.name)
          const stem =
            basename(entry.name, ext).replace(/[<>:"/\\|?*]/g, '_').slice(0, 48) || 'asset'
          const targetPath = join(targetDir, `${stem}_${randomUUID().slice(0, 8)}${ext}`)
          writeFileSync(targetPath, buf)
          pathMap[entry.name] = targetPath
        }
        return { ok: true, boardRaw, pathMap }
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
