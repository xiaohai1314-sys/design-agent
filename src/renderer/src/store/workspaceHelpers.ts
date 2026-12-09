import type { PersistedTurnItem } from '@shared/ipc'
import type { TodoItem } from '@shared/protocol'
import type { ThreadSlice } from './workspaceState'
import { settleCompletedTodos } from '@shared/todoUtils'

export function emptySlice(): ThreadSlice {
  return {
    turns: [],
    running: false,
    pendingInterrupt: null,
    pendingAskUser: null,
    pendingImageEdit: null,
    pendingPerspectiveCalibration: null,
    pendingPlanReview: null,
    latestTodos: []
  }
}

export function extractLatestTodos(turns: PersistedTurnItem[]): TodoItem[] {
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i]
    if (t.role === 'assistant') {
      if (!t.todos || t.todos.length === 0) return []
      return t.status === 'completed' ? settleCompletedTodos(t.todos) : t.todos
    }
  }
  return []
}

export function extractPendingFromTurns(
  turns: PersistedTurnItem[]
): Pick<
  ThreadSlice,
  | 'pendingInterrupt'
  | 'pendingAskUser'
  | 'pendingImageEdit'
  | 'pendingPerspectiveCalibration'
  | 'pendingPlanReview'
> {
  const lastAssistant = [...turns].reverse().find((t) => t.role === 'assistant')
  if (!lastAssistant || lastAssistant.role !== 'assistant' || !lastAssistant.pendingInteraction) {
    return {
      pendingInterrupt: null,
      pendingAskUser: null,
      pendingImageEdit: null,
      pendingPerspectiveCalibration: null,
      pendingPlanReview: null
    }
  }
  const pending = lastAssistant.pendingInteraction
  if (pending.kind === 'interrupt') {
    return {
      pendingInterrupt: {
        requestId: pending.requestId,
        actions: pending.actions,
        authorization: pending.authorization,
        message: pending.message,
        delta: pending.delta
      },
      pendingAskUser: null,
      pendingImageEdit: null,
      pendingPerspectiveCalibration: null,
      pendingPlanReview: null
    }
  }
  if (pending.kind === 'ask_user') {
    return {
      pendingInterrupt: null,
      pendingAskUser: {
        requestId: pending.requestId,
        id: pending.id,
        questions: pending.questions,
        interaction: pending.interaction
      },
      pendingImageEdit: null,
      pendingPerspectiveCalibration: null,
      pendingPlanReview: null
    }
  }
  if (pending.kind === 'ask_plan_review') {
    return {
      pendingInterrupt: null,
      pendingAskUser: null,
      pendingImageEdit: null,
      pendingPerspectiveCalibration: null,
      pendingPlanReview: {
        requestId: pending.requestId,
        id: pending.id,
        hint: pending.hint,
        planPath: pending.planPath,
        prepPath: pending.prepPath
      }
    }
  }
  if (pending.kind === 'ask_perspective_calibration') {
    return {
      pendingInterrupt: null,
      pendingAskUser: null,
      pendingImageEdit: null,
      pendingPerspectiveCalibration: {
        requestId: pending.requestId,
        id: pending.id,
        hint: pending.hint,
        imagePath: pending.imagePath
      },
      pendingPlanReview: null
    }
  }
  return {
    pendingInterrupt: null,
    pendingAskUser: null,
    pendingImageEdit: {
      requestId: pending.requestId,
      id: pending.id,
      hint: pending.hint,
      imagePath: pending.imagePath
    },
    pendingPerspectiveCalibration: null,
    pendingPlanReview: null
  }
}

