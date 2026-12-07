import React from 'react'
import type { ImageGenChannel } from '@shared/protocol'
import type { ImageVideoProtocol, VideoVendorPreset } from '@shared/videoTypes'

const PRESETS: Array<{ value: VideoVendorPreset; label: string }> = [
  { value: 'custom', label: '自定义（按下方字段配置）' },
  { value: 'kling', label: '可灵 Kling（image2video）' },
  { value: 'seedance', label: '即梦 / Seedance（方舟）' },
  { value: 'runway', label: 'Runway（image_to_video）' },
  { value: 'veo', label: 'Google Veo（predictLongRunning）' },
  { value: 'sora', label: 'OpenAI Sora' },
  { value: 'wan', label: '通义万相 Wan（异步）' },
  { value: 'vidu', label: 'Vidu（Token 鉴权）' }
]

/**
 * 渠道视频协议字段组（功能三）：在生图设置里给单个渠道配置异步视频任务协议。
 * 全部显式配置（提交/轮询端点、任务 id/状态/结果字段路径），留空用运行时默认值
 * （/videos、/videos/{taskId}、id、status、video_url、image）。未启用时该渠道
 * 不进视频降级链，generate_video 工具也不会因它而注册。
 */
export const VideoProtocolFields: React.FC<{
  channel: ImageGenChannel
  onUpdateChannel: (id: string, patch: Partial<ImageGenChannel>) => void
}> = ({ channel, onUpdateChannel }) => {
  const video: ImageVideoProtocol = channel.video ?? {}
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
        视频走「提交 → 轮询 → 取回文件」：按下面配置的端点与字段路径执行；各家视频接口
        字段差异大，配错时报错会提示核对字段路径。未实测前请先用小任务验证。
      </div>
      {video.enabled && (
        <div className="grid grid-cols-2 gap-3">
          <label className="block col-span-2">
            <span className="block text-xs text-subtle-ink mb-1">厂商预设（自动填端点/字段/鉴权，下面显式字段优先）</span>
            <select
              value={video.preset ?? 'custom'}
              onChange={(e) => patch({ preset: e.target.value as VideoVendorPreset })}
              className="w-full px-2.5 py-1.5 rounded-lg border border-line bg-surface outline-none focus:border-brand text-sm"
            >
              {PRESETS.map((p) => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
            </select>
          </label>
          {textField('视频模型（留空用渠道模型）', 'model', '如 kling-v1 / veo-3 / sora-2')}
          {textField('首帧图字段名', 'firstFrameField', 'image')}
          {textField('提交端点', 'submitPath', '/videos')}
          {textField('轮询端点模板', 'pollPath', '/videos/{taskId}')}
          {textField('任务 ID 字段路径', 'taskIdField', 'id（可写 data.id）')}
          {textField('状态字段路径', 'statusField', 'status')}
          {textField('结果视频 URL 字段路径', 'resultField', 'video_url（可写 data.video_url）')}
          {textField('尾帧图字段名', 'lastFrameField', '留空则请求体不携带')}
          {textField('时长字段名', 'durationField', '如 duration / duration_seconds')}
          {textField('画幅比例字段名', 'ratioField', '如 ratio / aspect_ratio')}
          {textField('分辨率字段名', 'resolutionField', '如 resolution / size')}
        </div>
      )}
    </div>
  )
}
