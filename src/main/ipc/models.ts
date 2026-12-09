import { ipcMain } from 'electron'
import type {
  ImageChannelTestLevel,
  ImageGenChannel,
  ModelProviderProfile,
  WebSearchConfig,
  WebSearchResultItem
} from '@shared/protocol'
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
import {
  cancelClipModelDownload,
  downloadClipModel,
  getClipModelStatus,
  rebuildInspirationIndex
} from '../inspirationModelService'
import { searchLocalInspiration } from '../inspirationSearchService'
import { isMaskedKey, maskSecrets, restoreSecrets } from '../security'
import { runWebSearch } from '@shared/webSearch'
import type { MainIpcDeps } from './types'
import { assertRequestedFoldersApproved } from './settingsFolderGuard'
import { keyBackfillAllowed } from './keyBackfill'
import { effectiveImageChannelBaseUrl, imageChannelSourceChanged } from '@shared/effectiveChannelBase'

/** 模型配置域：设置读写 / 测活 / 拉取模型列表 / CLIP 模型 / 灵感库向量索引重建 / CC Switch */
export function registerModelsIpc(deps: MainIpcDeps): void {
  const { store, guards, assertAuthorizedModelFolder } = deps

  // restoreSecrets / fillCcSwitchKeys 会按 id 回填脱敏或空的 Key：若同一条目的
  // baseUrl 被改到别的域名，旧 Key 必须清掉，否则会随「测试连接」泄露给第三方。
  // 但用户主动填了新服务商的真实 Key 时必须保留——只清「掩码/空」的占位值，
  // 且判断基于提交的 incoming（restore 之后已无法区分）。
  type KeyRef = string
  const originChangedPlaceholders = (next: ModelSettingsState, current: ModelSettingsState): Set<KeyRef> => {
    const changed = new Set<KeyRef>()
    const isPlaceholder = (k?: string): boolean => !k || isMaskedKey(k)
    const curProfiles = new Map(current.profiles.map((p) => [p.id, p]))
    for (const p of next.profiles) {
      const cur = curProfiles.get(p.id)
      if (cur && !sameOrigin(p.baseUrl, cur.baseUrl) && isPlaceholder(p.apiKey)) {
        changed.add(`profile:${p.id}`)
      }
    }
    if (
      next.vision &&
      current.vision &&
      !sameOrigin(next.vision.baseUrl, current.vision.baseUrl) &&
      isPlaceholder(next.vision.apiKey)
    ) {
      changed.add('vision')
    }
    const curImg = current.imageGen
    if (next.imageGen) {
      const nextPrimary = next.imageGen.channels?.[0] ?? next.imageGen
      const curPrimary = curImg?.channels?.[0] ?? curImg
      if (curImg && imageChannelSourceChanged(nextPrimary, curPrimary) && isPlaceholder(next.imageGen.apiKey)) {
        changed.add('imageGen')
      }
      const curChannels = new Map((curImg?.channels ?? []).map((c) => [c.id, c]))
      for (const ch of next.imageGen.channels ?? []) {
        const cur = curChannels.get(ch.id)
        if (cur && imageChannelSourceChanged(ch, cur) && isPlaceholder(ch.apiKey)) {
          changed.add(`channel:${ch.id}`)
        }
      }
    }
    if (
      next.webSearch &&
      current.webSearch &&
      next.webSearch.provider !== current.webSearch.provider &&
      isPlaceholder(next.webSearch.apiKey)
    ) {
      changed.add('webSearch')
    }
    return changed
  }

  const clearKeysByRef = (settings: ModelSettingsState, refs: Set<KeyRef>): void => {
    if (refs.size === 0) return
    for (const p of settings.profiles) {
      if (refs.has(`profile:${p.id}`)) p.apiKey = ''
    }
    if (refs.has('vision') && settings.vision) settings.vision.apiKey = ''
    if (refs.has('imageGen') && settings.imageGen) settings.imageGen.apiKey = ''
    if (settings.imageGen) {
      for (const ch of settings.imageGen.channels ?? []) {
        if (refs.has(`channel:${ch.id}`)) ch.apiKey = ''
      }
    }
    if (refs.has('webSearch') && settings.webSearch) settings.webSearch.apiKey = ''
  }

  ipcMain.handle(IPC_CHANNELS.ModelsGetSettings, () => maskSecrets(store.getModelSettings()))
  ipcMain.handle(IPC_CHANNELS.ModelsSaveSettings, async (_e, incoming: ModelSettingsState) => {
    const current = store.getModelSettings()
    // 先基于 incoming 判定哪些条目是「改了 baseUrl 但 Key 仍是占位值」，
    // 再回填，最后把这些条目的 Key 清空（用户新填的明文 Key 不在集合里，会被保留）
    const placeholderRefs = originChangedPlaceholders(incoming, current)
    const settings = restoreSecrets(await fillCcSwitchKeys(deps.pythonExe, incoming), current)
    clearKeysByRef(settings, placeholderRefs)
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
    // 已保存档案且请求地址同源时先把真实 Key 回填到 target；CC Switch 的 Key 只在
    // 仍需补 Key 时按候选地址同源校验后取，不能让已保存档案因 ccUid 被误清空。
    const savedOriginOk = savedSource ? sameOrigin(profile.baseUrl, savedSource.baseUrl) : false
    let target = savedOriginOk ? restoreSecrets(profile, savedSource) : profile
    if (
      profile.ccUid &&
      (!target.apiKey || isMaskedKey(target.apiKey))
    ) {
      const candidate = await findCcSwitchCandidate(deps.pythonExe, profile.ccUid)
      const candidateBaseUrl = candidate?.baseUrl
      if (candidate?.apiKey && sameOrigin(profile.baseUrl, candidateBaseUrl)) {
        const key = await deps.ccSwitch.resolveKey(profile.ccUid)
        if (key) target = { ...target, apiKey: key }
      } else {
        target = { ...target, apiKey: '' }
      }
    }
    return isMaskedKey(target.apiKey) ? { ...target, apiKey: '' } : target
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
      const savedChannel =
        !channel.id || channel.id === 'primary'
          ? imageGen.channels?.[0] ?? imageGen
          : imageGen.channels?.find((c) => c.id === channel.id)
      const targetBaseUrl = effectiveImageChannelBaseUrl(channel, level)
      const savedBaseUrl = effectiveImageChannelBaseUrl(savedChannel, level)
      let target =
        targetBaseUrl && savedBaseUrl && sameOrigin(targetBaseUrl, savedBaseUrl)
          ? restoreSecrets(channel, savedChannel)
          : channel
      // 同源回填后仍可能是脱敏占位：绝不能把掩码当真实 Key 发给服务端
      if (isMaskedKey(target.apiKey)) target = { ...target, apiKey: '' }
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
            requestedBaseUrl: targetBaseUrl,
            savedBaseUrl,
            candidateBaseUrl,
            requireCandidateOrigin: true
          }) &&
          candidateBaseUrl &&
          sameOrigin(targetBaseUrl, candidateBaseUrl)
        ) {
          const key = await resolveCcSwitchKey(deps.pythonExe, channel.ccUid)
          if (key) target = { ...target, apiKey: key }
        }
      }
      if (isMaskedKey(target.apiKey)) target = { ...target, apiKey: '' }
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
        protocol?: 'openai' | 'anthropic' | ImageGenChannel['protocol']
        authStyle?: import('@shared/protocol').AnthropicAuthStyle
        source?: 'llm' | 'image'
      }
    ) => {
      const savedSettings = store.getModelSettings()
      let apiKey = payload.apiKey ?? ''
      if (payload.source === 'image') {
        const img = savedSettings.imageGen
        const ch = payload.id ? img.channels?.find((c) => c.id === payload.id) : undefined
        const imageChannelLike = {
          ...(ch ?? {}),
          baseUrl: payload.baseUrl,
          protocol:
            payload.protocol === 'auto' ||
            payload.protocol === 'chat-first' ||
            payload.protocol === 'images-first' ||
            payload.protocol === 'ark' ||
            payload.protocol === 'controlnet'
              ? payload.protocol
              : ch?.protocol
        }
        const effectivePayloadBase = effectiveImageChannelBaseUrl(imageChannelLike, 'probe')
        if (
          (!apiKey || isMaskedKey(apiKey)) &&
          ch?.apiKey &&
          sameOrigin(effectivePayloadBase, effectiveImageChannelBaseUrl(ch, 'probe'))
        ) {
          apiKey = ch.apiKey
        }
        if (
          (!apiKey || isMaskedKey(apiKey)) &&
          img.apiKey &&
          sameOrigin(effectivePayloadBase, effectiveImageChannelBaseUrl(img, 'probe'))
        ) {
          apiKey = img.apiKey
        }
        if (payload.ccUid && (!apiKey || isMaskedKey(apiKey))) {
          const candidate = await findCcSwitchCandidate(deps.pythonExe, payload.ccUid)
          if (candidate?.apiKey && sameOrigin(effectivePayloadBase, candidate.baseUrl)) {
            const key = await resolveCcSwitchKey(deps.pythonExe, payload.ccUid)
            if (key) apiKey = key
          }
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
          const candidate = await findCcSwitchCandidate(deps.pythonExe, payload.ccUid)
          if (candidate?.apiKey && sameOrigin(payload.baseUrl, candidate.baseUrl)) {
            const key = await resolveCcSwitchKey(deps.pythonExe, payload.ccUid)
            if (key) apiKey = key
          }
        }
        if ((!apiKey || isMaskedKey(apiKey)) && savedOriginOk && savedProfile?.apiKey) {
          apiKey = savedProfile.apiKey
        }
      }
      if (isMaskedKey(apiKey)) apiKey = ''
      return fetchChannelModels({
        baseUrl: payload.baseUrl,
        apiKey,
        protocol: payload.protocol === 'openai' || payload.protocol === 'anthropic' ? payload.protocol : undefined,
        authStyle: payload.authStyle
      })
    }
  )
  ipcMain.handle(IPC_CHANNELS.ModelsGetClipModelStatus, (_e, modelDir: string) =>
    getClipModelStatus(
      assertAuthorizedModelFolder(modelDir, store.getModelSettings().inspiration?.clipModelDir)
    )
  )
  ipcMain.handle(
    IPC_CHANNELS.ModelsDownloadClipModel,
    async (
      e,
      payload:
        | string
        | { modelDir: string; mirror?: 'huggingface' | 'hf-mirror' | 'custom'; customUrl?: string }
    ) => {
      const modelDir = typeof payload === 'string' ? payload : payload.modelDir
      const mirror = typeof payload === 'string' ? store.getModelSettings().inspiration?.clipMirror : payload.mirror
      const customUrl =
        typeof payload === 'string' ? store.getModelSettings().inspiration?.clipMirrorUrl : payload.customUrl
      const targetDir = assertAuthorizedModelFolder(
        modelDir,
        store.getModelSettings().inspiration?.clipModelDir
      )
      // 纳入统一任务账本：JobDock 可见、可取消、同目录重复提交幂等复用
      const tracked = await deps.jobManager.track({
        kind: 'clip-download',
        title: '下载 CLIP 向量模型',
        idempotencyKey: `clip-download:${targetDir}`,
        input: { modelDir: targetDir, mirror, customUrl },
        cancellable: true,
        registerCanceller: (jobId) => {
          deps.jobManager.registerCanceller(jobId, () => {
            cancelClipModelDownload()
          })
        },
        execute: async ({ report }) =>
          downloadClipModel({ modelDir: targetDir, mirror, customUrl }, (p) => {
            if (!e.sender.isDestroyed()) {
              e.sender.send(IPC_CHANNELS.ModelsClipModelDownloadProgress, p)
            }
            report({
              step: p.file ? `下载 ${p.file}` : '下载模型…',
              progress: p.overallRatio * 100
            })
          })
      })
      // 幂等命中：不重复下载，直接返回当前磁盘状态
      if (tracked.reused) return getClipModelStatus(targetDir)
      return tracked.result!
    }
  )
  ipcMain.handle(IPC_CHANNELS.ModelsCancelClipModel, () => {
    const cancelled = cancelClipModelDownload()
    // 同步把账本里进行中的下载任务落为 cancelled（JobDock 的停止按钮走同一路径）
    for (const job of deps.jobManager.list()) {
      if (job.kind === 'clip-download' && job.status === 'running') {
        deps.jobManager.cancel(job.id)
      }
    }
    return { cancelled }
  })
  ipcMain.handle(
    IPC_CHANNELS.ModelsSearchInspiration,
    (_e, payload: { query?: string; imagePath?: string; kind?: 'recipe' | 'asset'; limit?: number } | null) => {
      const insp = store.getModelSettings().inspiration
      const raw = payload && typeof payload === 'object' ? payload : {}
      const query = typeof raw.query === 'string' ? raw.query.slice(0, 500) : ''
      const imagePath =
        typeof raw.imagePath === 'string' && raw.imagePath.trim()
          ? deps.assertAuthorizedReadPath(raw.imagePath.trim())
          : undefined
      const limit = Number.isFinite(raw.limit) ? Math.max(1, Math.min(60, Math.floor(raw.limit!))) : 24
      return searchLocalInspiration({
        folder: insp?.folderPath,
        clipModelDir: insp?.clipModelDir,
        query,
        imagePath,
        kind: raw.kind === 'recipe' || raw.kind === 'asset' ? raw.kind : undefined,
        limit
      })
    }
  )
  ipcMain.handle(
    IPC_CHANNELS.ModelsRebuildInspirationIndex,
    async (e, payload: { folder: string; clipModelDir?: string }) => {
      const folder = assertAuthorizedModelFolder(
        payload.folder,
        store.getModelSettings().inspiration?.folderPath
      )
      const clipModelDir = payload.clipModelDir
        ? assertAuthorizedModelFolder(
            payload.clipModelDir,
            store.getModelSettings().inspiration?.clipModelDir
          )
        : undefined
      // 纳入统一任务账本：JobDock 可见、重启后如实标记中断、同目录重复提交幂等复用
      const tracked = await deps.jobManager.track({
        kind: 'inspiration-rebuild',
        title: '重建灵感库索引',
        idempotencyKey: `inspiration-rebuild:${folder}:${clipModelDir ?? ''}`,
        input: { folder, clipModelDir },
        execute: async ({ report }) => {
          const result = await rebuildInspirationIndex({
            folder,
            clipModelDir,
            onProgress: (p) => {
              if (!e.sender.isDestroyed()) {
                e.sender.send(IPC_CHANNELS.ModelsInspirationRebuildProgress, p)
              }
              const total = p.total ?? 0
              const done = p.done ?? 0
              const step =
                p.phase === 'scan'
                  ? '扫描灵感库目录…'
                  : p.phase === 'write'
                    ? '写入索引…'
                    : `计算图文向量 ${done}/${total || '?'}`
              report({ step, progress: total > 0 ? (done / total) * 100 : undefined })
            }
          })
          // 服务把可预期失败（目录不存在等）以 ok:false 返回：抛出让账本落 failed
          if (!result.ok) throw new Error(result.error ?? '灵感库索引重建失败')
          return result
        }
      })
      if (tracked.reused) throw new Error('该目录的索引重建已在进行中，请稍候')
      return tracked.result!
    }
  )

  // 设置页「测试搜索」：用草稿或已保存配置真实打一次检索，暴露 Key 错误 / 国内直连被拦等问题
  ipcMain.handle(
    IPC_CHANNELS.WebSearchTest,
    async (
      _e,
      payload: { query?: string; config?: WebSearchConfig } = {}
    ): Promise<{
      ok: boolean
      provider?: string
      results?: WebSearchResultItem[]
      error?: string
    }> => {
      const saved = store.getModelSettings().webSearch
      const draft = payload.config ?? saved
      if (!draft) return { ok: false, error: '尚未配置联网搜索' }
      let apiKey = draft.apiKey ?? ''
      // 脱敏占位值只在同厂商时回填真实 Key；跨厂商必须清零，绝不能把掩码当 Key 发给别家服务器
      if (isMaskedKey(apiKey)) {
        apiKey = saved && saved.provider === draft.provider ? (saved.apiKey ?? '') : ''
      }
      // 选了付费通道却没 Key 时直接报错，不能静默降级去打 DuckDuckGo 误导用户
      if (draft.provider !== 'duckduckgo' && !apiKey.trim()) {
        return { ok: false, error: '请先填写对应搜索引擎的 API Key 再测试' }
      }
      try {
        const { provider, results } = await runWebSearch({
          config: { ...draft, apiKey },
          query: payload.query?.trim() || '建筑设计 防火规范 最新版',
          signal: AbortSignal.timeout(20_000)
        })
        return { ok: true, provider, results }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )
}
