/**
 * 本地中文语义向量模型（BGE small zh v1.5，Xenova ONNX 量化版）的共享常量。
 * 权重来源：HuggingFace Xenova/bge-small-zh-v1.5（BAAI 官方权重的标准转换，许可证 MIT）。
 * 应用不打包权重，首次使用时下载到用户数据目录，之后完全离线。
 */

export const TEXT_EMBED_MODEL_ID = 'bge-small-zh-v1.5'
export const TEXT_EMBED_DIM = 512
export const TEXT_EMBED_MODEL_FILE = 'model_quantized.onnx'
export const TEXT_EMBED_VOCAB_FILE = 'vocab.txt'

/** BGE 检索式查询建议加的前缀（v1.5 对短查询仍有效，文档侧不加） */
export const TEXT_EMBED_QUERY_PREFIX = '为这个句子生成表示以用于检索相关文章：'

export const TEXT_EMBED_DEFAULT_BASE =
  'https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/main'
export const TEXT_EMBED_HF_MIRROR_BASE =
  'https://hf-mirror.com/Xenova/bge-small-zh-v1.5/resolve/main'

export interface TextEmbedFileSpec {
  name: string
  url: string
  expectedBytes: number
  sha256: string
  required: boolean
}

export const TEXT_EMBED_MODEL_FILES: TextEmbedFileSpec[] = [
  {
    name: TEXT_EMBED_MODEL_FILE,
    url: `${TEXT_EMBED_DEFAULT_BASE}/onnx/model_quantized.onnx`,
    expectedBytes: 24_010_842,
    sha256: '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc',
    required: true
  },
  {
    name: TEXT_EMBED_VOCAB_FILE,
    url: `${TEXT_EMBED_DEFAULT_BASE}/vocab.txt`,
    expectedBytes: 109_540,
    sha256: '45bbac6b341c319adc98a532532882e91a9cefc0329aa57bac9ae761c27b291c',
    required: true
  },
  {
    name: 'config.json',
    url: `${TEXT_EMBED_DEFAULT_BASE}/config.json`,
    expectedBytes: 716,
    sha256: 'd4193ead3a810fd694fa8a31d7fc72fbaebc0668b603e398734bf2f6538ff42f',
    required: false
  },
  {
    name: 'tokenizer.json',
    url: `${TEXT_EMBED_DEFAULT_BASE}/tokenizer.json`,
    expectedBytes: 439_125,
    sha256: '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26',
    required: false
  }
]

export const TEXT_EMBED_TOTAL_BYTES = TEXT_EMBED_MODEL_FILES.reduce(
  (sum, file) => sum + file.expectedBytes,
  0
)

/** 模型目录下的关键文件路径（用正斜杠，Windows 同样可用） */
export function textEmbedModelPaths(dir: string): { model: string; vocab: string } {
  const base = dir.replace(/\\/g, '/').replace(/\/+$/, '')
  return {
    model: `${base}/${TEXT_EMBED_MODEL_FILE}`,
    vocab: `${base}/${TEXT_EMBED_VOCAB_FILE}`
  }
}

/** 把默认下载地址换成镜像；镜像地址可带或不带尾斜杠 */
export function textEmbedDownloadUrl(specUrl: string, base?: string): string {
  const target = (base?.trim() || TEXT_EMBED_DEFAULT_BASE).replace(/\/+$/, '')
  return specUrl.replace(TEXT_EMBED_DEFAULT_BASE, target)
}
