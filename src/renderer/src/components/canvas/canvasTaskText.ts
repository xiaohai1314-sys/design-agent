import type { AgentAttachment } from '@shared/protocol'
import {
  anglePresetById,
  blendModeLabel,
  channelModeLabel,
  clampBlendOpacity,
  clampChannelStrength,
  clampStoryboardShots,
  normalizeAngles,
  normalizeBlendMode,
  normalizeChannelMode,
  normalizeGenerateMode,
  planPaletteById,
  stylePresetById
} from '@shared/imageTaskPresets'
import { composeRenderParams } from '../../renderParams'
import { PANORAMA_SEGMENT_TEXT } from '../../panorama'
import type { CanvasEdge, CanvasNode } from './canvasModel'

/**
 * 画布动作节点的运行文本（自 canvasModel.ts 外移，守住 800 行冻结线）：
 * 这些文本只描述「怎么让智能体执行」，不参与图结构计算。
 */

/**
 * generate 节点的运行文本：普通生图经画布既有 onRunAiPrompt 通道发给当前会话智能体执行；
 * 第二批生成模式（高清放大/图层分解/风格迁移/多角度/分镜拼图）给出对应说明文本，
 * 真正的执行走 direct_image 的结构化 mode 参数。
 */
export function buildGeneratePrompt(node: CanvasNode, refCount: number): string {
  const mode = normalizeGenerateMode(node.generateMode)
  const rawDesc = (node.prompt ?? '').trim()
  if (mode === 'upscale') {
    const factor = node.upscaleFactor === 4 ? 4 : 2
    return `高清放大：把连入的底图放大 ${factor}×${node.upscaleSharpen !== false ? '并做锐化增强' : ''}（本地 Lanczos 重采样，不改变画面内容）。`
  }
  if (mode === 'layerSplit') {
    return `图层分解：把连入的底图拆分为主体层与背景层${rawDesc ? `（${rawDesc}）` : ''}，便于分别局部修改。`
  }
  if (mode === 'styleTransfer') {
    const preset = stylePresetById(node.stylePreset)
    const base =
      refCount >= 2
        ? '风格复刻（第 2 张图为风格参考）'
        : preset
          ? `灯光/风格迁移：${preset.label}`
          : '灯光/风格迁移'
    return `${base}${rawDesc ? `：${rawDesc}` : ''}。保持底图视角与空间结构不变。`
  }
  if (mode === 'multiAngle') {
    const angles = normalizeAngles(node.angles)
      .map((id) => anglePresetById(id)?.label ?? id)
      .join('、')
    return `多角度一致性：基于底图生成 ${angles} 视角${rawDesc ? `（${rawDesc}）` : ''}，保持空间、材质与灯光一致。`
  }
  if (mode === 'storyboard') {
    const shots = clampStoryboardShots(node.storyboardShots)
    return `分镜拼图：生成 ${shots} 格分镜${node.storyboardCollage !== false ? '并自动拼图' : ''}${rawDesc ? `：${rawDesc}` : ''}`
  }
  if (mode === 'fusion') {
    return `多图融合：把连入的 ${Math.max(2, refCount)} 张参考图融合成一张新图${rawDesc ? `（${rawDesc}）` : ''}，保持主体结构与透视合理。`
  }
  if (mode === 'blend') {
    const label = blendModeLabel(normalizeBlendMode(node.blendMode))
    const opacity = clampBlendOpacity(node.blendOpacity)
    return `叠加混合：以第 1 张为底图，按「${label}」模式以 ${opacity}% 不透明度依次叠加其余图片（本地像素混合，不调用生图渠道）。`
  }
  if (mode === 'channelTransfer') {
    const label = channelModeLabel(normalizeChannelMode(node.channelMode))
    const strength = clampChannelStrength(node.channelStrength)
    return `通道迁移：以第 1 张为底图，把第 2 张图的${label}迁移到底图（强度 ${strength}%，本地像素处理，不调用生图渠道）。`
  }
  if (mode === 'modelPurify') {
    return `模型净化：清理底图中的标注、尺寸线、文字、水印与杂物${rawDesc ? `（${rawDesc}）` : ''}，保留模型几何造型与视角。`
  }
  if (mode === 'quickRender') {
    const preset = stylePresetById(node.stylePreset)
    return `一键渲染：把底图（白模 / 线稿 / 草图）渲染为写实效果图${preset ? `，灯光与风格：${preset.label}` : ''}${rawDesc ? `：${rawDesc}` : ''}。保持体块、视角与构图不变。`
  }
  if (mode === 'planColorize') {
    const palette = planPaletteById(node.planPalette)
    return `平面填色：保持平面图线稿、墙线与标注不变，按「${palette?.label ?? '自动配色'}」为房间、地面与家具填色${rawDesc ? `：${rawDesc}` : ''}。`
  }
  if (mode === 'furnitureThreeView') {
    const modeHint = node.threeViewConsistent !== false ? '（两步高一致：先出正视图再对齐侧/俯视）' : ''
    return `家具三视图${modeHint}：基于参考图生成正视图、侧视图、俯视图并自动拼成三视图版面${rawDesc ? `（${rawDesc}）` : ''}，保持同一家具造型、比例与材质一致。`
  }
  const segment = node.renderSelection ? composeRenderParams(node.renderSelection) : ''
  let desc = segment ? `${rawDesc}。渲染参数：${segment}` : rawDesc
  // 全景模式（功能三）：约束段独立附加，与渲染参数段共存不冲突
  if (node.panorama) desc = `${desc}。${PANORAMA_SEGMENT_TEXT}`
  // 画幅/张数：结构化参数，明确要求传进 generate_image 的工具参数而不是只当正文
  const sizeBatch: string[] = []
  if (node.imageSize) sizeBatch.push(`画幅 ${node.imageSize}`)
  if (node.imageBatch && node.imageBatch > 1) sizeBatch.push(`张数 ${node.imageBatch}`)
  if (sizeBatch.length > 0) {
    desc = `${desc}。出图参数：${sizeBatch.join('；')}（调用 generate_image 时把画幅传 size、张数传 batch）`
  }
  if (refCount > 0) {
    return `请根据我附带的 ${refCount} 张参考图生成效果图：${desc}。保持参考图的结构与视角关系，按描述调整材质、光影与氛围，生成后把成品图交付给我。`
  }
  return `请生成一张效果图：${desc}。画面完整、材质光影真实，生成后把成品图交付给我。`
}

/**
 * videoGen 节点的运行文本：明确要求走 generate_video 工具（异步视频任务），
 * 连入的第一张 image 节点作首帧；没有首帧时为文生视频。
 */
export function buildVideoTaskText(node: CanvasNode, refs: AgentAttachment[]): string {
  const desc = (node.prompt ?? '').trim()
  const imageRefs = refs.filter((r) => r.kind === 'image')
  if (node.videoBatch && imageRefs.length > 1) {
    const lines = [
      `请用视频生成工具 generate_video 为以下 ${imageRefs.length} 张分镜图逐张生成视频（每张图各调用一次 generate_video，把对应图片路径设为 first_frame_image_path，按分镜顺序生成）：${desc}`,
      `分镜首帧图已随消息附带：${imageRefs.map((r, i) => `第 ${i + 1} 格 ${r.path}`).join('；')}。`,
      '各段视频保持场景、主体与整体风格一致；视频生成耗时较长，请耐心等每次工具返回；全部完成后调用 deliver 交付视频文件。若没有渠道启用视频协议或全部失败，如实告诉我，不要用图片代替。'
    ]
    return lines.join('\n')
  }
  const firstFrame = imageRefs[0]
  const lines = [
    `请用视频生成工具 generate_video 生成一段视频：${desc}`,
    firstFrame
      ? `首帧图已随消息附带（${firstFrame.path}），调用时把 first_frame_image_path 设为该路径做图生视频。`
      : '没有首帧图，按文字描述直接文生视频。',
    '视频生成耗时较长，请耐心等工具返回；完成后调用 deliver 交付视频文件。若没有渠道启用视频协议或全部失败，如实告诉我，不要用图片代替。'
  ]
  return lines.join('\n')
}

/**
 * agent 节点的运行文本：以 modeling 口径发起一个智能体任务（走现有发送链路，不新造任务系统）。
 * 参考图经附件随消息带入，文本里给出路径清单与步数上限约束。
 */
export function buildAgentTaskText(node: CanvasNode, refs: AgentAttachment[]): string {
  const goal = (node.goal ?? '').trim()
  const steps = node.maxSteps && node.maxSteps > 0 ? node.maxSteps : 40
  const lines = [
    `请完成一个三维建模任务：${goal}`,
    refs.length > 0
      ? `参考图已随消息附带（共 ${refs.length} 张：${refs.map((r) => r.path).join('；')}），建模前先看图确认造型与尺度关系。`
      : '没有参考图，按目标描述中的尺度与造型要求建模，关键尺寸缺失时先向我确认，不要静默编造。',
    `执行约束：先确认宿主（SketchUp / Blender 等）连接与单位基准，优先走参数化预置与宿主技能管线；总工具步数控制在 ${steps} 步以内，超出先暂停汇报进度；建完做视觉验收并把模型文件与验收图交付给我。`
  ]
  return lines.join('\n')
}

export type FurnitureThreeViewRole = 'front' | 'side' | 'top' | 'sheet'

/** 识别图片节点是否属于「家具三视图」产物及其视图角色（供一键衔接 3D 家具建模排序） */
export function furnitureThreeViewRole(
  node: Pick<CanvasNode, 'path' | 'title'>
): FurnitureThreeViewRole | null {
  const name = (node.path?.split(/[\\/]/).pop() || node.title || '').trim()
  if (/^三视图_正视图_/.test(name)) return 'front'
  if (/^三视图_侧视图_/.test(name)) return 'side'
  if (/^三视图_俯视图_/.test(name)) return 'top'
  if (/^家具三视图_/.test(name)) return 'sheet'
  return null
}

/** 三视图产物文件名里的批次时间戳（同一次「家具三视图」运行的拼版与各视图共享同一 stamp） */
export function furnitureThreeViewStamp(
  node: Pick<CanvasNode, 'path' | 'title'>
): string | null {
  const name = (node.path?.split(/[\\/]/).pop() || node.title || '')
    .trim()
    .replace(/\.[^.]+$/, '')
  const m = /^(?:三视图_(?:正视图|侧视图|俯视图)_|家具三视图_)(.+)$/.exec(name)
  // 去掉同名覆盖时 saveRenderedImages 追加的 _2 / _3 去重后缀
  return m ? m[1].replace(/_\d+$/, '') : null
}

const THREE_VIEW_ORDER: Record<FurnitureThreeViewRole, number> = {
  front: 0,
  side: 1,
  top: 2,
  sheet: 3
}

/** 判断图片节点是否由「家具三视图」节点生成或命名命中三视图产物 */
export function isFurnitureThreeViewOutput(
  node: CanvasNode,
  allNodes: CanvasNode[],
  allEdges: CanvasEdge[]
): boolean {
  if (furnitureThreeViewRole(node) !== null) return true
  const parentIds = new Set(allEdges.filter((e) => e.to === node.id).map((e) => e.from))
  return allNodes.some(
    (n) =>
      parentIds.has(n.id) &&
      n.type === 'generate' &&
      normalizeGenerateMode(n.generateMode) === 'furnitureThreeView'
  )
}

/**
 * 为「生成 3D 家具模型」收集参考图节点并排序：
 * - 单选三视图产物时，自动带入同一「家具三视图」生成节点产出的全部同批视图；
 * - 多选时尊重用户多选列表；
 * - 含三视图产物时固定把「正视图」排在第 1 位（最适合图生 3D 网格毛坯输入），随后依次侧视 / 俯视 / 总览拼版。
 */
export function collectFurniture3DSources(
  target: CanvasNode,
  selectedImages: CanvasNode[],
  allNodes: CanvasNode[],
  allEdges: CanvasEdge[]
): { sources: CanvasNode[]; isThreeView: boolean } {
  const isValidImage = (n: CanvasNode): boolean =>
    n.type === 'image' && Boolean(n.path) && !n.compare
  const targetInSelection = selectedImages.some((n) => n.id === target.id)
  let raw: CanvasNode[]
  let fromThreeViewParent = false
  if (targetInSelection && selectedImages.length >= 2) {
    raw = [target, ...selectedImages.filter((n) => n.id !== target.id)]
  } else {
    const parentIds = new Set(allEdges.filter((e) => e.to === target.id).map((e) => e.from))
    const threeViewParent = allNodes.find(
      (n) =>
        parentIds.has(n.id) &&
        n.type === 'generate' &&
        normalizeGenerateMode(n.generateMode) === 'furnitureThreeView'
    )
    if (threeViewParent) {
      fromThreeViewParent = true
      const siblingIds = new Set(
        allEdges.filter((e) => e.from === threeViewParent.id).map((e) => e.to)
      )
      // 同一生成节点多次运行时只带入与右键目标同批次（同 stamp）的视图，避免混入历史批次
      const targetStamp = furnitureThreeViewStamp(target)
      const siblings = allNodes.filter(
        (n) =>
          siblingIds.has(n.id) &&
          isValidImage(n) &&
          (!targetStamp || furnitureThreeViewStamp(n) === targetStamp)
      )
      raw = siblings.length > 0 ? siblings : [target]
    } else {
      raw = [target]
    }
  }
  const deduped = raw.filter(
    (n, i) => isValidImage(n) && raw.findIndex((x) => x.id === n.id) === i
  )
  const hasThreeViewRole = deduped.some((n) => furnitureThreeViewRole(n) !== null)
  const isThreeView = fromThreeViewParent || hasThreeViewRole
  if (hasThreeViewRole) {
    const indexed = deduped.map((node, index) => ({
      node,
      index,
      rank: (() => {
        const role = furnitureThreeViewRole(node)
        return role ? THREE_VIEW_ORDER[role] : 99
      })()
    }))
    indexed.sort((a, b) => a.rank - b.rank || a.index - b.index)
    return { sources: indexed.map((item) => item.node), isThreeView }
  }
  return { sources: deduped, isThreeView }
}

/** 组装「家具 3D 建模」agent 节点的预填目标文案 */
export function buildFurniture3DGoal(params: {
  sourceCount: number
  isThreeView: boolean
}): string {
  const { sourceCount, isThreeView } = params
  if (isThreeView) {
    return (
      `基于连入的家具三视图（共 ${sourceCount} 张，第 1 张为正视图主参考）建立 3D 家具模型并导出可预览的 .glb 文件。` +
      '先对照正/侧/俯三视图核对整体宽×深×高比例、支撑腿/框架、面板厚度与材质分区；' +
      '若已启用图生 3D 渠道（generate_mesh_draft），优先用正视图生成 3D 网格毛坯并用 register_mesh_draft.py 归正落地作为参考层，再在三维宿主（Blender / SketchUp）中按三视图重建干净家具几何并导出 .glb；' +
      '若未连接宿主但配置了图生 3D 渠道，可将配准后的 .glb 毛坯交付并标注为白模毛坯参考；完成后对照三视图做多视角视觉验收并交付到画布。'
    )
  }
  return (
    `基于连入的家具参考图（共 ${sourceCount} 张）建立 3D 家具模型并导出可预览的 .glb 文件。` +
    '先核对主体结构、比例与材质分区；若已启用图生 3D 渠道（generate_mesh_draft），可先生成 3D 网格毛坯并按 register_mesh_draft.py 归正落地作为参考层，再在三维宿主（Blender / SketchUp）中重建干净家具模型并导出 .glb；' +
    '若未连接宿主但配置了图生 3D 渠道，可将配准后的 .glb 毛坯交付并标注为毛坯参考；完成后做多视角视觉验收并交付到画布。'
  )
}
