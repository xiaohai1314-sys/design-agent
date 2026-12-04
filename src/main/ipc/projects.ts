import { ipcMain } from 'electron'
import { join, resolve } from 'node:path'
import { IPC_CHANNELS, type ProjectMeta } from '@shared/ipc'
import type { ProjectProfile } from '@shared/projectProfile'
import type { MainIpcDeps } from './types'
import { isPathWithinRoot } from '@shared/workspacePaths'

/** 项目空间域：项目 CRUD、项目记忆/章程/档案/元数据 */
export function registerProjectsIpc(deps: MainIpcDeps): void {
  const { store, guards } = deps

  ipcMain.handle(IPC_CHANNELS.ProjectsList, () => store.listProjects())
  ipcMain.handle(IPC_CHANNELS.ProjectsCreate, (_e, payload: { name: string; folderPath: string }) => {
    const picked = guards().isApprovedPickedFolder(payload.folderPath)
    const registered = deps.workspaceRoots().some((root) => isPathWithinRoot(root, payload.folderPath))
    if (!picked && !registered) throw new Error('项目文件夹必须由系统文件夹选择器选中')
    return store.createProject(payload.name, resolve(payload.folderPath))
  })
  ipcMain.handle(IPC_CHANNELS.ProjectsDelete, (_e, projectId: string) => {
    store.deleteProject(guards().requireKnownProjectId(projectId))
  })
  ipcMain.handle(IPC_CHANNELS.ProjectsReadMemory, (_e, projectId: string) =>
    store.readProjectMemory(guards().requireKnownProjectId(projectId))
  )
  ipcMain.handle(IPC_CHANNELS.ProjectsReadCharter, (_e, rootDir: string) => {
    const root = guards().assertWorkspaceRoot(rootDir)
    guards().assertWorkspacePath(join(root, 'DESIGN-AGENT.md'), root)
    return store.readCharter(root)
  })
  ipcMain.handle(IPC_CHANNELS.ProjectsSaveCharter, (_e, payload: { rootDir: string; content: string }) => {
    const root = guards().assertWorkspaceRoot(payload.rootDir)
    guards().assertWorkspacePath(join(root, 'DESIGN-AGENT.md'), root)
    store.saveCharter(root, payload.content)
  })
  ipcMain.handle(IPC_CHANNELS.ProjectsRename, (_e, payload: { projectId: string; name: string }) =>
    store.renameProject(guards().requireKnownProjectId(payload.projectId), payload.name)
  )
  ipcMain.handle(IPC_CHANNELS.ProjectsReadMeta, (_e, projectId: string) =>
    store.readProjectMeta(guards().requireKnownProjectId(projectId))
  )
  ipcMain.handle(
    IPC_CHANNELS.ProjectsUpdateMeta,
    (_e, payload: { projectId: string; meta: ProjectMeta }) =>
      store.updateProjectMeta(guards().requireKnownProjectId(payload.projectId), payload.meta)
  )
  ipcMain.handle(IPC_CHANNELS.ProjectsReadProfile, (_e, projectId: string) =>
    store.readProjectProfile(guards().requireKnownProjectId(projectId))
  )
  ipcMain.handle(IPC_CHANNELS.ProjectsRecentDeliverables, (_e, projectId: string) =>
    store.projectRecentDeliverables(guards().requireKnownProjectId(projectId))
  )
  ipcMain.handle(
    IPC_CHANNELS.ProjectsSaveProfile,
    (_e, payload: { projectId: string; profile: ProjectProfile }) => {
      const id = guards().requireKnownProjectId(payload.projectId)
      const profile = payload.profile
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
        throw new Error('项目档案格式不合法')
      }
      if (JSON.stringify(profile).length > 2 * 1024 * 1024) throw new Error('项目档案超过 2MB')
      return store.saveProjectProfile(id, profile)
    }
  )
}
