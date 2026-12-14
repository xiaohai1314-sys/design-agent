import React, { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Play } from 'lucide-react'
import { getMeshVendorMeta, MESH_VENDOR_PRESET_OPTIONS } from '@shared/modelingPresets'
import type { DepthEstimationProtocol, MeshGenProtocol, MeshVendorPreset } from '@shared/modelingTypes'
import type { ImageChannelTestResult, ImageGenChannel } from '@shared/protocol'

export const DepthProtocolFields: React.FC<{
  channel: ImageGenChannel
  onUpdateChannel: (id: string, patch: Partial<ImageGenChannel>) => void
  /** 是否挂载在主渠道（主渠道的 channel.model 是生图模型，留空回落容易误发） */
  isPrimary?: boolean
}> = ({ channel, onUpdateChannel, isPrimary = false }) => {
  const depth: DepthEstimationProtocol = channel.depth ?? {}
  const fallbackImageModel = isPrimary && !depth.model?.trim() ? channel.model.trim() : ''
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ImageChannelTestResult | null>(null)
  const reqSeqRef = useRef(0)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const invalidate = (): void => {
    reqSeqRef.current += 1
    setTestResult(null)
    setTesting(false)
  }
  useEffect(() => {
    invalidate()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    channel.id,
    channel.baseUrl,
    channel.apiKey,
    channel.model,
    depth.enabled,
    depth.submitPath,
    depth.model,
    depth.imageField,
    depth.resultField,
    depth.pollPath,
    depth.taskIdField,
    depth.statusField,
    depth.pollIntervalMs
  ])
  const patch = (p: Partial<DepthEstimationProtocol>): void => {
    invalidate()
    onUpdateChannel(channel.id, { depth: { ...depth, ...p } })
  }
  const runTest = async (): Promise<void> => {
    const seq = ++reqSeqRef.current
    setTesting(true)
    setTestResult(null)
    try {
      const res = await window.designAgent.models.testImageChannel(channel, 'depth')
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setTestResult(res)
    } catch (err) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setTestResult({
        ok: false,
        level: 'depth',
        latencyMs: 0,
        error: err instanceof Error ? err.message : String(err)
      })
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setTesting(false)
    }
  }

  const textField = (
    label: string,
    key: keyof DepthEstimationProtocol,
    placeholder: string,
    warn = false
  ): React.ReactNode => (
    <label className="block">
      <span className="block text-xs text-subtle-ink mb-1">{label}</span>
      <input
        type="text"
        value={(depth[key] as string | undefined) ?? ''}
        onChange={(e) => patch({ [key]: e.target.value || undefined })}
        placeholder={placeholder}
        className={`w-full px-2.5 py-1.5 rounded-lg border bg-surface outline-none focus:border-brand text-sm ${
          warn ? 'border-amber-400' : 'border-line'
        }`}
      />
    </label>
  )

  return (
    <div className="rounded-xl border border-line p-3 space-y-3">
      <label className="flex items-center gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={Boolean(depth.enabled)}
          onChange={(e) => patch({ enabled: e.target.checked })}
          className="w-4 h-4 rounded accent-[#1F4E5F]"
        />
        <span className="font-medium text-secondary-ink">启用本渠道的深度估计（单图反推管线）</span>
      </label>
      <div className="text-xs text-subtle-ink">
        深度默认走同步接口：POST {'{'} 模型, 原图字段: data URL {'}'}，按结果字段路径取深度图
        （URL 或 base64；响应本身是图片时直接用）；同时填了轮询端点与任务 id 字段则改走异步轮询。
        没有深度服务就不要开——不开时反推管线会在依据包里明示跳过深度步，不会假装有深度。
      </div>
      {depth.enabled && (
        <div className="grid grid-cols-2 gap-3">
          {fallbackImageModel && (
            <div className="col-span-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
              当前未填写深度模型，留空将沿用主渠道生图模型「{fallbackImageModel}」发往深度端点，通常会导致接口报错，请填写具体深度模型名。
            </div>
          )}
          {textField(
            isPrimary ? '深度模型（主渠道请单独填写）' : '深度模型（留空用渠道模型）',
            'model',
            '如 depth-anything / marigold',
            Boolean(fallbackImageModel)
          )}
          {textField('提交端点', 'submitPath', '/depth')}
          {textField('原图字段名', 'imageField', 'image')}
          {textField('深度图字段路径', 'resultField', 'depth_image（可写 data.depth_image）')}
          {textField('轮询端点（留空=同步）', 'pollPath', '/depth/tasks/{taskId}')}
          {textField('任务 id 字段（异步必填）', 'taskIdField', 'data.task_id')}
          {textField('轮询状态字段', 'statusField', 'status')}
        </div>
      )}
      {depth.enabled && depth.pollPath && depth.taskIdField && (
        <div className="text-xs text-subtle-ink">
          已按异步模式执行：提交只返回任务 id，随后按状态字段轮询到完成再取深度图（最长 10 分钟）。
        </div>
      )}
      {depth.enabled && (
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => void runTest()}
            disabled={testing}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line text-xs text-secondary-ink hover:bg-canvas disabled:opacity-60"
          >
            {testing ? <LoaderCircle size={13} className="animate-spin" /> : <Play size={13} />}
            测试深度协议
          </button>
          {testResult && (
            <span
              className={`text-xs ${testResult.ok ? (testResult.warning ? 'text-amber-700' : 'text-emerald-700') : 'text-rose-600'}`}
            >
              {testResult.ok ? (testResult.warning ? '⚠ ' : '✅ ') : '❌ '}
              {testResult.ok
                ? (testResult.warning ?? testResult.detail ?? `可达（${testResult.latencyMs}ms）`)
                : testResult.error}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * 渠道图生 3D（网格毛坯）协议字段组（建模真实度第 4 项）：支持 Tripo / Meshy / 混元 3D 预设
 * 及自定义端点配置。毛坯只作参考层，永不直接交付。
 */
export const MeshGenProtocolFields: React.FC<{
  channel: ImageGenChannel
  onUpdateChannel: (id: string, patch: Partial<ImageGenChannel>) => void
  /** 是否挂载在主渠道（主渠道的 channel.model 是生图模型，留空回落容易误发） */
  isPrimary?: boolean
}> = ({ channel, onUpdateChannel, isPrimary = false }) => {
  const meshGen: MeshGenProtocol = channel.meshGen ?? {}
  const meta = getMeshVendorMeta(meshGen.preset)
  // 混元 3D 预设请求体不携带模型字段，无需提示模型回落
  const fallbackImageModel =
    isPrimary && meshGen.preset !== 'hunyuan3d' && !meshGen.model?.trim() ? channel.model.trim() : ''
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ImageChannelTestResult | null>(null)
  const reqSeqRef = useRef(0)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const invalidate = (): void => {
    reqSeqRef.current += 1
    setTestResult(null)
    setTesting(false)
  }
  useEffect(() => {
    invalidate()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    channel.id,
    channel.baseUrl,
    channel.apiKey,
    channel.model,
    channel.ccUid,
    meshGen.enabled,
    meshGen.preset,
    meshGen.pollMethod,
    meshGen.submitPath,
    meshGen.pollPath,
    meshGen.taskIdField,
    meshGen.statusField,
    meshGen.resultField,
    meshGen.imageField
  ])
  const patch = (p: Partial<MeshGenProtocol>): void => {
    invalidate()
    onUpdateChannel(channel.id, { meshGen: { ...meshGen, ...p } })
  }

  const runTest = async (): Promise<void> => {
    const seq = ++reqSeqRef.current
    setTesting(true)
    setTestResult(null)
    try {
      const res = await window.designAgent.models.testImageChannel(channel, 'mesh')
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setTestResult(res)
    } catch (err) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setTestResult({
        ok: false,
        level: 'mesh',
        latencyMs: 0,
        error: err instanceof Error ? err.message : String(err)
      })
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setTesting(false)
    }
  }

  const textField = (
    label: string,
    key: keyof MeshGenProtocol,
    placeholder: string,
    warn = false
  ): React.ReactNode => (
    <label className="block">
      <span className="block text-xs text-subtle-ink mb-1">{label}</span>
      <input
        type="text"
        value={(meshGen[key] as string | undefined) ?? ''}
        onChange={(e) => patch({ [key]: e.target.value || undefined })}
        placeholder={placeholder}
        className={`w-full px-2.5 py-1.5 rounded-lg border bg-surface outline-none focus:border-brand text-sm ${
          warn ? 'border-amber-400' : 'border-line'
        }`}
      />
    </label>
  )

  return (
    <div className="rounded-xl border border-line p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(meshGen.enabled)}
            onChange={(e) => patch({ enabled: e.target.checked })}
            className="w-4 h-4 rounded accent-[#1F4E5F]"
          />
          <span className="font-medium text-secondary-ink">启用本渠道的图生 3D（网格毛坯，异步任务）</span>
        </label>
        {meshGen.enabled && (
          <button
            type="button"
            disabled={testing}
            onClick={() => void runTest()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-line-strong bg-surface hover:bg-surface-hover text-xs text-secondary-ink disabled:opacity-50 cursor-pointer"
          >
            {testing ? <LoaderCircle className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
            <span>{testing ? '测试中…' : '测试 3D 协议'}</span>
          </button>
        )}
      </div>
      <div className="text-xs text-subtle-ink">
        毛坯走「提交 → 轮询 → 取回网格文件」：取回的网格只作参考层，照它重建干净模型。
        {meta?.defaultBaseUrl
          ? ` 当前预设默认域名：${meta.defaultBaseUrl}（Base URL 留空时自动使用）。`
          : ' 当前预设未内置默认域名：请填写兼容中转 Base URL。'}
      </div>
      {testResult && (
        <div
          className={`rounded-lg px-2.5 py-1.5 text-xs border ${
            testResult.ok
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {testResult.ok
            ? `✅ ${testResult.detail ?? '图生 3D 协议测试通过'}${testResult.warning ? `（注意：${testResult.warning}）` : ''}（${testResult.latencyMs}ms）`
            : `❌ ${testResult.error ?? testResult.warning ?? '测试失败'}`}
        </div>
      )}
      {meshGen.enabled && (
        <div className="grid grid-cols-2 gap-3">
          {fallbackImageModel && (
            <div className="col-span-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
              当前未填写图生 3D 模型，留空将沿用主渠道生图模型「{fallbackImageModel}」发往 3D 端点，通常会导致接口报错，请填写具体 3D 模型名。
            </div>
          )}
          <label className="block col-span-2">
            <span className="block text-xs text-subtle-ink mb-1">
              图生 3D 厂商预设（自动适配 Tripo 上传 / Meshy / 混元 POST 轮询）
            </span>
            <select
              value={meshGen.preset ?? 'custom'}
              onChange={(e) => {
                const preset = e.target.value as MeshVendorPreset
                patch({
                  preset,
                  model: undefined,
                  submitPath: undefined,
                  pollPath: undefined,
                  taskIdField: undefined,
                  statusField: undefined,
                  resultField: undefined,
                  imageField: undefined,
                  pollMethod: undefined
                })
              }}
              className="w-full px-2.5 py-1.5 rounded-lg border border-line bg-surface outline-none focus:border-brand text-sm"
            >
              {MESH_VENDOR_PRESET_OPTIONS.map((p) => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="block text-xs text-subtle-ink mb-1">轮询方式（默认沿用预设）</span>
            <select
              value={meshGen.pollMethod ?? meta?.pollMethod ?? 'GET'}
              onChange={(e) => patch({ pollMethod: e.target.value as 'GET' | 'POST' })}
              className="w-full px-2.5 py-1.5 rounded-lg border border-line bg-surface outline-none focus:border-brand text-sm"
            >
              <option value="GET">GET</option>
              <option value="POST">POST</option>
            </select>
          </label>
          {textField(
            isPrimary ? '图生 3D 模型（主渠道请单独填写）' : '图生 3D 模型（留空用渠道模型）',
            'model',
            '如 v2.5-20250123 / meshy-5',
            Boolean(fallbackImageModel)
          )}
          {textField('原图字段名', 'imageField', meta?.imageField ?? 'image')}
          {textField('提交端点', 'submitPath', meta?.submitPath ?? '/mesh-generations')}
          {textField('轮询端点模板', 'pollPath', meta?.pollPath ?? '/mesh-generations/{taskId}')}
          {textField('任务 ID 字段路径', 'taskIdField', meta?.taskIdField ?? 'id（可写 data.id）')}
          {textField('状态字段路径', 'statusField', meta?.statusField ?? 'status')}
          {textField('结果网格 URL 字段路径', 'resultField', meta?.resultField ?? 'model_url')}
        </div>
      )}
    </div>
  )
}
