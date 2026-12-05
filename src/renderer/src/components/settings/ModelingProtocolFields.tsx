import React from 'react'
import type { DepthEstimationProtocol, MeshGenProtocol } from '@shared/modelingTypes'
import type { ImageGenChannel } from '@shared/protocol'

/**
 * 渠道深度估计协议字段组（建模真实度第 3 项）：与 VideoProtocolFields 同范式——
 * 全部显式配置（提交端点、原图字段、结果字段路径），留空用运行时默认值
 * （/depth、image、depth_image）。未启用时该渠道不进深度降级链，
 * estimate_depth 工具也不会因它而注册，反推管线据此明示跳过深度步。
 * 第 4 项的图生 3D 毛坯协议字段组（MeshGenProtocolFields）在本文件下半部分。
 */
export const DepthProtocolFields: React.FC<{
  channel: ImageGenChannel
  onUpdateChannel: (id: string, patch: Partial<ImageGenChannel>) => void
}> = ({ channel, onUpdateChannel }) => {
  const depth: DepthEstimationProtocol = channel.depth ?? {}
  const patch = (p: Partial<DepthEstimationProtocol>): void =>
    onUpdateChannel(channel.id, { depth: { ...depth, ...p } })

  const textField = (
    label: string,
    key: keyof DepthEstimationProtocol,
    placeholder: string
  ): React.ReactNode => (
    <label className="block">
      <span className="block text-xs text-subtle-ink mb-1">{label}</span>
      <input
        type="text"
        value={(depth[key] as string | undefined) ?? ''}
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
          checked={Boolean(depth.enabled)}
          onChange={(e) => patch({ enabled: e.target.checked })}
          className="w-4 h-4 rounded accent-[#1F4E5F]"
        />
        <span className="font-medium text-secondary-ink">启用本渠道的深度估计（单图反推管线）</span>
      </label>
      <div className="text-xs text-subtle-ink">
        深度是同步接口：POST {'{'} 模型, 原图字段: data URL {'}'}，按结果字段路径取深度图
        （URL 或 base64；响应本身是图片时直接用）。没有深度服务就不要开——不开时反推管线
        会在依据包里明示跳过深度步，不会假装有深度。
      </div>
      {depth.enabled && (
        <div className="grid grid-cols-2 gap-3">
          {textField('深度模型（留空用渠道模型）', 'model', '如 depth-anything / marigold')}
          {textField('提交端点', 'submitPath', '/depth')}
          {textField('原图字段名', 'imageField', 'image')}
          {textField('深度图字段路径', 'resultField', 'depth_image（可写 data.depth_image）')}
        </div>
      )}
    </div>
  )
}

/**
 * 渠道图生 3D（网格毛坯）协议字段组（建模真实度第 4 项）：与 VideoProtocolFields
 * 同范式——异步任务「提交 → 轮询 → 取回文件」，端点与字段路径全部显式配置，
 * 留空用运行时默认值（/mesh-generations、/mesh-generations/{taskId}、id、
 * status、model_url、image）。未启用时 generate_mesh_draft 工具不注册，
 * 毛坯功能明示不可用。毛坯只作参考层，永不直接交付。
 */
export const MeshGenProtocolFields: React.FC<{
  channel: ImageGenChannel
  onUpdateChannel: (id: string, patch: Partial<ImageGenChannel>) => void
}> = ({ channel, onUpdateChannel }) => {
  const meshGen: MeshGenProtocol = channel.meshGen ?? {}
  const patch = (p: Partial<MeshGenProtocol>): void =>
    onUpdateChannel(channel.id, { meshGen: { ...meshGen, ...p } })

  const textField = (
    label: string,
    key: keyof MeshGenProtocol,
    placeholder: string
  ): React.ReactNode => (
    <label className="block">
      <span className="block text-xs text-subtle-ink mb-1">{label}</span>
      <input
        type="text"
        value={(meshGen[key] as string | undefined) ?? ''}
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
          checked={Boolean(meshGen.enabled)}
          onChange={(e) => patch({ enabled: e.target.checked })}
          className="w-4 h-4 rounded accent-[#1F4E5F]"
        />
        <span className="font-medium text-secondary-ink">启用本渠道的图生 3D（网格毛坯，异步任务）</span>
      </label>
      <div className="text-xs text-subtle-ink">
        毛坯走「提交 → 轮询 → 取回网格文件」：取回的网格只作参考层，照它重建干净模型，
        毛坯本身不进交付。各家图生 3D 接口字段差异大，配错时报错会提示核对字段路径。
      </div>
      {meshGen.enabled && (
        <div className="grid grid-cols-2 gap-3">
          {textField('图生 3D 模型（留空用渠道模型）', 'model', '如 tripo-v2 / meshy-5')}
          {textField('原图字段名', 'imageField', 'image')}
          {textField('提交端点', 'submitPath', '/mesh-generations')}
          {textField('轮询端点模板', 'pollPath', '/mesh-generations/{taskId}')}
          {textField('任务 ID 字段路径', 'taskIdField', 'id（可写 data.id）')}
          {textField('状态字段路径', 'statusField', 'status')}
          {textField('结果网格 URL 字段路径', 'resultField', 'model_url（可写 data.model_url）')}
        </div>
      )}
    </div>
  )
}
