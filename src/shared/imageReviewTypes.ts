/** 自动审图（review_image）的结构化结果，供前端渲染审图卡片。 */
export interface ImageReviewToolData {
  kind: 'image_review'
  imagePath: string
  referenceImagePath?: string
  /** 审查时图片的 mtime；图片被覆盖后据此判断旧审查结论已过期 */
  imageMtimeMs?: number
  reviewed: boolean
  /** null 表示未能自动审查（模型不支持看图 / 超时 / 图片过大） */
  pass: boolean | null
  score?: number
  issues: string[]
  promptFix?: string
  reason?: string
}
