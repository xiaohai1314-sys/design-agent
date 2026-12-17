import type { WebSearchResultItem } from './protocolWebSearch'

/** 灵感/素材库的配置、索引、命中与重建结果（由 protocol.ts 统一转出）。 */
/** 灵感/素材库配置：folderPath 指向含 inspiration-index.json 的本地目录（与 RegulationConfig 同构） */
export interface InspirationConfig {
  folderPath: string
  /** 本地向量模型目录；缺失时退化为纯关键词 */
  clipModelDir?: string
  /** CLIP 模型下载镜像：huggingface / hf-mirror / custom */
  clipMirror?: 'huggingface' | 'hf-mirror' | 'custom'
  clipMirrorUrl?: string
}

/** 应用内重建灵感索引的结果（设置页「重建索引」按钮） */
export interface InspirationRebuildResult {
  ok: boolean
  folder: string
  recordCount: number
  recipeCount: number
  assetCount: number
  /** 成功算出文本/图像向量的记录数 */
  textVectorCount: number
  imageVectorCount: number
  /** 是否算了向量（模型未下载时为 false，索引仅含关键词元数据） */
  vectorsComputed: boolean
  /** 逐文件错误（已截断，完整计数见 errorCount） */
  errors: { path: string; error: string }[]
  errorCount: number
  elapsedMs: number
  error?: string
}

/** 重建索引进度事件（主进程 → 渲染进程） */
export interface InspirationRebuildProgress {
  phase: 'scan' | 'text-vectors' | 'image-vectors' | 'vectors' | 'write'
  done: number
  total: number
}

/**
 * 灵感/素材库统一索引记录（inspiration-index.json 内 records 的元素）。
 * localPath 相对索引文件所在目录，素材文件本体不搬动、只在索引里引用。
 */
export interface InspirationIndexRecord {
  id: string
  /** recipe = 建筑参考图 + 生图配方；asset = 3D 模型 / 贴图 / HDRI 素材 */
  kind: 'recipe' | 'asset'
  title: string
  tags: string[]
  /** 配方风格：photo / render 等（仅 recipe） */
  style?: string
  /** 建筑类型：villa_house / cityscape / highrise / traditional / futuristic / commercial / public / rural / other_arch（仅 recipe） */
  buildingType?: string
  /** 生图提示词原文（仅 recipe） */
  prompt?: string
  /** 相对灵感库目录的本地文件路径（参考图或素材文件，可为目录如贴图集） */
  localPath?: string
  /** 贴图通道 → 相对 localPath 的文件路径（如 { diffuse: "1K/xxx_albedo.jpg", normal: "1K/xxx_normal.jpg" }）；仅贴图类 asset */
  channels?: Record<string, string>
  /** 贴图可用分辨率（像素边长，如 [1024, 2048, 4096]）；仅贴图类 asset */
  resolutions?: number[]
  /** 远程来源页 / 原图 URL */
  sourceUrl?: string
  /** 来源说明（如素材出处、配方库名称） */
  source: string
  /** 文本向量（base64 Float32Array，512 维，Chinese-CLIP）；索引 v2 起可选，缺失时该条只走关键词打分 */
  textVector?: string
  /** 图像向量（base64 Float32Array，512 维）；配方参考图/贴图预览图才有 */
  imageVector?: string
}

export interface InspirationHit {
  id: string
  kind: 'recipe' | 'asset'
  title: string
  score: number
  style?: string
  buildingType?: string
  prompt?: string
  /** 解析后的本机绝对路径（文件不存在时不下发，改走 sourceUrl） */
  filePath?: string
  /** 贴图通道 → 绝对路径（与 filePath 同级拼出）；仅贴图类 asset */
  channels?: Record<string, string>
  /** 贴图可用分辨率（像素边长）；仅贴图类 asset */
  resolutions?: number[]
  sourceUrl?: string
  source: string
  tags: string[]
}

export interface InspirationToolData {
  kind: 'search_inspiration'
  query: string
  /** 本地命中总数（截断前） */
  total: number
  localHits: InspirationHit[]
  /** 本次是否用上了向量（语义/以图搜图）混合打分；模型未下载或索引无向量时为 false */
  vectorUsed?: boolean
  /** 用户同意后是否走了联网检索 */
  webFallbackUsed: boolean
  webProvider?: string
  webResults?: WebSearchResultItem[]
}
