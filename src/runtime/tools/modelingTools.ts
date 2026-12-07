import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DynamicStructuredTool } from '../modelAdapter'
import { scoreStructureFiles } from '@shared/structureScore'
import { z } from 'zod'
import {
  channelDepthEnabled,
  channelMeshGenEnabled,
  normalizeImageGenConfig
} from '@shared/imageChannels'
import type {
  EstimateDepthToolData,
  GenerateMeshDraftToolData,
  ImageCompareToolData
} from '@shared/modelingTypes'
import type { ImageGenChannel, ImageGenConfig } from '@shared/protocol'
import { getMeshVendorMeta } from '@shared/modelingPresets'
import { resolveToolCallId } from './callId'
import { resolveDepthProtocol, runDepthEstimation } from './depthChannelExec'
import { mimeForExt } from './imageChannelExec'
import { imagePathWithMagicExt } from './imageMagic'
import { meshExtFromUrl, meshMagicExt, resolveMeshGenProtocol, runMeshGeneration } from './meshChannelExec'
import { composeOverlayPng, composeSideBySidePng } from './imageOverlay'
import { TOOL_NAMES } from './toolNames'
import type { ApprovalGate } from './workspaceTools'
import { resolveTarget } from './workspaceTools'

function resolveModelingLocalFile(
  rootDir: string,
  input: string,
  allowedReadPaths: string[] = []
): string {
  return resolveTarget(rootDir, input, allowedReadPaths)
}

export type ModelingToolData =
  | ImageCompareToolData
  | EstimateDepthToolData
  | GenerateMeshDraftToolData

/**
 * 建模真实度工具组：
 * - compose_image_compare（第 1 项）：验收闭环的叠图 / 并排合成，本地 PNG / JPG / JPEG 处理，
 *   无外部渠道依赖，常驻注册。
 * - estimate_depth（第 3 项）：深度估计，只走显式启用深度协议的渠道；
 *   没有任何渠道启用时不注册——反推管线据此明示跳过深度步，不假装有深度。
 * - generate_mesh_draft（第 4 项）：图生 3D 网格毛坯，只走显式启用毛坯协议
 *   的渠道；未配时不注册——毛坯功能明示不可用。毛坯只作参考层，永不交付。
 */
export function createModelingTools(params: {
  rootDir: string
  imageGenConfig?: ImageGenConfig
  signal?: AbortSignal
  requireApproval?: ApprovalGate
  /** 用户上传的附件（桌面/下载目录）只读白名单，允许作为输入图读取 */
  allowedReadPaths?: string[]
  recordToolData: (toolCallId: string, data: ModelingToolData) => void
}): DynamicStructuredTool[] {
  const compareTool = new DynamicStructuredTool({
    name: TOOL_NAMES.COMPOSE_IMAGE_COMPARE,
    description:
      '图像比对合成工具（建模验收闭环用）：把同机位渲染图与参考图合成一张比对图。mode=overlay 时两图等尺寸 50% 混合（错位会显影成重影），mode=side-by-side 时等高并排。支持 PNG / JPG / JPEG（输出 PNG，WebP 需先转换）。合成后请用读图能力查看比对图并产出结构化差异清单，不要只凭单张渲染图下验收结论。',
    schema: z.object({
      mode: z.enum(['overlay', 'side-by-side']).describe('overlay=叠图，side-by-side=并排'),
      base_image_path: z.string().min(1).describe('基准图（参考图）本机路径，PNG / JPG / JPEG'),
      top_image_path: z.string().min(1).describe('待比对图（同机位渲染图）本机路径，PNG / JPG / JPEG'),
      out_name: z.string().optional().describe('输出文件名（不含扩展名），默认 compare_<时间戳>')
    }),
    func: async ({ mode, base_image_path, top_image_path, out_name }, runManager, config) => {
      const callId = resolveToolCallId(runManager, config)
      const basePath = resolveModelingLocalFile(params.rootDir, base_image_path, params.allowedReadPaths)
      const topPath = resolveModelingLocalFile(params.rootDir, top_image_path, params.allowedReadPaths)
      for (const [label, p] of [
        ['基准图', basePath],
        ['待比对图', topPath]
      ] as const) {
        if (!existsSync(p)) throw new Error(`${label}不存在：${p}`)
        if (!/\.(png|jpe?g)$/i.test(p)) {
          throw new Error(`${label}格式不支持：${p}（仅 PNG / JPG / JPEG，WebP 请先转 PNG）`)
        }
      }
      const safeName = (out_name || `compare_${Date.now()}`).replace(/[<>:\"/\\|?*]/g, '_')
      const outPath = join(params.rootDir, 'renders', 'qa', `${safeName}.png`)
      const result =
        mode === 'overlay'
          ? composeOverlayPng({ basePath, topPath, outPath })
          : composeSideBySidePng({ leftPath: basePath, rightPath: topPath, outPath })
      // 结构分：参考图 vs 同机位渲染图的边缘 IoU / 平均边缘距离。
      // 解码失败（格式异常）不阻断叠图，只是不提供量化信号。
      let structure: ReturnType<typeof scoreStructureFiles> | null = null
      try {
        structure = scoreStructureFiles(basePath, topPath)
      } catch {
        structure = null
      }
      params.recordToolData(callId, {
        kind: 'image_compare',
        mode,
        basePath,
        topPath,
        outPath: result.outPath,
        ...(structure
          ? { edgeIoU: structure.iou, meanEdgeDistancePx: structure.meanEdgeDistancePx }
          : {})
      })
      const scoreText = structure
        ? `结构量化：edgeIoU ${structure.iou.toFixed(3)}，meanEdgeDistancePx ${structure.meanEdgeDistancePx.toFixed(1)}px${structure.ok ? '（达到阈值）' : '（未达阈值）'}。`
        : '结构量化：图片解码失败，本轮只给视觉比对。'
      return `比对图已生成：${result.outPath.replace(/\\/g, '/')}（${result.width}x${result.height}，模式 ${mode}）。${scoreText}请查看该图，按 visual-acceptance 闭环协议逐项列出差异清单（部位/类型/严重度/估计偏差），修正后同机位重渲再比对，直到收敛或满 3 轮；若连续两轮 meanEdgeDistancePx 不降反升，先检查相机焦距/机位而非盲目拉扯模型尺寸。`
    }
  })

  const tools: DynamicStructuredTool[] = [compareTool]

  const configuredChannels = params.imageGenConfig?.enabled
    ? normalizeImageGenConfig(params.imageGenConfig).channels ?? []
    : []
  const isLocalServiceUrl = (url: string): boolean => {
    try {
      const parsed = new URL(url.trim())
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
      return (
        parsed.protocol === 'http:' &&
        (host === '127.0.0.1' || host === 'localhost' || host === '::1')
      )
    } catch {
      return false
    }
  }
  const canCallChannel = (c: ImageGenChannel): boolean =>
    Boolean(c.apiKey.trim()) || c.protocol === 'controlnet' || isLocalServiceUrl(c.baseUrl)
  const hasResolvableBaseUrl = (c: ImageGenChannel, hasPresetDefaultBase = false): boolean =>
    Boolean(c.baseUrl.trim()) || hasPresetDefaultBase

  // estimate_depth：仅当至少一个渠道显式启用深度协议时注册（放行本地免 Key 服务）
  const depthChannels = configuredChannels
    .map((channel) => ({ channel, proto: resolveDepthProtocol(channel.depth, channel.model) }))
    .filter(
      (entry): entry is { channel: (typeof entry)['channel']; proto: NonNullable<(typeof entry)['proto']> } =>
        channelDepthEnabled(entry.channel) &&
        entry.proto !== null &&
        canCallChannel(entry.channel) &&
        Boolean(entry.channel.baseUrl.trim())
    )
  if (depthChannels.length > 0) {
    const depthTool = new DynamicStructuredTool({
      name: TOOL_NAMES.ESTIMATE_DEPTH,
      description:
        '深度估计工具（单图反推管线用）：把一张参考图发给已启用深度协议的渠道，取回深度图存到工作区 renders/depth/ 下，作为建模参考资产写进「反推建模依据包」。深度图只表达相对远近，不是测量数据；全部深度渠道失败时如实报错，不要拿原图灰度图冒充深度图。',
      schema: z.object({
        image_path: z.string().min(1).describe('参考图本机路径（PNG/JPG/WebP）'),
        out_name: z.string().optional().describe('输出文件名（不含扩展名），默认 <原名>_depth')
      }),
      func: async ({ image_path, out_name }, runManager, config) => {
        const callId = resolveToolCallId(runManager, config)
        const sourcePath = resolveModelingLocalFile(params.rootDir, image_path, params.allowedReadPaths)
        if (!existsSync(sourcePath)) throw new Error(`参考图不存在：${sourcePath}`)
        if (params.requireApproval) {
          await params.requireApproval(
            TOOL_NAMES.ESTIMATE_DEPTH,
            { image_path: sourcePath },
            callId
          )
        }
        const dataUrl = `data:${mimeForExt(sourcePath)};base64,${readFileSync(sourcePath).toString('base64')}`
        const baseName = (out_name || `${sourcePath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') ?? 'image'}_depth`)
          .replace(/[<>:\"/\\|?*]/g, '_')
        const errors: string[] = []
        for (const { channel, proto } of depthChannels) {
          try {
            const bytes = await runDepthEstimation({
              baseUrl: channel.baseUrl,
              apiKey: channel.apiKey,
              proto,
              imageDataUrl: dataUrl,
              signal: params.signal
            })
            const baseOutPath = join(params.rootDir, 'renders', 'depth', `${baseName}.png`)
            const outPath = imagePathWithMagicExt(baseOutPath, Buffer.from(bytes))
            mkdirSync(dirname(outPath), { recursive: true })
            writeFileSync(outPath, bytes)
            params.recordToolData(callId, {
              kind: 'estimate_depth',
              sourcePath,
              depthPath: outPath,
              channelName: channel.name,
              model: proto.model || undefined
            })
            return `深度图已生成：${outPath.replace(/\\/g, '/')}（渠道 ${channel.name}，模型 ${proto.model || '渠道默认'}）。请把它连同原图与定标结果一起写进 evidence_pack.json 依据包；深度只作相对远近参考，进深尺寸仍以定标估计 + 用户给定为准。`
          } catch (err) {
            if (params.signal?.aborted) throw err
            errors.push(`${channel.name}：${err instanceof Error ? err.message : String(err)}`)
          }
        }
        throw new Error(`全部深度渠道失败——${errors.join('；')}。请在依据包里写明深度跳过原因，不要假装有深度图。`)
      }
    })
    tools.push(depthTool)
  }

  // generate_mesh_draft：仅当至少一个渠道显式启用图生 3D 协议时注册（放行本地免 Key 与预设默认域名）
  const meshChannels = configuredChannels
    .map((channel) => ({ channel, proto: resolveMeshGenProtocol(channel.meshGen, channel.model) }))
    .filter(
      (entry): entry is { channel: (typeof entry)['channel']; proto: NonNullable<(typeof entry)['proto']> } =>
        channelMeshGenEnabled(entry.channel) &&
        entry.proto !== null &&
        (Boolean(entry.channel.apiKey.trim()) || isLocalServiceUrl(entry.channel.baseUrl)) &&
        (Boolean(entry.channel.baseUrl.trim()) ||
          Boolean(getMeshVendorMeta(entry.proto.preset)?.defaultBaseUrl))
    )
  if (meshChannels.length > 0) {
    const meshTool = new DynamicStructuredTool({
      name: TOOL_NAMES.GENERATE_MESH_DRAFT,
      description:
        '图生 3D 网格毛坯工具：通过已启用图生 3D 协议的渠道提交异步任务（提交→轮询→取回网格文件），把网格存到工作区 models/drafts/ 下。毛坯只能作参考层：导入宿主后锁定，按毛坯形体重建干净模型并跑尺寸断言验收，毛坯本身永不直接交付、不要渲染毛坯充当成果。任务耗时较长（通常数分钟）。',
      schema: z.object({
        image_path: z.string().optional().describe('可选：参考图本机路径（图生 3D）；与 prompt 至少给一个'),
        prompt: z.string().optional().describe('可选：文字描述（文生 3D，或补充参考图说明）'),
        out_name: z.string().optional().describe('输出文件名（不含扩展名），默认 mesh_<时间戳>')
      }),
      func: async ({ image_path, prompt, out_name }, runManager, config) => {
        const callId = resolveToolCallId(runManager, config)
        if (!image_path && !prompt) throw new Error('image_path 与 prompt 至少给一个')
        let sourcePath: string | undefined
        let imageDataUrl: string | undefined
        if (image_path) {
          sourcePath = resolveModelingLocalFile(params.rootDir, image_path, params.allowedReadPaths)
          if (!existsSync(sourcePath)) throw new Error(`参考图不存在：${sourcePath}`)
          imageDataUrl = `data:${mimeForExt(sourcePath)};base64,${readFileSync(sourcePath).toString('base64')}`
        }
        if (params.requireApproval) {
          await params.requireApproval(
            TOOL_NAMES.GENERATE_MESH_DRAFT,
            { image_path: sourcePath, prompt },
            callId
          )
        }
        const safeName = (out_name || `mesh_${Date.now()}`).replace(/[<>:\"/\\|?*]/g, '_')
        const errors: string[] = []
        for (const { channel, proto } of meshChannels) {
          try {
            const result = await runMeshGeneration({
              baseUrl: channel.baseUrl,
              apiKey: channel.apiKey,
              proto,
              imageDataUrl,
              prompt,
              signal: params.signal
            })
            const magicExt = meshMagicExt(result.buf)
            if (!magicExt) {
              throw new Error('下载内容不是有效的网格文件（可能是 HTML 错误页或压缩包）')
            }
            const outPath = join(
              params.rootDir,
              'models',
              'drafts',
              `${safeName}.${magicExt}`
            )
            mkdirSync(dirname(outPath), { recursive: true })
            writeFileSync(outPath, result.buf)
            params.recordToolData(callId, {
              kind: 'generate_mesh_draft',
              ...(sourcePath ? { sourcePath } : {}),
              meshPath: outPath,
              referenceOnly: true,
              channelName: channel.name,
              model: result.model || undefined
            })
            return `网格毛坯已取回：${outPath.replace(/\\/g, '/')}（渠道 ${channel.name}，模型 ${result.model || '渠道默认'}）。纪律：先跑毛坯配准脚本（register_mesh_draft.py：PCA 姿态归正 + min_z 落地 + 按 knownDimensions 锁尺度 + 可选轮廓 IoU 硬校验），再把配准后的毛坯放进锁定参考层（Blender 集合锁定 / SU 图层锁定），照毛坯重建干净模型，再走 visual-acceptance 闭环 + 尺寸断言；毛坯本身不进交付物、不出图。`
          } catch (err) {
            if (params.signal?.aborted) throw err
            errors.push(`${channel.name}：${err instanceof Error ? err.message : String(err)}`)
          }
        }
        throw new Error(`全部图生 3D 渠道失败——${errors.join('；')}。请如实告知用户毛坯不可用，改走定标/常规建模，不要拿别的东西冒充毛坯。`)
      }
    })
    tools.push(meshTool)
  }

  return tools
}
