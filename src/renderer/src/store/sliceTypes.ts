import type { WorkspaceState } from './workspaceState'

/**
 * Zustand slices 模式的 creator 签名：
 * set/get 都是完整 store 的句柄（组合层把各切片展开进同一个 create），
 * 返回值用 Pick 约束每个切片只声明自己领域的方法。
 */
export type StateSliceCreator = (
  set: (partial: Partial<WorkspaceState> | ((state: WorkspaceState) => Partial<WorkspaceState>)) => void,
  get: () => WorkspaceState
) => Partial<WorkspaceState>
