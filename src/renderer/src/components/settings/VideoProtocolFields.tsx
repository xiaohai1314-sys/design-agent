import React from 'react'
import type { ImageGenChannel } from '@shared/protocol'
import { getVideoVendorMeta, VIDEO_VENDOR_PRESET_OPTIONS } from '@shared/videoPresets'
import type { ImageVideoProtocol, VideoVendorPreset } from '@shared/videoTypes'

/**
 * 渠道视频协议字段组（功能三）：在生图设置里给单个渠道配置异步视频任务协议。
 * 可选主流厂商预设或自定义端点与字段路径，留空自动沿用当前预设默认值。
 */
export const VideoProtocolFields: React.FC<{
  channel: ImageGenChannel
  onUpdateChannel: (id: string, patch: Partial<ImageGenChannel>) => void
}> = ({ channel, onUpdateChannel }) => {
  const video: ImageVideoProtocol = channel.video ?? {}
  const meta = getVideoVendorMeta(video.preset)
  const patch = (p: Partial<ImageVideoProtocol>): void =>
    onUpdateChannel(channel.id, { video: { ...video, ...p } })

  const textField = (
    label: string,
    key: keyof ImageVideoProtocol,
    placeholder: string
  ): React.ReactNode => (
    <label className="block">
      <span className="block text-xs text-subtle-ink mb-1">{label}</span>
      <input
        type="text"
        value={(video[key] as string | undefined) ?? ''}
        onChange={(e) => patch({ [key]: e.target.value || undefined })}
        placeholder={placeholder}
        className="w-full px-2.5 py-1.5 rounded-lg border border-line bg-surface outline-none focus:border-brand text-sm"
      />
    </label>
  )

  return (
    <div className="rounded-xl border border-line p-3 space-y-3">
      <label className="flex items-center gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={Boolean(video.enabled)}
          onChange={(e) => patch({ enabled: e.target.checked })}
          className="w-4 h-4 rounded accent-[#1F4E5F]"
        />
        <span className="font-medium text-secondary-ink">启用本渠道的视频生成（异步任务）</span>
      </label>
      <div className="text-xs text-subtle-ink">
        视频走「提交 → 轮询 → 取回文件」：留空字段沿用所选预设默认值，显式填写则覆盖。
        {meta ? ` 当前预设默认域名：${meta.defaultBaseUrl}（上方 Base URL 留空时自动使用）。` : ''}
      </div>
      {video.enabled && (
        <div className="grid grid-cols-2 gap-3">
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
          {textField('视频模型（留空用渠道模型）', 'model', '如 kling-v1 / veo-3 / sora-2')}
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
        </div>
      )}
    </div>
  )
}
