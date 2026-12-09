import { existsSync, statSync } from 'node:fs'
import * as ort from 'onnxruntime-node'
import { BertTokenizer } from './clipEngine'
import {
  TEXT_EMBED_DIM,
  TEXT_EMBED_MODEL_FILE,
  TEXT_EMBED_VOCAB_FILE,
  textEmbedModelPaths
} from '@shared/textEmbedModel'

const MAX_TOKENS = 512
const IDLE_RELEASE_MS = 120_000

export function isTextEmbedModelReady(dir: string | undefined): boolean {
  if (!dir) return false
  const { model, vocab } = textEmbedModelPaths(dir)
  try {
    return (
      existsSync(model) &&
      statSync(model).size > 1_000_000 &&
      existsSync(vocab) &&
      statSync(vocab).size > 1000
    )
  } catch {
    return false
  }
}

/**
 * BGE small zh v1.5 文本嵌入：BERT WordPiece 分词 → [CLS] 池化 → L2 归一化。
 * 分词器复用 CLIP 的 BertTokenizer（同为中文 BERT vocab，含 CJK 逐字切分）。
 */
export class TextEmbedEngine {
  private session: ort.InferenceSession | null = null
  private tokenizer: BertTokenizer | null = null
  private initPromise: Promise<void> | null = null

  constructor(private readonly modelDir: string) {}

  private async init(): Promise<void> {
    if (this.session && this.tokenizer) return
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const { model, vocab } = textEmbedModelPaths(this.modelDir)
        this.tokenizer = new BertTokenizer(vocab)
        this.session = await ort.InferenceSession.create(model)
      })().finally(() => {
        this.initPromise = null
      })
    }
    await this.initPromise
  }

  async embed(text: string): Promise<Float32Array> {
    const [vec] = await this.embedBatch([text])
    return vec
  }

  /** 批量推理：按批内最长序列补齐，attention_mask 屏蔽填充位 */
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return []
    await this.init()
    const tokenizer = this.tokenizer!
    const session = this.session!
    const encoded = texts.map((text) => tokenizer.encode(text, MAX_TOKENS))
    const maxLen = Math.max(...encoded.map((ids) => ids.length))
    const batch = encoded.length
    const size = batch * maxLen
    const inputIds = new BigInt64Array(size)
    const attentionMask = new BigInt64Array(size)
    const tokenTypeIds = new BigInt64Array(size)
    encoded.forEach((ids, row) => {
      for (let col = 0; col < ids.length; col++) {
        inputIds[row * maxLen + col] = BigInt(ids[col])
        attentionMask[row * maxLen + col] = 1n
      }
    })
    const out = await session.run({
      input_ids: new ort.Tensor('int64', inputIds, [batch, maxLen]),
      attention_mask: new ort.Tensor('int64', attentionMask, [batch, maxLen]),
      token_type_ids: new ort.Tensor('int64', tokenTypeIds, [batch, maxLen])
    })
    const data = out.last_hidden_state.data as Float32Array
    const result: Float32Array[] = []
    for (let row = 0; row < batch; row++) {
      const start = row * maxLen * TEXT_EMBED_DIM
      const vec = data.subarray(start, start + TEXT_EMBED_DIM)
      let norm = 0
      for (let i = 0; i < vec.length; i++) norm += vec[i] * vec[i]
      norm = Math.sqrt(norm) || 1
      const normalized = new Float32Array(TEXT_EMBED_DIM)
      for (let i = 0; i < vec.length; i++) normalized[i] = vec[i] / norm
      result.push(normalized)
    }
    return result
  }

  async dispose(): Promise<void> {
    try {
      await this.session?.release()
    } catch {
      // 释放失败不影响下次重建
    }
    this.session = null
    this.tokenizer = null
  }
}

interface EngineSlot {
  engine: TextEmbedEngine
  timer: NodeJS.Timeout | null
}

const engines = new Map<string, EngineSlot>()

function armIdleRelease(dir: string, slot: EngineSlot): void {
  if (slot.timer) clearTimeout(slot.timer)
  slot.timer = setTimeout(() => {
    if (engines.get(dir) !== slot) return
    engines.delete(dir)
    void slot.engine.dispose()
  }, IDLE_RELEASE_MS)
  slot.timer.unref?.()
}

/** 取（或新建）文本嵌入引擎；模型未就绪返回 null，调用方退回纯 BM25 */
export async function getTextEmbedEngine(modelDir: string): Promise<TextEmbedEngine | null> {
  if (!isTextEmbedModelReady(modelDir)) return null
  const key = modelDir.replace(/\\/g, '/').toLowerCase()
  let slot = engines.get(key)
  if (!slot) {
    slot = { engine: new TextEmbedEngine(modelDir), timer: null }
    engines.set(key, slot)
  }
  armIdleRelease(key, slot)
  return slot.engine
}

/** 测试/退出时释放全部会话 */
export async function disposeTextEmbedEngines(): Promise<void> {
  const slots = [...engines.values()]
  engines.clear()
  await Promise.all(slots.map((slot) => slot.engine.dispose()))
}

export { TEXT_EMBED_MODEL_FILE, TEXT_EMBED_VOCAB_FILE }
