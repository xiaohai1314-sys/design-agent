import React, { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Play } from 'lucide-react'
import type { ImageChannelTestResult, ImageGenChannel } from '@shared/protocol'
import { getVideoVendorMeta, VIDEO_VENDOR_PRESET_OPTIONS } from '@shared/videoPresets'
import type { ImageVideoProtocol, VideoVendorPreset } from '@shared/videoTypes'

/**
 * 渠道视频协议字段组（功能三）：在生图设置里给单个渠道配置异步视频任务协议。
 * 可选主流厂商预设或自定义端点与字段路径，留空自动沿用当前预设默认值。
 */
export const VideoProtocolFields: React.FC<{
  channel: ImageGenChannel
  onUpdateChannel: (id: string, patch: Partial<ImageGenChannel>) => void
  /** 是否挂载在主渠道（主渠道的 channel.model 是生图模型，留空回落容易误发） */
  isPrimary?: boolean
}> = ({ channel, onUpdateChannel, isPrimary = false }) => {
  const video: ImageVideoProtocol = channel.video ?? {}
  const meta = getVideoVendorMeta(video.preset)
  const fallbackImageModel = isPrimary && !video.model?.trim() ? channel.model.trim() : ''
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
  }, [channel.id, channel.baseUrl, channel.apiKey, channel.model, channel.ccUid, video.enabled, video.preset])
  const patch = (p: Partial<ImageVideoProtocol>): void => {
    invalidate()
    onUpdateChannel(channel.id, { video: { ...video, ...p } })
  }

  const runTest = async (): Promise<void> => {
    const seq = ++reqSeqRef.current
    setTesting(true)
    setTestResult(null)
    try {
      const res = await window.designAgent.models.testImageChannel(channel, 'video')
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setTestResult(res)
    } catch (err) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setTestResult({
        ok: false,
        level: 'video',
        latencyMs: 0,
        error: err instanceof Error ? err.message : String(err)
      })
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setTesting(false)
    }
  }

  const textField = (
    label: string,
    key: keyof ImageVideoProtocol,
    placeholder: string,
    warn = false
  ): React.ReactNode => (
    <label className="block">
      <span className="block text-xs text-subtle-ink mb-1">{label}</span>
      <input
        type="text"
        value={(video[key] as string | undefined) ?? ''}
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
            checked={Boolean(video.enabled)}
            onChange={(e) => patch({ enabled: e.target.checked })}
            className="w-4 h-4 rounded accent-[#1F4E5F]"
          />
          <span className="font-medium text-secondary-ink">启用本渠道的视频生成（异步任务）</span>
        </label>
        {video.enabled && (
          <button
            type="button"
            disabled={testing}
            onClick={() => void runTest()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-line-strong bg-surface hover:bg-surface-hover text-xs text-secondary-ink disabled:opacity-50 cursor-pointer"
          >
            {testing ? <LoaderCircle className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
            <span>{testing ? '测试中…' : '测试视频协议'}</span>
          </button>
        )}
      </div>
      <div className="text-xs text-subtle-ink">
        视频走「提交 → 轮询 → 取回文件」：留空字段沿用所选预设默认值，显式填写则覆盖。
        {meta ? ` 当前预设默认域名：${meta.defaultBaseUrl}（上方 Base URL 留空时自动使用）。` : ''}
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
            ? `✅ ${testResult.detail ?? '视频协议测试通过'}${testResult.warning ? `（注意：${testResult.warning}）` : ''}（${testResult.latencyMs}ms）`
            : `❌ ${testResult.error ?? testResult.warning ?? '测试失败'}`}
        </div>
      )}
      {video.enabled && (
        <div className="grid grid-cols-2 gap-3">
          {fallbackImageModel && (
            <div className="col-span-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
              当前未填写视频模型，留空将沿用主渠道生图模型「{fallbackImageModel}」发往视频端点，通常会导致接口报错，请填写具体视频模型名。
            </div>
          )}
          <label className="block col-span-2">
            <span className="block text-xs text-subtle-ink mb-1">
              厂商预设（自动填端点/字段/鉴权，下方显式字段优先）
            </span>
            <select
              value={video.preset ?? 'custom'}
              onChange={(e) => patch({ preset: e.target.value as VideoVendorPreset })}
              className="w-full px-2.5 py-1.5 rounded-lg border border-line bg-surface outline-none focus:border-brand text-sm"
            >
              {VIDEO_VENDOR_PRESET_OPTIONS.map((p) => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
            </select>
          </label>
          {textField(
            isPrimary ? '视频模型（主渠道请单独填写）' : '视频模型（留空用渠道模型）',
            'model',
            '如 kling-v1 / veo-3 / sora-2',
            Boolean(fallbackImageModel)
          )}
          {textField('首帧图字段名', 'firstFrameField', meta?.firstFrameField ?? 'image')}
          {textField('提交端点', 'submitPath', meta?.submitPath ?? '/videos')}
          {textField('轮询端点模板', 'pollPath', meta?.pollPath ?? '/videos/{taskId}')}
          {textField('任务 ID 字段路径', 'taskIdField', meta?.taskIdField ?? 'id（可写 data.id）')}
          {textField('状态字段路径', 'statusField', meta?.statusField ?? 'status')}
          {textField(
            '结果视频 URL 字段路径',
            'resultField',
            meta?.downloadPath
              ? `${meta.resultField}（缺失时走 ${meta.downloadPath}）`
              : meta?.resultField ?? 'video_url（可写 data.video_url）'
          )}
          {textField(
            '尾帧图字段名',
            'lastFrameField',
            meta?.lastFrameField ?? '当前预设未定义（留空不携带）'
          )}
          {textField(
            '时长字段名',
            'durationField',
            meta?.durationField ?? '如 duration / duration_seconds'
          )}
          {textField(
            '画幅比例字段名',
            'ratioField',
            meta?.ratioField ?? '如 ratio / aspect_ratio'
          )}
          {textField(
            '分辨率字段名',
            'resolutionField',
            meta?.resolutionField ?? '如 resolution / size'
          )}
          {textField(
            '随机种子字段名',
            'seedField',
            meta?.seedField ?? '当前预设未定义（留空不携带）'
          )}
          {textField(
            '运镜字段名',
            'cameraField',
            meta?.cameraField ?? '当前预设未定义（留空不携带）'
          )}
        </div>
      )}
    </div>
  )
}
