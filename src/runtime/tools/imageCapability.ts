import type { ModelProviderProfile } from '@shared/protocol'

/**
 * 模型能力判定（按模型名猜测）。
 * 独立成模块：生图公共函数 imageGenerateCore 与工具层 imageTools 都要用，
 * 放在 imageTools 里会让两者互相 import 形成循环依赖（ADR #13 check:deps）。
 */

const IMAGE_CAPABLE_MODEL_RE =
  /(dall-e|gpt-image|gpt-4o-image|imagen|flux|sdxl|stable-diffusion|midjourney|\bmj\b|jimeng|seedream|wanx|cogview|kolors|recraft|ideogram|nano-?banana|banana|image-preview|flash-image|pro-image|gemini-.*image|grok-2-image|doubao-seedream|hunyuan-image|qwen-image)/i

export function isImageCapableModel(modelName?: string): boolean {
  const m = (modelName || '').trim()
  if (!m) return false
  return IMAGE_CAPABLE_MODEL_RE.test(m)
}

/** 这个模型配置能不能直接出图：以用户设置为准，没设置时才按模型名猜 */
export function profileGeneratesImages(
  profile?: Pick<ModelProviderProfile, 'model' | 'supportsImageGen'> | null
): boolean {
  if (!profile) return false
  if (typeof profile.supportsImageGen === 'boolean') return profile.supportsImageGen
  return isImageCapableModel(profile.model)
}
