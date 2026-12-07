import { app, dialog, ipcMain } from 'electron'
import { basename, extname, join, resolve } from 'node:path'
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { IPC_CHANNELS } from '@shared/ipc'
import type { AgentAttachment } from '@shared/protocol'
import { isPathWithinRoot, resolvePathWithinRoot } from '@shared/workspacePaths'
import type { MainIpcDeps } from './types'

/** 文件挑选与授权域：附件选择、文件夹选择、拖放授权、标注图落盘、粘贴图落盘 */
export function registerPickersIpc(deps: MainIpcDeps): void {
  const { store, guards, assertAuthorizedReadPath, pickedFiles, pickedFolders, pickedModelFolders } = deps

  ipcMain.handle(IPC_CHANNELS.AgentPickFiles, async () => {
    const mainWindow = deps.getMainWindow()
    if (!mainWindow) return []
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择项目参考资料或图纸附件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '设计资料与办公文件',
          extensions: [
            'dwg',
            'dxf',
            'skp',
            '3dm',
            'obj',
            'fbx',
            'glb',
            'gltf',
            'stl',
            'blend',
            'max',
            'png',
            'jpg',
            'jpeg',
            'webp',
            'pdf',
            'pptx',
            'docx',
            'xlsx',
            'xls',
            'csv',
            'html',
            'md',
            'txt',
            'json'
          ]
        },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    if (res.canceled) return []
    const imgExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg'])
    const out: AgentAttachment[] = []
    for (const p of res.filePaths) {
      try {
        const st = statSync(p)
        if (!st.isFile()) continue
        pickedFiles.add(resolve(p))
        const ext = extname(p).toLowerCase()
        out.push({
          path: p,
          name: basename(p),
          kind: imgExts.has(ext) ? 'image' : 'file',
          size: st.size
        })
      } catch {
        // ignore unreadable
      }
    }
    return out
  })

  ipcMain.handle(
    IPC_CHANNELS.AgentPickFolder,
    async (_e, purpose?: 'project' | 'library' | 'model-settings') => {
      const mainWindow = deps.getMainWindow()
      if (!mainWindow) return null
      const res = await dialog.showOpenDialog(mainWindow, {
        title: '选择本地文件夹',
        properties: ['openDirectory', 'createDirectory']
      })
      if (res.canceled || res.filePaths.length === 0) return null
      const selected = resolve(res.filePaths[0])
      if (purpose === 'project' || purpose === 'library') pickedFolders.add(selected)
      if (purpose === 'model-settings') pickedModelFolders.add(selected)
      return selected
    }
  )

  ipcMain.handle(IPC_CHANNELS.AgentAuthorizeDroppedFile, (_e, filePath: string) => {
    const candidate = resolve(filePath)
    if (!existsSync(candidate) || !statSync(candidate).isFile()) {
      throw new Error('拖放文件不存在或不是普通文件')
    }
    pickedFiles.add(candidate)
    return candidate
  })

  ipcMain.handle(
    IPC_CHANNELS.AgentSaveAnnotatedImage,
    (
      _e,
      payload: { sourcePath: string; dataUrl: string; maskDataUrl?: string; rootDir?: string }
    ) => {
      payload.sourcePath = assertAuthorizedReadPath(payload.sourcePath)
      const root = guards().assertWorkspaceRoot(payload.rootDir || store.getDefaultWorkspaceRoot())
      const dir = resolvePathWithinRoot(root, join(root, 'annotations'))
      mkdirSync(dir, { recursive: true })
      const base = basename(payload.sourcePath, extname(payload.sourcePath))
      const stamp = Date.now()
      const writePng = (dataUrl: string, suffix: string): string => {
        const m = /^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/.exec(dataUrl)
        if (!m) throw new Error('无效的图片 DataURL')
        const outPath = resolvePathWithinRoot(root, join(dir, `${base}_${suffix}_${stamp}.png`))
        writeFileSync(outPath, Buffer.from(m[1], 'base64'))
        return outPath
      }
      const imagePath = writePng(payload.dataUrl, 'annotated')
      const maskPath = payload.maskDataUrl ? writePng(payload.maskDataUrl, 'mask') : undefined
      return { imagePath, ...(maskPath ? { maskPath } : {}) }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.AgentWriteTempImage,
    (_e, payload: { base64: string; name?: string; rootDir?: string }): AgentAttachment => {
      const root = guards().assertWorkspaceRoot(payload.rootDir || store.getDefaultWorkspaceRoot())
      const dir = resolvePathWithinRoot(root, join(root, 'uploads'))
      mkdirSync(dir, { recursive: true })
      const safeName = (payload.name || `paste_${Date.now()}.png`).replace(/[<>:"/\\|?*]/g, '_')
      const target = resolvePathWithinRoot(root, join(dir, safeName))
      const buf = Buffer.from(payload.base64, 'base64')
      writeFileSync(target, buf)
      return { path: target, name: safeName, kind: 'image', size: buf.byteLength }
    }
  )

  // CanvasImportAsset 需要 workspaceRoots / library folders / canvas 资产目录
  ipcMain.handle(
    IPC_CHANNELS.CanvasImportAsset,
    (_e, payload: { sourcePath: string; scope: 'task' | 'global'; rootDir?: string }) => {
      try {
        const authorized = assertAuthorizedReadPath(payload.sourcePath)
        if (!existsSync(authorized)) return { ok: false, error: '源文件不存在' }
        const globalAssetsDir = join(app.getPath('userData'), 'canvas', 'assets')
        const persistentRoots = [
          ...deps.workspaceRoots(),
          ...store.getLibraryFolders(),
          globalAssetsDir
        ]
        if (persistentRoots.some((root) => isPathWithinRoot(root, authorized))) {
          return { ok: true, path: authorized, copied: false }
        }
        const st = statSync(authorized)
        if (st.size > 40 * 1024 * 1024) {
          return { ok: false, error: '文件超过 40MB，请先把它放进当前工作区再添加到画布' }
        }
        const targetDir =
          payload.scope === 'task' && payload.rootDir?.trim()
            ? resolvePathWithinRoot(
                guards().assertWorkspaceRoot(payload.rootDir),
                join(guards().assertWorkspaceRoot(payload.rootDir), '.design-agent', 'canvas-assets')
              )
            : globalAssetsDir
        mkdirSync(targetDir, { recursive: true })
        const ext = extname(authorized)
        const stem = basename(authorized, ext).replace(/[<>:"/\\|?*]/g, '_').slice(0, 48) || 'asset'
        const targetPath = join(targetDir, `${stem}_${randomUUID().slice(0, 8)}${ext}`)
        copyFileSync(authorized, targetPath)
        return { ok: true, path: targetPath, copied: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

}
