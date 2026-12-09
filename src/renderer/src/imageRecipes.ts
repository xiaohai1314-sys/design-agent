/**
 * 生图配方留存（功能一）：每次生图在发起时把「最终提示词 + 模版 + 渠道/模型 +
 * 尺寸 + 参考图 + 来源」记成一条配方，交付后由 imageRecipeTracker 按任务回合里的
 * generate_image 工具数据（GenerateImageToolData）精确回填实际渠道/模型/结果图。
 * 本模块只放纯逻辑与 localStorage 存取（不存图片本体，图片仍走既有媒体文件），
 * 与画布/收藏同法：localStorage 存索引，容错解析，坏数据直接丢弃。
 */

export type ImageRecipeSource = 'composer' | 'canvas'
export type ImageRecipeStatus = 'pending' | 'success' | 'failed'

export interface ImageRecipe {
  id: string
  createdAt: number
  source: ImageRecipeSource
  /** 发起时所在的任务（回合对账按任务隔离） */
  taskId?: string
  /** 触发本配方的 user 回合 id（对账从该回合之后扫描） */
  userTurnId?: string
  /** canvas 来源的 generate 节点 id */
  nodeId?: string
  /** 发起时的提示词全文（画布为 buildGeneratePrompt 产物，含渲染参数段；对话为发送原文） */
  prompt: string
  /** 实际出图提示词（工具数据回填，智能体改写后的最终词；未回填时为空） */
  finalPrompt?: string
  templateName?: string
  /** 实际命中的渠道名 / 模型（工具数据回填） */
  channelName?: string
  model?: string
  /** 工具入参的尺寸（如 1024x1024）；本仓生图工具恒 n=1，张数固定 1 */
  size?: string
  refPaths: string[]
  status: ImageRecipeStatus
  resultPaths: string[]
}

export const IMAGE_RECIPE_STORAGE_KEY = 'design-agent:image-recipes:v1'
export const IMAGE_RECIPE_LIMIT = 200

export function newRecipeId(): string {
  return `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

export function createRecipe(
  input: Omit<ImageRecipe, 'id' | 'status' | 'resultPaths'> & { id?: string }
): ImageRecipe {
  return {
    ...input,
    id: input.id ?? newRecipeId(),
    refPaths: [...input.refPaths],
    status: 'pending',
    resultPaths: []
  }
}

/** 由尺寸串推导比例标签：1024x1024 → 1:1，1792x1024 → 16:9（约分后就近取整） */
export function sizeRatioLabel(size?: string): string {
  if (!size?.trim()) return ''
  const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(size.trim())
  if (!m) return size.trim()
  let w = Number(m[1])
  let h = Number(m[2])
  if (!w || !h) return size.trim()
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
  const g = gcd(w, h)
  w /= g
  h /= g
  // 常见近似：1792x1024 约分得 7:4，但业内标注为 16:9；两者都给时优先常见档
  if (w === 7 && h === 4) return '16:9'
  if (w === 4 && h === 7) return '9:16'
  return `${w}:${h}`
}

/** 从工具调用 args（对象或 JSON 字符串）里容错取出 size 字段 */
export function extractToolSize(args: unknown): string | undefined {
  let obj: unknown = args
  if (typeof args === 'string') {
    try {
      obj = JSON.parse(args)
    } catch {
      return undefined
    }
  }
  if (obj && typeof obj === 'object') {
    const size = (obj as { size?: unknown }).size
    if (typeof size === 'string' && size.trim()) return size.trim()
  }
  return undefined
}

// ---------- 序列化 / localStorage ----------

export function sanitizeRecipe(raw: unknown): ImageRecipe | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Partial<ImageRecipe>
  if (typeof r.id !== 'string' || !r.id) return null
  if (typeof r.prompt !== 'string' || !r.prompt) return null
  if (typeof r.createdAt !== 'number' || !Number.isFinite(r.createdAt)) return null
  const status: ImageRecipeStatus =
    r.status === 'success' || r.status === 'failed' ? r.status : 'pending'
  const strList = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && Boolean(x)) : []
  return {
    id: r.id,
    createdAt: r.createdAt,
    source: r.source === 'canvas' ? 'canvas' : 'composer',
    taskId: typeof r.taskId === 'string' ? r.taskId : undefined,
    userTurnId: typeof r.userTurnId === 'string' ? r.userTurnId : undefined,
    nodeId: typeof r.nodeId === 'string' ? r.nodeId : undefined,
    prompt: r.prompt,
    finalPrompt: typeof r.finalPrompt === 'string' ? r.finalPrompt : undefined,
    templateName: typeof r.templateName === 'string' ? r.templateName : undefined,
    channelName: typeof r.channelName === 'string' ? r.channelName : undefined,
    model: typeof r.model === 'string' ? r.model : undefined,
    size: typeof r.size === 'string' ? r.size : undefined,
    refPaths: strList(r.refPaths),
    status,
    resultPaths: strList(r.resultPaths)
  }
}

export function parseRecipes(raw: string | null | undefined): ImageRecipe[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .map(sanitizeRecipe)
      .filter((r): r is ImageRecipe => Boolean(r))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, IMAGE_RECIPE_LIMIT)
  } catch {
    return []
  }
}

export function loadRecipes(): ImageRecipe[] {
  try {
    return parseRecipes(localStorage.getItem(IMAGE_RECIPE_STORAGE_KEY))
  } catch {
    return []
  }
}

export function saveRecipes(recipes: ImageRecipe[]): void {
  try {
    const trimmed = [...recipes]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, IMAGE_RECIPE_LIMIT)
    localStorage.setItem(IMAGE_RECIPE_STORAGE_KEY, JSON.stringify(trimmed))
  } catch {
    // 忽略存储配额或隐私模式异常
  }
}

// ---------- 回合对账（完成/失败回填） ----------

/** 对账所需的最小回合结构（与 PersistedTurnItem 的子集对齐，避免运行时依赖） */
export interface RecipeTurnLike {
  id: string
  role: 'user' | 'assistant'
  text?: string
  createdAt?: number
  status?: string
  toolCalls?: Array<{ args?: unknown; toolData?: unknown }>
}

interface GenerateToolDataLike {
  kind?: string
  prompt?: string
  imagePath?: string
  /** 批量出图（batch>1）的全部成图；imagePath 恒为首张 */
  imagePaths?: string[]
  channelName?: string
  model?: string
}

/** 一次工具调用产出的全部成图路径（去重、去空）；imagePaths 缺失时回退单张 imagePath */
export function generatedImagePaths(td: GenerateToolDataLike): string[] {
  const list = td.imagePaths?.length ? td.imagePaths : td.imagePath ? [td.imagePath] : []
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of list) {
    if (!p || seen.has(p)) continue
    seen.add(p)
    out.push(p)
  }
  return out
}

function asGenerateToolData(toolData: unknown): GenerateToolDataLike | null {
  if (!toolData || typeof toolData !== 'object') return null
  const td = toolData as GenerateToolDataLike
  if (td.kind !== 'generate_image') return null
  const hasSingle = typeof td.imagePath === 'string' && Boolean(td.imagePath)
  const hasMulti = Array.isArray(td.imagePaths) && td.imagePaths.length > 0
  return hasSingle || hasMulti ? td : null
}

/**
 * 对账：把 pending 配方与所在任务的回合匹配。
 * - 从配方的 user 回合（按 id 优先、否则按文本+时间近似）之后扫描 assistant 回合，
 *   按出现顺序消费 generate_image 工具数据（imagePath 全局去重，先到先得）；
 * - 命中 → success，回填 finalPrompt / channelName / model / size / resultPaths；
 * - 未命中但其后已有 assistant 回合进入终态（completed/error/aborted）→ failed；
 * - 其余保持 pending。返回新数组（无变化时返回原引用）。
 */
export function reconcileRecipes(
  recipes: ImageRecipe[],
  turns: RecipeTurnLike[]
): ImageRecipe[] {
  const pending = recipes.filter((r) => r.status === 'pending')
  if (pending.length === 0) return recipes
  const usedPaths = new Set(
    recipes.flatMap((r) => (r.status === 'success' ? r.resultPaths : []))
  )
  const updates = new Map<string, ImageRecipe>()
  const ordered = [...pending].sort((a, b) => a.createdAt - b.createdAt)
  for (const recipe of ordered) {
    let startIdx = -1
    if (recipe.userTurnId) {
      startIdx = turns.findIndex((t) => t.id === recipe.userTurnId)
    }
    if (startIdx < 0) {
      // 文本+时间近似定位时取最接近配方创建时间的一条（多条同文历史回合不能总命中最早那条）
      startIdx = -1
      let bestDelta = Infinity
      turns.forEach((t, idx) => {
        if (
          t.role !== 'user' ||
          t.text !== recipe.prompt ||
          (typeof t.createdAt === 'number' && t.createdAt < recipe.createdAt - 5000)
        ) {
          return
        }
        const delta = Math.abs((t.createdAt ?? recipe.createdAt) - recipe.createdAt)
        if (delta < bestDelta) {
          bestDelta = delta
          startIdx = idx
        }
      })
    }
    if (startIdx < 0) continue
    let matched: { td: GenerateToolDataLike; size?: string; freshPaths: string[] } | null = null
    let sawTerminal = false
    for (let i = startIdx + 1; i < turns.length; i++) {
      const turn = turns[i]
      // 遇到下一条用户消息即止，避免把后续回合的出图或终态算到当前配方头
      if (turn.role === 'user') break
      if (turn.role !== 'assistant') continue
      // 同一回合可能先出废图、审图后再重出：取该回合最后一张成图，而不是第一张
      for (const tc of turn.toolCalls ?? []) {
        const td = asGenerateToolData(tc.toolData)
        if (!td) continue
        const fresh = generatedImagePaths(td).filter((p) => !usedPaths.has(p))
        if (fresh.length > 0) {
          matched = { td, size: extractToolSize(tc.args), freshPaths: fresh }
        }
      }
      if (turn.status === 'completed' || turn.status === 'error' || turn.status === 'aborted') {
        sawTerminal = true
        break
      }
    }
    // 必须等到回合终态（sawTerminal）才锁定 success，避免流式态抢先锁死首张废图
    if (matched && sawTerminal) {
      for (const p of matched.freshPaths) usedPaths.add(p)
      updates.set(recipe.id, {
        ...recipe,
        status: 'success',
        finalPrompt: matched.td.prompt || recipe.finalPrompt,
        channelName: matched.td.channelName || recipe.channelName,
        model: matched.td.model || recipe.model,
        size: matched.size || recipe.size,
        resultPaths: matched.freshPaths
      })
    } else if (sawTerminal) {
      updates.set(recipe.id, { ...recipe, status: 'failed' })
    }
  }
  if (updates.size === 0) return recipes
  return recipes.map((r) => updates.get(r.id) ?? r)
}

// ---------- 一键同款（回填计划） ----------

export interface RecipeReusePlan {
  /** 回填到提示词输入的文本（优先实际出图词，其次发起原文） */
  promptText: string
  /** 配方记录的参考图路径（宿主负责逐个探活，缺失的明示） */
  refPaths: string[]
  channelName?: string
  model?: string
  templateName?: string
}

export function buildReusePlan(recipe: ImageRecipe): RecipeReusePlan {
  return {
    promptText: recipe.finalPrompt?.trim() ? recipe.finalPrompt : recipe.prompt,
    refPaths: [...recipe.refPaths],
    channelName: recipe.channelName,
    model: recipe.model,
    templateName: recipe.templateName
  }
}

/** 探活后拆分参考图：仍在的自动挂上，已失效的列出来明示 */
export function splitExistingRefs(
  refPaths: string[],
  existing: ReadonlySet<string>
): { attach: string[]; missing: string[] } {
  const attach: string[] = []
  const missing: string[] = []
  for (const p of refPaths) {
    if (existing.has(p)) attach.push(p)
    else missing.push(p)
  }
  return { attach, missing }
}
