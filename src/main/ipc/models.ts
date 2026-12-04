import { ipcMain } from 'electron'
import type { ImageChannelTestLevel, ImageGenChannel, ModelProviderProfile } from '@shared/protocol'
import type { ModelSettingsState } from '@shared/ipc'
import { samePath } from '@shared/workspacePaths'
import { IPC_CHANNELS, type CcSwitchCandidate } from '@shared/ipc'
import {
  fetchChannelModels,
  fillCcSwitchKeys,
  refreshCcSwitchCandidates,
  resolveCcSwitchKey,
  testModelProfileConnection,
  testVisionProfileConnection
} from '../ccSwitchService'
import { testImageChannelConnection } from '../imageChannelTestService'
import { downloadClipModel, getClipModelStatus, rebuildInspirationIndex } from '../inspirationModelService'
import { isMaskedKey, maskSecrets, restoreSecrets } from '../security'
import type { MainIpcDeps } from './types'

/** 模型配置域：设置读写 / 测活 / 拉取模型列表 / CLIP 模型 / 灵感库向量索引重建 / CC Switch */
export function registerModelsIpc(deps: MainIpcDeps): void {
  const { store, guards, assertAuthorizedModelFolder } = deps

  ipcMain.handle(IPC_CHANNELS.ModelsGetSettings, () => maskSecrets(store.getModelSettings()))
  ipcMain.handle(IPC_CHANNELS.ModelsSaveSettings, async (_e, incoming: ModelSettingsState) => {
    const current = store.getModelSettings()
    const settings = restoreSecrets(await fillCcSwitchKeys(deps.pythonExe, incoming), current)
    const requestedFolders: Array<[string | undefined, string | undefined]> = [
      [settings.regulation?.folderPath, current.regulation?.folderPath],
      [settings.inspiration?.folderPath, current.inspiration?.folderPath],
      [settings.inspiration?.clipModelDir, current.inspiration?.clipModelDir]
    ]
    for (const [folder, configuredPath] of requestedFolders) {
      if (!folder?.trim()) continue
      if (
        !configuredPath?.trim() ||
        (!samePath(configuredPath, folder) && !guards().isApprovedModelFolder(folder))
      ) {
        throw new Error(`模型设置目录必须通过系统文件夹选择器选中：${folder}`)
      }
    }
    return maskSecrets(store.saveModelSettings(settings))
  })
  ipcMain.handle(IPC_CHANNELS.ModelsDiscoverCcSwitch, async () => {
    const res = await refreshCcSwitchCandidates(deps.pythonExe)
    const candidates = res.candidates ?? []
    // 回传界面时抹掉真实 Key，只保留“是否存在”与脱敏展示值
    return {
      ...res,
      candidates: candidates.map((c: CcSwitchCandidate) => ({
        ...c,
        apiKey: '',
        hasKey: Boolean(c.apiKey?.trim())
      }))
    }
  })
  // 界面回传的是脱敏 Key：视觉模型不在 profiles 里，要单独按 vision 配置回填
  const restoreTestProfile = async (
    profile: ModelSettingsState['profiles'][number]
  ): Promise<ModelProviderProfile> => {
    let target = profile
    if (profile.ccUid && (!profile.apiKey || isMaskedKey(profile.apiKey))) {
      const key = await deps.ccSwitch.resolveKey(profile.ccUid)
      if (key) target = { ...profile, apiKey: key }
    }
    const savedSettings = store.getModelSettings()
    const savedSource =
      profile.id === 'vision'
        ? savedSettings.vision
        : savedSettings.profiles.find((p) => p.id === profile.id)
    return restoreSecrets(target, savedSource)
  }
  ipcMain.handle(
    IPC_CHANNELS.ModelsTestConnection,
    async (_e, profile: ModelSettingsState['profiles'][number]) =>
      testModelProfileConnection(await restoreTestProfile(profile))
  )
  ipcMain.handle(
    IPC_CHANNELS.ModelsTestVision,
    async (_e, profile: ModelSettingsState['profiles'][number]) =>
      testVisionProfileConnection(await restoreTestProfile(profile))
  )
  ipcMain.handle(
    IPC_CHANNELS.ModelsTestImageChannel,
    (_e, channel: ImageGenChannel, level: ImageChannelTestLevel) => {
      const saved = store.getModelSettings().imageGen as { channels?: ImageGenChannel[]; apiKey?: string } | undefined
      const savedChannel = saved?.channels?.find((c) => c.id === channel.id) ?? { apiKey: saved?.apiKey ?? '' }
      return testImageChannelConnection(restoreSecrets(channel, savedChannel), level)
    }
  )
  ipcMain.handle(
    IPC_CHANNELS.ModelsFetchModelList,
    async (
      _e,
      payload: {
        id?: string
        ccUid?: string
        baseUrl: string
        apiKey: string
        protocol?: 'openai' | 'anthropic'
        authStyle?: import('@shared/protocol').AnthropicAuthStyle
        source?: 'llm' | 'image'
      }
    ) => {
      let apiKey = payload.apiKey ?? ''
      if (payload.ccUid && (!apiKey || isMaskedKey(apiKey))) {
        const key = await resolveCcSwitchKey(deps.pythonExe, payload.ccUid)
        if (key) apiKey = key
      }
      if (!apiKey || isMaskedKey(apiKey)) {
        const savedSettings = store.getModelSettings()
        if (payload.source === 'image') {
          const img = savedSettings.imageGen as { channels?: ImageGenChannel[]; apiKey?: string } | undefined
          const ch = payload.id ? img?.channels?.find((c) => c.id === payload.id) : undefined
          apiKey = ch?.apiKey || img?.apiKey || apiKey
        } else if (payload.id) {
          const prof = savedSettings.profiles.find((p) => p.id === payload.id)
          if (prof?.apiKey) apiKey = prof.apiKey
        }
      }
      return fetchChannelModels({
        baseUrl: payload.baseUrl,
        apiKey,
        protocol: payload.protocol,
        authStyle: payload.authStyle
      })
    }
  )
  ipcMain.handle(IPC_CHANNELS.ModelsGetClipModelStatus, (_e, modelDir: string) =>
    getClipModelStatus(
      assertAuthorizedModelFolder(modelDir, store.getModelSettings().inspiration?.clipModelDir)
    )
  )
  ipcMain.handle(IPC_CHANNELS.ModelsDownloadClipModel, (e, modelDir: string) =>
    downloadClipModel(
      assertAuthorizedModelFolder(modelDir, store.getModelSettings().inspiration?.clipModelDir),
      (p) => {
        if (!e.sender.isDestroyed()) {
          e.sender.send(IPC_CHANNELS.ModelsClipModelDownloadProgress, p)
        }
      }
    )
  )
  ipcMain.handle(
    IPC_CHANNELS.ModelsRebuildInspirationIndex,
    (e, payload: { folder: string; clipModelDir?: string }) =>
      rebuildInspirationIndex({
        folder: assertAuthorizedModelFolder(
          payload.folder,
          store.getModelSettings().inspiration?.folderPath
        ),
        clipModelDir: payload.clipModelDir
          ? assertAuthorizedModelFolder(
              payload.clipModelDir,
              store.getModelSettings().inspiration?.clipModelDir
            )
          : undefined,
        onProgress: (p) => {
          if (!e.sender.isDestroyed()) {
            e.sender.send(IPC_CHANNELS.ModelsInspirationRebuildProgress, p)
          }
        }
      })
  )

}
