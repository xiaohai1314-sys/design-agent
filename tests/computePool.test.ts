import { describe, expect, it } from 'vitest'
import { getComputePool, WorkerUnavailableError } from '../src/main/computePool'

describe('computePool', () => {
  it('worker 拉不起来时抛 WorkerUnavailableError，调用方才能安全回退主进程', async () => {
    // 单测环境没有 out/main/computeWorker.js，走的正是「worker 不可用」这条分支
    await expect(getComputePool().parseDxf('whatever.dxf')).rejects.toBeInstanceOf(
      WorkerUnavailableError
    )
  })
})
