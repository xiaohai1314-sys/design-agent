import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 替换 MCP SDK：握手永远失败，避免测试真的拉起子进程
const { connectMock } = vi.hoisted(() => ({ connectMock: vi.fn(async () => {}) }))

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    async connect(): Promise<void> {
      await connectMock()
      throw new Error('握手失败')
    }
    async close(): Promise<void> {}
  }
}))

vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: class {
    pid = undefined
    async close(): Promise<void> {}
  }
}))

import {
  closeAllPooledMcpServers,
  connectMcpServers,
  getMcpQuarantineSnapshot,
  onMcpQuarantineChange,
  resetMcpQuarantine
} from '../src/runtime/tools/mcpBridge'

const spec = { name: 'ghost', label: 'Ghost', description: '测试连接器', command: 'noop', args: [] }
const approve = async (): Promise<void> => {}

const failTimes = async (name: string, times: number): Promise<void> => {
  for (let i = 0; i < times; i++) {
    const res = await connectMcpServers([{ ...spec, name }], approve)
    expect(res.failedServers).toHaveLength(1)
  }
}

describe('MCP 连接熔断', () => {
  beforeEach(() => {
    connectMock.mockClear()
  })

  afterEach(async () => {
    resetMcpQuarantine()
    await closeAllPooledMcpServers()
  })

  it('连续 3 次握手失败后熔断，熔断期内不再真正握手', async () => {
    await failTimes('ghost', 3)
    const snap = getMcpQuarantineSnapshot()
    expect(snap).toHaveLength(1)
    expect(snap[0].name).toBe('ghost')
    expect(snap[0].remainingMs).toBeGreaterThan(0)

    const fourth = await connectMcpServers([spec], approve)
    expect(fourth.failedServers).toHaveLength(1)
    expect(fourth.failedServers[0].hostState?.reason).toContain('暂停')
    // 熔断期内不再真正握手
    expect(connectMock).toHaveBeenCalledTimes(3)
  })

  it('按名解除只清目标连接器，缺省清空全部', async () => {
    const spec2 = { ...spec, name: 'ghost2' }
    // 两个连接器必须同一批传入：连接器被移出选择时，其失败计数会被清空（设计如此）
    for (let i = 0; i < 3; i++) {
      const res = await connectMcpServers([spec, spec2], approve)
      expect(res.failedServers).toHaveLength(2)
    }
    expect(getMcpQuarantineSnapshot().map((e) => e.name).sort()).toEqual(['ghost', 'ghost2'])

    resetMcpQuarantine('ghost')
    expect(getMcpQuarantineSnapshot().map((e) => e.name)).toEqual(['ghost2'])

    resetMcpQuarantine()
    expect(getMcpQuarantineSnapshot()).toHaveLength(0)
  })

  it('熔断与解除都会通知订阅方', async () => {
    const seen: string[][] = []
    const off = onMcpQuarantineChange((entries) => seen.push(entries.map((e) => e.name)))

    await failTimes('ghost', 3)
    expect(seen.at(-1)).toEqual(['ghost'])

    resetMcpQuarantine('ghost')
    expect(seen.at(-1)).toEqual([])

    off()
    resetMcpQuarantine('ghost')
    expect(seen.at(-1)).toEqual([])
  })
})
