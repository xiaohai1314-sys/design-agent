import { ipcMain } from 'electron'
import type { ImageChannelTestLevel, ImageGenChannel, ModelProviderProfile } from '@shared/protocol'
import type { ModelSettingsState } from '@shared/ipc'
import { IPC_CHANNELS, type CcSwitchCandidate } from '@shared/ipc'
import { sameOrigin } from '@shared/urlOrigin'
import {
  fetchChannelModels,
  fillCcSwitchKeys,
  findCcSwitchCandidate,
  refreshCcSwitchCandidates,
  resolveCcSwitchKey,
  testModelProfileConnection,
  testVisionProfileConnection
} from '../ccSwitchService'
import { testImageChannelConnection } from '../imageChannelTestService'
import { downloadClipModel, getClipModelStatus, rebuildInspirationIndex } from '../inspirationModelService'
import { isMaskedKey, maskSecrets, restoreSecrets } from '../security'
import type { MainIpcDeps } from './types'
import { assertRequestedFoldersApproved } from './settingsFolderGuard'
import { keyBackfillAllowed } from './keyBackfill'

/** 模型配置域：设置读写 / 测活 / 拉取模型列表 / CLIP 模型 / 灵感库向量索引重建 / CC Switch */
export function registerModelsIpc(deps: MainIpcDeps): void {
  const { store, guards, assertAuthorizedModelFolder } = deps

  // 保存时 restoreSecrets 会按 id 回填脱敏 Key：若同一条目的 baseUrl 被改到别的
  // 域名，旧 Key 必须清掉，否则会被保存并随「测试连接」泄露给第三方
  const dropSecretsOnOriginChange = (next: ModelSettingsState, current: ModelSettingsState): void => {
    const curProfiles = new Map(current.profiles.map((p) => [p.id, p]))
    for (const p of next.profiles) {
      const cur = curProfiles.get(p.id)
      if (cur && !sameOrigin(p.baseUrl, cur.baseUrl)) p.apiKey = ''
    }
    if (next.vision && current.vision && !sameOrigin(next.vision.baseUrl, current.vision.baseUrl)) {
      next.vision.apiKey = ''
    }
    const curImg = current.imageGen
    if (next.imageGen) {
      if (curImg && !sameOrigin(next.imageGen.baseUrl, curImg.baseUrl)) next.imageGen.apiKey = ''
      const curChannels = new Map((curImg?.channels ?? []).map((c) => [c.id, c]))
      for (const ch of next.imageGen.channels ?? []) {
        const cur = curChannels.get(ch.id)
        if (cur && !sameOrigin(ch.baseUrl, cur.baseUrl)) ch.apiKey = ''
      }
    }
  }

  ipcMain.handle(IPC_CHANNELS.ModelsGetSettings, () => maskSecrets(store.getModelSettings()))
  ipcMain.handle(IPC_CHANNELS.ModelsSaveSettings, async (_e, incoming: ModelSettingsState) => {
    const current = store.getModelSettings()
    const settings = restoreSecrets(await fillCcSwitchKeys(deps.pythonExe, incoming), current)
    dropSecretsOnOriginChange(settings, current)
    const requestedFolders: Array<[string | undefined, string | undefined]> = [
      [settings.regulation?.folderPath, current.regulation?.folderPath],
      [settings.documents?.folderPath, current.documents?.folderPath],
      [settings.inspiration?.folderPath, current.inspiration?.folderPath],
      [settings.inspiration?.clipModelDir, current.inspiration?.clipModelDir]
    ]
    assertRequestedFoldersApproved(requestedFolders, (folder) => guards().isApprovedModelFolder(folder))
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
    const savedSettings = store.getModelSettings()
    const savedSource =
      profile.id === 'vision'
        ? savedSettings.vision
        : savedSettings.profiles.find((p) => p.id === profile.id)
    // 只有请求的 baseUrl 与可信来源同源时才回填真实 Key，防止把 Key 发往任意地址。
    // 可信来源除已保存配置外还包括 CC Switch 候选本身：导入弹窗里点「测试连接」时
    // 候选尚未保存（savedSource 为 undefined），不放行会拿着空 Key 必然失败。
    let candidateBaseUrl: string | undefined
    if (!savedSource && profile.ccUid) {
      candidateBaseUrl = (await findCcSwitchCandidate(deps.pythonExe, profile.ccUid))?.baseUrl
    }
    if (
      !keyBackfillAllowed({
        requestedBaseUrl: profile.baseUrl,
        savedBaseUrl: savedSource?.baseUrl,
        candidateBaseUrl
      })
    ) {
      return profile
    }

    let target = profile
    if (profile.ccUid && (!profile.apiKey || isMaskedKey(profile.apiKey))) {
      const key = await deps.ccSwitch.resolveKey(profile.ccUid)
      if (key) target = { ...profile, apiKey: key }
    }
    return savedSource ? restoreSecrets(target, savedSource) : target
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
    async (_e, channel: ImageGenChannel, level: ImageChannelTestLevel) => {
      const imageGen = store.getModelSettings().imageGen
      const savedChannel = imageGen.channels?.find((c) => c.id === channel.id) ?? imageGen
      let target = sameOrigin(channel.baseUrl, savedChannel.baseUrl)
        ? restoreSecrets(channel, savedChannel)
        : channel
      // CC Switch 导入、保存前测试：Key 只存在于 ccUid 对应的 CC Switch 记录里，
      // 不回填则探活必败（与 LLM 测试连接的 restoreTestProfile 同口径）。
      // 必须校验同源：用户把 baseUrl 改成别的域名再点测试时，不能把真实 Key 带过去
      if (
        typeof channel.ccUid === 'string' &&
        channel.ccUid &&
        (!target.apiKey || isMaskedKey(target.apiKey))
      ) {
        const candidateBaseUrl = (await findCcSwitchCandidate(deps.pythonExe, channel.ccUid))?.baseUrl
        if (
          keyBackfillAllowed({
            requestedBaseUrl: channel.baseUrl,
            savedBaseUrl: savedChannel.baseUrl,
            candidateBaseUrl
          })
        ) {
          const key = await resolveCcSwitchKey(deps.pythonExe, channel.ccUid)
          if (key) target = { ...target, apiKey: key }
        }
      }
      return testImageChannelConnection(target, level)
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
      const savedSettings = store.getModelSettings()
      let apiKey = payload.apiKey ?? ''
      if (payload.source === 'image') {
        const img = savedSettings.imageGen
        const ch = payload.id ? img.channels?.find((c) => c.id === payload.id) : undefined
        if ((!apiKey || isMaskedKey(apiKey)) && ch?.apiKey && sameOrigin(payload.baseUrl, ch.baseUrl)) {
          apiKey = ch.apiKey
        }
        if ((!apiKey || isMaskedKey(apiKey)) && img.apiKey && sameOrigin(payload.baseUrl, img.baseUrl)) {
          apiKey = img.apiKey
        }
      } else {
        const savedProfile = payload.id
          ? savedSettings.profiles.find((p) => p.id === payload.id)
          : payload.ccUid
            ? savedSettings.profiles.find((p) => p.ccUid === payload.ccUid)
            : undefined
        const savedOriginOk = Boolean(
          savedProfile && sameOrigin(payload.baseUrl, savedProfile.baseUrl)
        )
        let candidateBaseUrl: string | undefined
        if (!savedOriginOk && payload.ccUid) {
          candidateBaseUrl = (await findCcSwitchCandidate(deps.pythonExe, payload.ccUid))?.baseUrl
        }
        const originOk = keyBackfillAllowed({
          requestedBaseUrl: payload.baseUrl,
          savedBaseUrl: savedProfile?.baseUrl,
          candidateBaseUrl
        })
        if (payload.ccUid && (!apiKey || isMaskedKey(apiKey)) && originOk) {
          const key = await resolveCcSwitchKey(deps.pythonExe, payload.ccUid)
          if (key) apiKey = key
        }
        if ((!apiKey || isMaskedKey(apiKey)) && savedOriginOk && savedProfile?.apiKey) {
          apiKey = savedProfile.apiKey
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
