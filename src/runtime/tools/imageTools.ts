import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { DynamicStructuredTool } from '../modelAdapter'
import { z } from 'zod'
import { resolveToolCallId } from './callId'
import { resolveTarget } from './workspaceTools'
import type {
  AskImageEditToolData,
  GenerateImageToolData,
  ImageChannelRole,
  ImageEditAnswer,
  ImageGenChannel,
  ImageGenConfig,
  ModelProviderProfile,
  SceneParam,
  VisionConfig
} from '@shared/protocol'
import { capturePreEditSnapshot, recordImageLineageSnapshot } from '@shared/fileSnapshots'
import { decodeImageToGray, scoreStructure, type StructureScore } from '@shared/structureScore'
import { imagePathWithMagicExt } from './imageMagic'
import { resolveImageGenChannels, sortChannelsForRole } from '@shared/imageChannels'
import { resolveImageTaskRoute } from '../imageRouting'
import { channelHonorsMask, channelMaxRefImages, runImageOnChannel, type ImageRunRequest } from './imageChannelExec'
import type { ApprovalGate } from './workspaceTools'
import { runImageWithChannelChain, clearImageReviewSidecar } from './imageGenerateCore'
import { TOOL_NAMES } from './toolNames'
import { isImageCapableModel, profileGeneratesImages } from './imageCapability'

export { isImageCapableModel, profileGeneratesImages }

function normalizeWinPath(raw: string): string {
  const t = raw.trim()
  return /^\/[a-zA-Z]:[\\/]/.test(t) ? t.slice(1) : t
}

export function resolveLocalFile(
  rootDir: string,
  input: string,
  allowedReadPaths: string[] = [],
  readOnlyRoots: string[] = []
): string {
  return resolveTarget(rootDir, normalizeWinPath(input), allowedReadPaths, readOnlyRoots)
}

/** 能看图的模型。「能生图」和「能看图」是两件事，别用上面那个判断代替。 */
const VISION_CAPABLE_MODEL_RE =
  /(claude-|gpt-4o|gpt-4\.1|gpt-5|gpt-6|\bo3\b|\bo4\b|gemini|qwen[\w.-]*vl|glm-4(\.\d)?v|internvl|llava|pixtral|step-1v|yi-vision|doubao[\w.-]*vision|grok[\w.-]*vision|moonshot[\w.-]*vision|kimi[\w.-]*vision)/i

export function isVisionCapableModel(modelName?: string): boolean {
  const m = (modelName || '').trim()
  if (!m) return false
  return VISION_CAPABLE_MODEL_RE.test(m)
}

/** 这个模型配置能不能看图：以用户设置 / 实测结果为准，没设置时才按模型名猜 */
export function profileSeesImages(profile?: Pick<ModelProviderProfile, 'model' | 'supportsVision'> | null): boolean {
  if (!profile) return false
  if (typeof profile.supportsVision === 'boolean') return profile.supportsVision
  return isVisionCapableModel(profile.model)
}

/**
 * 子智能体实际跑的模型可能与主模型不同。supportsVision 是给主模型设的（或实测出来的），
 * 换了模型就不能沿用，交回按模型名判断。
 */
export function subagentModelProfile(profile: ModelProviderProfile): ModelProviderProfile {
  const sub = profile.subagentModel?.trim()
  if (!sub || sub === profile.model) return profile
  return { ...profile, model: sub, supportsVision: undefined, supportsImageGen: undefined }
}

/**
 * 审图该用哪个模型：配了独立视觉模型就用它；没配则只有主模型确实支持视觉时才退回主模型；
 * 两者都不满足返回 null，调用方据此不注册 review_image，避免暴露一个注定失败的工具。
 * 独立视觉模型被「测试连接」实测判定为看不了图时（supportsVision === false），不再拿它审图。
 */
export function resolveVisionProfile(params: {
  modelProfile: ModelProviderProfile
  visionConfig?: VisionConfig
}): ModelProviderProfile | null {
  const cfg = params.visionConfig
  if (cfg?.enabled && cfg.apiKey.trim() && cfg.model.trim() && cfg.supportsVision !== false) {
    return {
      id: 'vision',
      label: '视觉模型',
      protocol: cfg.protocol ?? 'openai',
      baseUrl: cfg.baseUrl.trim(),
      apiKey: cfg.apiKey,
      model: cfg.model.trim(),
      subagentModel: cfg.model.trim(),
      supportsThinking: false,
      supportsVision: true,
      maxOutputTokens: 4096
    }
  }
  return profileSeesImages(params.modelProfile) ? params.modelProfile : null
}

export function hasImageGenCapability(params: {
  modelProfile?: ModelProviderProfile
  imageGenConfig?: ImageGenConfig
}): boolean {
  if (resolveImageGenChannels(params.imageGenConfig).length > 0) {
    return true
  }
  if (params.modelProfile?.apiKey?.trim() && profileGeneratesImages(params.modelProfile)) {
    return true
  }
  return false
}

export function createImageTools(params: {
  rootDir: string
  modelProfile?: ModelProviderProfile
  imageGenConfig?: ImageGenConfig
  /** 单次生图渠道覆盖：本轮优先走该渠道（模板/一键同款），不改全局主渠道 */
  preferredImageChannelId?: string
  /** 当前轮次的任务上下文（目录 featureCode / toolTitle），用于生图渠道按任务路由 */
  sceneParam?: SceneParam
  signal: AbortSignal
  /** 本轮用户上传附件（只读白名单） */
  allowedReadPaths?: string[]
  /** 技能/预设等只读资源目录 */
  readOnlyRoots?: string[]
  requireApproval: ApprovalGate
  waitForImageEdit: (toolCallId: string, imagePath: string, hint: string) => Promise<ImageEditAnswer>
  recordToolData: (toolCallId: string, data: AskImageEditToolData | GenerateImageToolData) => void
  /** 新图写盘（含同名覆盖重出）后通知上层：用于清空该路径的旧审图裁决 */
  onImageWritten?: (path: string) => void
}): DynamicStructuredTool[] {
  const tools: DynamicStructuredTool[] = []

  // 1. ask_image_edit —— 前端局部涂抹/框选标注交互
  const askImageEditTool = new DynamicStructuredTool({
    name: TOOL_NAMES.ASK_IMAGE_EDIT,
    description:
      '图片局部标注交互：当用户希望修改某张效果图/平面图的特定局部、但文字未指明精确位置时，调用此工具弹出画笔/框选编辑器让用户在原图上圈出要修改的区域，返回标注后的图片路径。',
    schema: z.object({
      image_path: z.string().min(1).describe('待用户标注的本机底图路径（绝对路径或相对工作区路径）'),
      hint: z.string().min(1).describe('展示在编辑器顶部的简短引导提示，如“请用画笔圈出需要更换材质的沙发区域”')
    }),
    func: async ({ image_path, hint }, runManager, config) => {
      const resolved = resolveLocalFile(params.rootDir, image_path, params.allowedReadPaths, params.readOnlyRoots)
      if (!existsSync(resolved)) {
        throw new Error(`无法打开标注底图，文件不存在：${resolved}`)
      }
      const callId =
        resolveToolCallId(runManager, config)

      const answer = await params.waitForImageEdit(callId, resolved, hint)
      if (answer.action === 'cancel') {
        params.recordToolData(callId, {
          kind: 'ask_image_edit',
          hint,
          sourcePath: resolved,
          result: 'cancelled'
        })
        return '用户取消了本次图片标注操作，请询问用户是否改为文字描述或终止修改。'
      }

      params.recordToolData(callId, {
        kind: 'ask_image_edit',
        hint,
        sourcePath: resolved,
        editedPath: answer.imagePath,
        ...(answer.maskPath ? { maskPath: answer.maskPath } : {}),
        result: 'confirmed'
      })
      const maskNote = answer.maskPath
        ? `；局部 mask（透明区=待编辑区）保存在：${answer.maskPath.replace(/\\/g, '/')}`
        : ''
      return `用户已完成图片局部标注，标注预览保存在：${answer.imagePath.replace(/\\/g, '/')}（原图：${resolved.replace(/\\/g, '/')}）${maskNote}。请调用 edit_image_with_ref：reference_image_path 用原图${answer.maskPath ? '、mask_image_path 用该 mask' : ''}；可用 read_file 查看标注预览确认选区。`
    }
  })
  tools.push(askImageEditTool)

  // 2. generate_image & edit_image_with_ref：
  //    优先使用独立配置的生图渠道列表（多渠道降级链），未配渠道时才回退到主模型原生生图。
  const taskRoute = resolveImageTaskRoute({
    featureCode: params.sceneParam?.featureCode,
    toolTitle: params.sceneParam?.toolTitle
  })
  const routeTool = taskRoute?.tool

  const configuredChannels = resolveImageGenChannels(params.imageGenConfig)
  // 非主渠道要求字段完整，残缺备用渠道跳过；本地 ComfyUI（controlnet）允许空 baseUrl（默认 127.0.0.1:8188），
  // 且填了自定义 comfyWorkflow 时允许空 model
  const usableConfigured = configuredChannels.filter((c, i) => {
    if (i === 0) return true
    if (c.protocol === 'controlnet') {
      return Boolean(c.comfyWorkflow?.trim() || c.model.trim())
    }
    return Boolean(c.baseUrl.trim() && c.model.trim())
  })
  const profileChannel: ImageGenChannel | null =
    params.modelProfile?.apiKey?.trim() && profileGeneratesImages(params.modelProfile)
      ? {
          id: 'chat-profile',
          name: `主对话模型（${params.modelProfile.label || params.modelProfile.model}）`,
          enabled: true,
          baseUrl: params.modelProfile.baseUrl || '',
          apiKey: params.modelProfile.apiKey,
          model: params.modelProfile.model || '',
          protocol: 'auto'
        }
      : null
  const candidateChannels: ImageGenChannel[] =
    usableConfigured.length > 0 ? usableConfigured : profileChannel ? [profileChannel] : []

  if (candidateChannels.length > 0) {
    const saveImageBuffer = (buf: Buffer, outPath: string): number => {
      mkdirSync(dirname(outPath), { recursive: true })
      writeFileSync(outPath, buf)
      clearImageReviewSidecar(outPath)
      params.onImageWritten?.(outPath)
      return buf.byteLength
    }

    // 单渠道出图走共享执行模块（imageChannelExec），与设置页渠道连通性测试共用同一条调用路径
    const runOnChannel = (
      channel: ImageGenChannel,
      req: ImageRunRequest
    ): Promise<{ buf: Buffer; bufs: Buffer[]; model: string }> =>
      runImageOnChannel({
        channel,
        req,
        signal: params.signal,
        fallbackDefaultSize: params.imageGenConfig?.defaultSize
      })

    // 降级链走公共函数（imageGenerateCore），与画布直连出图共用；
    // 全部失败后才报错，严禁用假图/脚本渲染顶替。
    const runWithChannelChain = (
      req: ImageRunRequest,
      role?: ImageChannelRole,
      pool: ImageGenChannel[] = candidateChannels
    ): Promise<{ buf: Buffer; bufs: Buffer[]; channel: ImageGenChannel; model: string }> =>
      runImageWithChannelChain({
        channels: pool,
        req,
        signal: params.signal,
        role: role ?? (taskRoute?.preferRole === 'structure' ? 'structure' : req.kind),
        preferredChannelId: params.preferredImageChannelId,
        fallbackDefaultSize: params.imageGenConfig?.defaultSize
      })

    const generateImageTool = new DynamicStructuredTool({
      name: TOOL_NAMES.GENERATE_IMAGE,
      description:
        `${routeTool === 'generate' ? '【本任务首选工具】' : ''}文生图工具：直接通过生图渠道（多渠道自动降级）生成空间效果图、概念意向图或彩平图并保存到工作区。生成前请先阅读 image-prompt-rewrite 技能优化提示词。若返回全部渠道不支持生图，请直接如实告知用户检查或切换生图渠道，严禁改用 Python 编写三维模型或渲染脚本代替。`,
      schema: z.object({
        prompt: z.string().min(1).describe('精细完整的图像生成提示词（详细描述空间尺度、材质、光影、视角与风格）'),
        image_name: z.string().optional().describe('输出图片文件名（不含扩展名，如“茶室概念意向图_01”）'),
        size: z.string().optional().describe('图片尺寸，如 1024x1024、1536x1024 或 1024x768'),
        batch: z
          .number()
          .int()
          .min(1)
          .max(4)
          .optional()
          .describe('出图张数（1-4，缺省 1）；仅 /images 类渠道生效，对话式出图渠道只返回 1 张'),
        seed: z
          .number()
          .int()
          .optional()
          .describe('随机种子（支持 seed 的渠道生效，如方舟 / DashScope；不支持的渠道自动忽略）'),
        negative_prompt: z
          .string()
          .optional()
          .describe('负向提示词（支持 negative_prompt 的渠道生效；不支持的渠道自动忽略）')
      }),
      func: async ({ prompt, image_name, size, batch, seed, negative_prompt }, runManager, config) => {
        const callId =
          resolveToolCallId(runManager, config)

        const safeName = (image_name || `render_${Date.now()}`)
          .replace(/[<>:"/\\|?*]/g, '_')
          .replace(/\.png$/i, '')
        const outPath = join(params.rootDir, 'renders', `${safeName}.png`)

        await params.requireApproval(TOOL_NAMES.GENERATE_IMAGE, { image_name: `${safeName}.png`, prompt }, callId)

        const { bufs: imgBufs, channel, model } = await runWithChannelChain({
          kind: 'generate',
          prompt,
          size,
          count: batch,
          seed,
          negativePrompt: negative_prompt
        })

        const finalPaths: string[] = []
        imgBufs.forEach((buf, index) => {
          const target =
            index === 0
              ? outPath
              : join(params.rootDir, 'renders', `${safeName}_${index + 1}.png`)
          const finalPath = imagePathWithMagicExt(target, buf)
          if (existsSync(finalPath)) {
            capturePreEditSnapshot({
              targetPath: finalPath,
              rootDir: params.rootDir,
              sourceTool: 'generate_image',
              summary: prompt.slice(0, 80)
            })
          }
          saveImageBuffer(buf, finalPath)
          finalPaths.push(finalPath)
        })
        params.recordToolData(callId, {
          kind: 'generate_image',
          prompt,
          imagePath: finalPaths[0],
          imagePaths: finalPaths,
          channelName: channel.name,
          channelId: channel.id,
          model,
          ...(size ? { size } : {}),
          ...(seed !== undefined ? { seed } : {}),
          ...(negative_prompt ? { negativePrompt: negative_prompt } : {})
        })

        const pathText = finalPaths.map((p) => p.replace(/\\/g, '/')).join('、')
        return `图片已生成并保存至：${pathText}（共 ${finalPaths.length} 张，出图渠道：${channel.name} / ${model}）。如需作为最终成果展示给用户，请调用 deliver 工具交付这些路径。`
      }
    })
    // 路由明确要求以底图出图的任务只挂图生图工具，避免模型误选文生图丢掉底图机位与结构
    if (routeTool !== 'edit') tools.push(generateImageTool)

    const editImageWithRefTool = new DynamicStructuredTool({
      name: TOOL_NAMES.EDIT_IMAGE_WITH_REF,
      description:
        `${routeTool === 'edit' ? '【本任务指定工具：必须把用户上传的底图作为 reference_image_path 传入】' : ''}图生图 / 垫图出效果图工具：以本地参考底图（如 CAD 导出 PNG、白模截图、现场照或局部标注图）为基础，按提示词直接生成效果图。若全部生图渠道报错，请直接如实告知用户检查或切换生图渠道，严禁私自编写 Python 三维建模或渲染脚本代替。`,
      schema: z.object({
        reference_image_path: z.string().min(1).describe('参考底图/标注图的本机路径'),
        prompt: z.string().min(1).describe('改图或效果图渲染提示词（说明保留结构与材质/光影/环境/视角细节）'),
        image_name: z.string().optional().describe('输出文件名（不含扩展名）'),
        size: z.string().optional().describe('输出尺寸，如 1024x1024'),
        mask_image_path: z
          .string()
          .optional()
          .describe(
            '可选：局部重绘的选区 mask 图路径（与底图同尺寸的 PNG，透明区=待编辑区）。仅 /images/edits 路径会把它作为 mask 参数提交；chat 出图与 Ark/Comfy 渠道会忽略 mask。'
          ),
        strength: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe(
            '可选：重绘强度 0–1（越小越贴近原图、越大改动越多）。仅 /images/edits 路径会透传，chat/Ark/Comfy 渠道忽略；不支持的渠道报未知参数时会自动去掉重试。'
          )
      }),
      func: async (
        { reference_image_path, prompt, image_name, size, mask_image_path, strength },
        runManager,
        config
      ) => {
        const refPath = resolveLocalFile(params.rootDir, reference_image_path, params.allowedReadPaths, params.readOnlyRoots)
        if (!existsSync(refPath)) {
          throw new Error(`参考底图不存在：${refPath}`)
        }
        let maskBuf: Buffer | undefined
        if (mask_image_path) {
          const maskPath = resolveLocalFile(params.rootDir, mask_image_path, params.allowedReadPaths, params.readOnlyRoots)
          if (!existsSync(maskPath)) {
            throw new Error(`mask 图不存在：${maskPath}`)
          }
          maskBuf = readFileSync(maskPath)
        }
        const callId =
          resolveToolCallId(runManager, config)

        const safeName = (image_name || `edit_${Date.now()}`)
          .replace(/[<>:"/\\|?*]/g, '_')
          .replace(/\.png$/i, '')
        const outPath = join(params.rootDir, 'renders', `${safeName}.png`)

        await params.requireApproval(
          TOOL_NAMES.EDIT_IMAGE_WITH_REF,
          { image_name: `${safeName}.png`, reference: basename(refPath), prompt },
          callId
        )

        const fileBuf = readFileSync(refPath)
        const { buf: imgBuf, channel, model } = await runWithChannelChain({
          kind: 'edit',
          prompt,
          refPath,
          fileBuf,
          maskBuf,
          size,
          strength
        })

        const finalPath = imagePathWithMagicExt(outPath, imgBuf)
        if (existsSync(finalPath)) {
          capturePreEditSnapshot({
            targetPath: finalPath,
            rootDir: params.rootDir,
            sourceTool: 'edit_image_with_ref',
            summary: `重绘前版本：${prompt.slice(0, 60)}`
          })
        }
        const bytesLen = saveImageBuffer(imgBuf, finalPath)
        recordImageLineageSnapshot({
          afterPath: finalPath,
          beforeRefPath: refPath,
          rootDir: params.rootDir,
          sourceTool: 'edit_image_with_ref',
          summary: `${prompt.slice(0, 80)}（出图渠道：${channel.name} / ${model}）`
        })
        params.recordToolData(callId, {
          kind: 'generate_image',
          prompt,
          imagePath: finalPath,
          referenceImagePath: refPath,
          channelName: channel.name,
          channelId: channel.id,
          model,
          ...(size ? { size } : {}),
          ...(strength !== undefined ? { strength } : {})
        })

        const maskNote = maskBuf
          ? channelHonorsMask(channel)
            ? '（本次调用附带了局部重绘 mask，命中渠道走 /images/edits，mask 已生效）'
            : '（本次调用附带了局部重绘 mask，但命中渠道会忽略 mask、按整图重绘处理；如需严格局部修改请改用支持 /images/edits 的渠道）'
          : ''
        return `图生图完成，结果已保存至：${finalPath.replace(/\\/g, '/')}（${bytesLen} bytes，出图渠道：${channel.name} / ${model}）${maskNote}。若作为最终成品交付给用户，请调用 deliver 工具。`
      }
    })
    tools.push(editImageWithRefTool)

    // 结构锁定出图：白模线稿 + 深度图 + 材质参考一起送入支持多图的渠道
    const structureChannels = candidateChannels.filter((c) => channelMaxRefImages(c) >= 2)
    if (structureChannels.length > 0) {
      const renderWithStructureTool = new DynamicStructuredTool({
        name: TOOL_NAMES.RENDER_WITH_STRUCTURE,
        description:
          '结构锁定出图：把白模线稿、深度图和材质参考作为多张参考图一起送入生图渠道，按第一张图的空间结构出效果图。用于「白模 → 效果图」「CAD 线稿 → 效果图」，比单张垫图更能保持墙体、门窗与透视关系。出图后自动比对边缘计算 IoU，低于阈值会在提示词末尾追加结构约束重试一次（最多一次）。出图前请先阅读 image-prompt-rewrite/structure_lock_render.md（参考图顺序与提示词写法）和 image-prompt-rewrite/SKILL.md（通用改写规则）。',
        schema: z.object({
          reference_images: z
            .array(z.string())
            .min(2)
            .max(4)
            .describe(
              '参考图路径，按顺序：第 1 张为结构基准（白模线稿或视口截图），第 2 张为深度图，其后为材质/风格参考'
            ),
          prompt: z
            .string()
            .min(1)
            .describe('效果图提示词：说明材质、光影、时间与氛围；不要描述结构，结构由参考图锁定'),
          image_name: z.string().optional().describe('输出文件名（不含扩展名）'),
          size: z.string().optional().describe('输出尺寸，如 2K 或 1024x1024'),
          iou_threshold: z
            .number()
            .min(0.3)
            .max(0.9)
            .optional()
            .describe(
              '结构贴合合格线 IoU（默认 0.6）。写实材质/高频边缘多（木纹、布艺、植物）时可调低到 0.5，避免误判为结构漂移而白跑一次重试'
            )
        }),
        func: async ({ reference_images, prompt, image_name, size, iou_threshold }, runManager, config) => {
          const refPaths = reference_images.map((p) => resolveLocalFile(params.rootDir, p, params.allowedReadPaths, params.readOnlyRoots))
          const missing = refPaths.filter((p) => !existsSync(p))
          if (missing.length > 0) {
            throw new Error(`参考图不存在：${missing.join('、')}`)
          }
          const callId = resolveToolCallId(runManager, config)

          const safeName = (image_name || `structure_${Date.now()}`)
            .replace(/[<>:"/\\|?*]/g, '_')
            .replace(/\.png$/i, '')
          const outPath = join(params.rootDir, 'renders', `${safeName}.png`)

          await params.requireApproval(
            TOOL_NAMES.RENDER_WITH_STRUCTURE,
            {
              image_name: `${safeName}.png`,
              references: refPaths.map((p) => basename(p)),
              prompt
            },
            callId
          )

          const refGray = (() => {
            try {
              return decodeImageToGray(readFileSync(refPaths[0]))
            } catch {
              return null
            }
          })()
          const scoreOf = (buf: Buffer): StructureScore | null => {
            if (!refGray) return null
            try {
              return scoreStructure(
                refGray,
                decodeImageToGray(buf),
                iou_threshold !== undefined ? { iouThreshold: iou_threshold } : undefined
              )
            } catch {
              return null
            }
          }

          let result = await runWithChannelChain(
            { kind: 'edit', prompt, refPaths, size },
            'structure',
            structureChannels
          )
          let score = scoreOf(result.buf)
          let retried = false

          // IoU 不达标时自动重试一次，提示词末尾追加更强的结构约束
          if (score && !score.ok) {
            retried = true
            const retryPrompt = `${prompt}\n\n严格保持第一张参考图的空间结构、墙体位置、门窗洞口与透视关系，不新增或删减建筑构件。`
            const second = await runWithChannelChain(
              { kind: 'edit', prompt: retryPrompt, refPaths, size },
              'structure',
              structureChannels
            )
            const secondScore = scoreOf(second.buf)
            // 只有重试结果算出了分数且更高才替换；算不出分数时保留已知分数的那次
            if (secondScore && secondScore.iou > score.iou) {
              result = second
              score = secondScore
            }
          }

          const { buf: imgBuf, channel, model } = result
          const finalPath = imagePathWithMagicExt(outPath, imgBuf)

          if (existsSync(finalPath)) {
            capturePreEditSnapshot({
              targetPath: finalPath,
              rootDir: params.rootDir,
              sourceTool: 'render_with_structure',
              summary: `重绘前版本：${prompt.slice(0, 60)}`
            })
          }
          const bytesLen = saveImageBuffer(imgBuf, finalPath)

          let scoreNote = ''
          if (!score) {
            scoreNote = '；结构贴合度未能计算（参考图或产物不是可解析的图片）'
          } else if (score.ok) {
            scoreNote = `；结构贴合度 IoU ${score.iou}（平均边缘偏差 ${score.meanEdgeDistancePx}px${retried ? '，自动重试后达标' : ''}）`
          } else {
            scoreNote = `；⚠️ 结构漂移：IoU ${score.iou}（平均边缘偏差 ${score.meanEdgeDistancePx}px）${retried ? '，自动重试一次仍未达标，建议换更清晰的结构参考图或调整提示词' : '低于阈值'}`
          }

          recordImageLineageSnapshot({
            afterPath: finalPath,
            beforeRefPath: refPaths[0],
            rootDir: params.rootDir,
            sourceTool: 'render_with_structure',
            summary: `${prompt.slice(0, 80)}（出图渠道：${channel.name} / ${model}${retried ? '，结构不达标已自动重试' : ''}）`
          })
          params.recordToolData(callId, {
            kind: 'generate_image',
            prompt,
            imagePath: finalPath,
            referenceImagePath: refPaths[0],
            channelName: channel.name,
            channelId: channel.id,
            model,
            ...(size ? { size } : {})
          })

          return `结构锁定出图完成，结果已保存至：${finalPath.replace(/\\/g, '/')}（${bytesLen} bytes，出图渠道：${channel.name} / ${model}）${scoreNote}。若作为最终成品交付给用户，请调用 deliver 工具。`
        }
      })
      tools.push(renderWithStructureTool)
    }
  }

  return tools
}
