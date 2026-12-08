import type { PersistedTurnItem } from '@shared/ipc'
import {
  createRecipe,
  loadRecipes,
  reconcileRecipes,
  saveRecipes,
  type ImageRecipe,
  type RecipeTurnLike
} from './imageRecipes'
import { useWorkspaceStore } from './store/useWorkspaceStore'

/**
 * 配方跟踪单例：把 imageRecipes 的纯逻辑接到工作区 store 上。
 * - 对话生图：订阅 store，侦测生图模式下新出现的 user 回合（带 sceneParam 的是
 *   任务卡片发起，不在这里预登记），自动登记一条 composer 配方；
 * - 输出补登：任何模式/任务卡片只要真的出了图（generate_image toolData），就为对应
 *   user 回合补登配方，覆盖 15 个官方表单、通用模式与其它非生图模式的出图；
 * - 画布生图：由 CanvasActionNodes 在节点运行成功发起后显式 registerRecipe；
 * - 完成/失败：每次 store 变化时对 pending 配方按其任务回合跑 reconcileRecipes 对账。
 * UI 侧用 subscribeRecipes 订阅列表变化（生图历史面板）。
 */

let recipes: ImageRecipe[] = loadRecipes()
let started = false
const listeners = new Set<() => void>()
const seenUserTurnIds = new Set<string>()
/** 输出补登去重：既防同一回合反复登记，也防删除配方后被下一次 store 更新复活 */
const seenOutputTurnIds = new Set<string>()

function publishRecipes(next: ImageRecipe[]): void {
  recipes = next
  saveRecipes(recipes)
  for (const fn of listeners) fn()
}

export function getRecipes(): ImageRecipe[] {
  return recipes
}

export function subscribeRecipes(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function registerRecipe(
  input: Omit<ImageRecipe, 'id' | 'status' | 'resultPaths'> & { id?: string }
): ImageRecipe {
  const recipe = createRecipe(input)
  publishRecipes([recipe, ...recipes])
  return recipe
}

export function deleteRecipe(id: string): void {
  const target = recipes.find((r) => r.id === id)
  if (!target) return
  if (target.userTurnId) {
    seenUserTurnIds.add(target.userTurnId)
    seenOutputTurnIds.add(target.userTurnId)
  }
  publishRecipes(recipes.filter((r) => r.id !== id))
}

export function markRecipeFailed(id: string): void {
  const target = recipes.find((r) => r.id === id)
  if (!target || target.status !== 'pending') return
  publishRecipes(recipes.map((r) => (r.id === id ? { ...r, status: 'failed' as const } : r)))
}

/** 直连出图（不经回合对账）：成功后直接回填结果并标完成 */
export function markRecipeDone(
  id: string,
  patch: { resultPaths: string[]; channelName?: string; model?: string; finalPrompt?: string }
): void {
  const target = recipes.find((r) => r.id === id)
  if (!target) return
  publishRecipes(
    recipes.map((r) =>
      r.id === id ? { ...r, ...patch, resultPaths: [...patch.resultPaths], status: 'success' as const } : r
    )
  )
}

function toTurnLikes(turns: PersistedTurnItem[]): RecipeTurnLike[] {
  return turns.map((t) =>
    t.role === 'user'
      ? { id: t.id, role: 'user' as const, text: t.text, createdAt: t.createdAt }
      : {
          id: t.id,
          role: 'assistant' as const,
          status: t.status,
          toolCalls: (t.toolCalls ?? []).map((tc) => ({
            args: tc.args,
            toolData: tc.toolData
          }))
        }
  )
}

/** 对话生图侦测：生图模式 + 无 sceneParam 的新 user 回合 → 登记 composer 配方 */
function detectComposerRecipes(state: ReturnType<typeof useWorkspaceStore.getState>): void {
  const taskId = state.activeTaskId
  if (!taskId) return
  const turns = state.slices[taskId]?.turns ?? []
  for (const turn of turns) {
    if (turn.role !== 'user' || seenUserTurnIds.has(turn.id)) continue
    seenUserTurnIds.add(turn.id)
    if (state.composerMode !== 'image') continue
    if (turn.sceneParam) continue
    if (!turn.text?.trim()) continue
    if (recipes.some((r) => r.userTurnId === turn.id)) continue
    registerRecipe({
      createdAt: turn.createdAt ?? Date.now(),
      source: 'composer',
      taskId,
      userTurnId: turn.id,
      prompt: turn.text,
      refPaths: (turn.attachments ?? [])
        .filter((a) => a.kind === 'image')
        .map((a) => a.path)
    })
  }
}

/** 任何路径真的出了图（generate_image toolData）时，为对应 user 回合补登一条配方 */
function asGenerateImageData(td: unknown): boolean {
  if (!td || typeof td !== 'object') return false
  const d = td as { kind?: string; imagePath?: string }
  return d.kind === 'generate_image' && typeof d.imagePath === 'string' && Boolean(d.imagePath)
}

function markHistoricalTurnsSeen(turns: PersistedTurnItem[]): void {
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]
    if (turn.role !== 'user') continue
    const next = turns[i + 1]
    // 紧随其后仍在流式输出的新回合不标已见；其余历史回合全部跳过
    if (next && next.role === 'assistant' && next.status === 'streaming') continue
    seenUserTurnIds.add(turn.id)
    seenOutputTurnIds.add(turn.id)
  }
}

function detectOutputRecipes(state: ReturnType<typeof useWorkspaceStore.getState>): void {
  for (const [taskId, slice] of Object.entries(state.slices)) {
    if (taskId !== state.activeTaskId && !slice.running) continue
    let lastUser: Extract<PersistedTurnItem, { role: 'user' }> | null = null
    for (const turn of slice.turns) {
      if (turn.role === 'user') {
        lastUser = turn
        continue
      }
      for (const tc of turn.toolCalls ?? []) {
        if (!asGenerateImageData(tc.toolData)) continue
        const user = lastUser
        if (!user || !user.text?.trim()) continue
        if (seenOutputTurnIds.has(user.id)) continue
        seenOutputTurnIds.add(user.id)
        seenUserTurnIds.add(user.id)
        if (recipes.some((r) => r.userTurnId === user.id)) continue
        registerRecipe({
          createdAt: user.createdAt ?? Date.now(),
          source: 'composer',
          taskId,
          userTurnId: user.id,
          prompt: user.text,
          refPaths: (user.attachments ?? [])
            .filter((a) => a.kind === 'image')
            .map((a) => a.path)
        })
      }
    }
  }
}

function reconcileAll(state: ReturnType<typeof useWorkspaceStore.getState>): void {
  const pending = recipes.filter((r) => r.status === 'pending')
  if (pending.length === 0) return
  let next = recipes
  const taskIds = new Set(pending.map((r) => r.taskId).filter(Boolean) as string[])
  for (const taskId of taskIds) {
    const turns = state.slices[taskId]?.turns ?? []
    if (turns.length === 0) continue
    const scoped = next.filter((r) => r.taskId === taskId)
    const reconciled = reconcileRecipes(scoped, toTurnLikes(turns))
    if (reconciled !== scoped) {
      const byId = new Map(reconciled.map((r) => [r.id, r]))
      next = next.map((r) => byId.get(r.id) ?? r)
    }
  }
  if (next !== recipes) publishRecipes(next)
}

/** 幂等启动：订阅 store 变化做侦测 + 对账（多个宿主重复调用无副作用） */
export function ensureRecipeTracker(): void {
  if (started) return
  started = true
  // 首次启动时把既有回合与已登记配方标为已见，避免把历史对话误登记成新配方
  const state = useWorkspaceStore.getState()
  for (const slice of Object.values(state.slices)) {
    for (const turn of slice.turns) {
      if (turn.role === 'user') {
        seenUserTurnIds.add(turn.id)
        seenOutputTurnIds.add(turn.id)
      }
    }
  }
  for (const r of recipes) {
    if (r.userTurnId) {
      seenUserTurnIds.add(r.userTurnId)
      seenOutputTurnIds.add(r.userTurnId)
    }
  }
  useWorkspaceStore.subscribe((next, prev) => {
    // 切换任务载入历史记录时，把旧的非流式回合标为已见，避免批量误登历史回合
    if (next.activeTaskId && next.activeTaskId !== prev.activeTaskId) {
      const turns = next.slices[next.activeTaskId]?.turns
      if (turns) markHistoricalTurnsSeen(turns)
    }
    detectComposerRecipes(next)
    detectOutputRecipes(next)
    reconcileAll(next)
  })
}
