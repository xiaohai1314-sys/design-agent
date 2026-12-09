import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useWorkspaceStore } from '../src/renderer/src/store/useWorkspaceStore'
import { emptySlice, extractPendingFromTurns } from '../src/renderer/src/store/workspaceHelpers'
import { TasksDomain } from '../src/main/storeTasks'
import type { PersistedTurnItem } from '../src/shared/ipc'

/**
 * 透视标定中断的两个接线点：
 * - 运行时事件到达时必须真的挂起（此前 store 刚写入就被互斥逻辑置空，弹窗永远不出现）；
 * - 重载/切任务恢复 transcript 时，ask_perspective_calibration 不能被当成 ask_image_edit。
 */

const THREAD = 'thread-calib'
const EVENT = {
  type: 'ask_perspective_calibration' as const,
  requestId: 'req-1',
  threadId: THREAD,
  id: 'call-1',
  hint: '请沿屋檐和窗台各拖一条 X 方向线',
  imagePath: 'C:/work/ref.png'
}

const ASSISTANT: PersistedTurnItem = {
  id: 'asst_1',
  role: 'assistant',
  requestId: 'req-1',
  reasoning: '',
  content: '',
  toolCalls: [],
  todos: [],
  deliverables: [],
  status: 'streaming',
  createdAt: 1
}

beforeEach(() => {
  useWorkspaceStore.setState({ slices: { [THREAD]: emptySlice() } })
})

describe('ask_perspective_calibration 运行时事件', () => {
  it('事件挂起后不被互斥逻辑清空（弹窗能打开）', () => {
    useWorkspaceStore.getState().handleRuntimeEvent(EVENT)
    expect(useWorkspaceStore.getState().slices[THREAD].pendingPerspectiveCalibration).toEqual({
      requestId: 'req-1',
      id: 'call-1',
      hint: EVENT.hint,
      imagePath: EVENT.imagePath
    })
  })

  it('与图片编辑 / 审核框互斥：新标定挂起时清掉其他全屏弹窗', () => {
    useWorkspaceStore.setState({
      slices: {
        [THREAD]: {
          ...emptySlice(),
          pendingImageEdit: { requestId: 'req-0', id: 'img-0', hint: 'h', imagePath: 'a.png' },
          pendingPlanReview: {
            requestId: 'req-0',
            id: 'plan-0',
            hint: 'h',
            planPath: 'p.json',
            prepPath: 'prep.json'
          }
        }
      }
    })
    useWorkspaceStore.getState().handleRuntimeEvent(EVENT)
    const slice = useWorkspaceStore.getState().slices[THREAD]
    expect(slice.pendingImageEdit).toBeNull()
    expect(slice.pendingPlanReview).toBeNull()
    expect(slice.pendingPerspectiveCalibration?.id).toBe('call-1')
  })
})

describe('extractPendingFromTurns 恢复挂起态', () => {
  it('ask_perspective_calibration 恢复为标定弹窗，不误判成图片编辑', () => {
    const restored = extractPendingFromTurns([
      {
        ...ASSISTANT,
        pendingInteraction: {
          kind: 'ask_perspective_calibration',
          requestId: 'req-1',
          id: 'call-1',
          hint: '沿屋檐拖线',
          imagePath: 'C:/work/ref.png'
        }
      }
    ])
    expect(restored.pendingPerspectiveCalibration).toEqual({
      requestId: 'req-1',
      id: 'call-1',
      hint: '沿屋檐拖线',
      imagePath: 'C:/work/ref.png'
    })
    expect(restored.pendingImageEdit).toBeNull()
  })

  it('ask_image_edit 仍恢复为图片编辑弹窗', () => {
    const restored = extractPendingFromTurns([
      {
        ...ASSISTANT,
        pendingInteraction: {
          kind: 'ask_image_edit',
          requestId: 'req-1',
          id: 'img-1',
          hint: '涂掉家具',
          imagePath: 'C:/work/a.png'
        }
      }
    ])
    expect(restored.pendingImageEdit).toEqual({
      requestId: 'req-1',
      id: 'img-1',
      hint: '涂掉家具',
      imagePath: 'C:/work/a.png'
    })
    expect(restored.pendingPerspectiveCalibration).toBeNull()
  })
})

describe('transcript 持久化 ask_perspective_calibration 挂起态', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  function makeDomain(): TasksDomain {
    const dir = mkdtempSync(join(tmpdir(), 'calib-transcript-'))
    dirs.push(dir)
    return new TasksDomain({
      baseDir: dir,
      workspacesDir: join(dir, 'workspaces'),
      defaultWorkspaceRoot: join(dir, 'workspace'),
      transcriptCache: new Map(),
      dirtyTranscripts: new Set(),
      transcriptFlushTimer: null,
      listProjects: () => []
    })
  }

  it('事件写入 transcript 的 pendingInteraction，重载后可恢复', () => {
    const domain = makeDomain()
    domain.saveTranscript('task1', [ASSISTANT])
    domain.applyRuntimeEventToTranscript({ ...EVENT, threadId: 'task1' })
    const items = domain.readTranscript('task1')
    expect(items[0].role).toBe('assistant')
    expect(
      items[0].role === 'assistant' ? items[0].pendingInteraction : null
    ).toEqual({
      kind: 'ask_perspective_calibration',
      requestId: 'req-1',
      id: 'call-1',
      hint: EVENT.hint,
      imagePath: EVENT.imagePath
    })
  })
})
