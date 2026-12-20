import { useEffect, useMemo } from 'react'
import { parseTaskWindowId } from '@shared/taskWindow'
import { useWorkspaceStore } from '../store/useWorkspaceStore'

/** 任务二级窗口（双屏）：解析 URL ?taskWindow=<taskId>，并在初始化后切换到对应任务 */
export function useTaskWindowId(initialized: boolean): string | null {
  const taskWindowId = useMemo(() => parseTaskWindowId(window.location.search), [])
  useEffect(() => {
    if (!initialized || !taskWindowId) return
    const state = useWorkspaceStore.getState()
    if (state.activeTaskId !== taskWindowId && state.tasks.some((t) => t.id === taskWindowId)) {
      void state.selectTask(taskWindowId)
    }
  }, [initialized, taskWindowId])
  return taskWindowId
}
