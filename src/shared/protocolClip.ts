/** 本地向量模型状态与下载进度的共享类型（由 protocol.ts 统一转出）。 */
/** 本地向量模型文件清单中的一项（状态查询用） */
export interface ClipModelFileStatus {
  name: string
  present: boolean
  sizeBytes?: number
}

/** 本地向量模型状态（设置页「本地向量模型」区块） */
export interface ClipModelStatus {
  /** missing = 关键文件不全；downloading = 正在下载；ready = 可加载 */
  state: 'missing' | 'downloading' | 'ready'
  modelDir: string
  files: ClipModelFileStatus[]
  /** 已就绪/已下载文件的总字节数 */
  sizeBytes: number
  /** state=downloading 时的进度 */
  download?: { file: string; downloadedBytes: number; totalBytes: number }
}

/** 向量模型下载进度事件（主进程 → 渲染进程） */
export interface ClipModelDownloadProgress {
  file: string
  downloadedBytes: number
  totalBytes: number
  /** 全部文件合计进度 0~1 */
  overallRatio: number
}
