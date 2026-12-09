/**
 * PPT 工作台的操作与选区协议（从 protocol.ts 拆出，守住其 800 行冻结线）。
 * 只描述「要改什么」，落盘逻辑在 main/pptPatcher.ts 与 pptMediaOps.ts。
 */

export type PptReference =
  | { kind: 'slide'; slideId: string }
  | { kind: 'element'; slideId: string; elementId: string }

export interface PptWorkbenchSelection {
  documentPath: string
  currentSlideId: string
  references: PptReference[]
  referenceLabels?: string[]
}

export type PptAlign = 'left' | 'center' | 'right' | 'justify'

export type PptOperationKind =
  | 'update_text'
  | 'update_style'
  | 'add_note'
  | 'update_geometry'
  | 'reorder'
  | 'delete_element'
  | 'delete_slide'
  | 'add_slide'
  | 'move_slide'
  | 'set_background'
  | 'insert_text'
  | 'insert_image'
  | 'replace_image'

export interface PptOperation {
  op: PptOperationKind
  slideId: string
  elementId?: string
  text?: string
  colorHex?: string
  fontSizePt?: number
  bold?: boolean
  align?: PptAlign
  fontFace?: string
  note?: string
  /** 几何：相对页面的百分比（0–100） */
  xPct?: number
  yPct?: number
  wPct?: number
  hPct?: number
  /** 层级：置顶 / 置底 */
  direction?: 'front' | 'back'
  /** 插入图片：data:image/...;base64,... */
  dataUrl?: string
  /** move_slide：目标位置（0 起，按播放顺序） */
  toIndex?: number
}
