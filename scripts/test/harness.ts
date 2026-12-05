import { fork, type ChildProcess } from 'node:child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ModelProviderProfile } from '../../src/shared/protocol'

/**
 * verify-runtime 各场景共用的测试脚手架：
 * 临时目录、模拟模型服务、runtime 子进程。
 * 场景断言留在 verify-runtime.ts，这里只放「怎么把进程和服务搭起来」。
 */

export function sseChunk(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}\n\n`
}

/** 1x1 有效透明 PNG Base64 */
export const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

export function makeTempRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

/** 关闭测试用 HTTP 服务：先断开 keep-alive 连接，否则 close 会一直等连接释放 */
export function closeServer(server: Server): void {
  server.closeAllConnections?.()
  server.close()
}

export type MockHandler = (req: IncomingMessage, res: ServerResponse) => void

export interface MockServer {
  /** 已带 /v1 后缀，可直接作为 OpenAI 兼容 baseUrl */
  baseUrl: string
  port: number
  close: () => Promise<void>
}

export async function startMockServer(handler: MockHandler): Promise<MockServer> {
  const server: Server = createServer(handler)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as { port: number }).port
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    port,
    // 先断开 keep-alive 连接再 close，否则 close 回调会一直等连接释放、进程不退出
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections?.()
        server.close(() => r())
      })
  }
}

export interface RuntimeEnv {
  runtimeJs: string
  skillsRoot: string
  workspacesBase: string
}

export function startRuntime(env: RuntimeEnv, extraEnv?: Record<string, string>): ChildProcess {
  return fork(env.runtimeJs, [], {
    env: {
      ...process.env,
      DESIGN_AGENT_SKILLS_ROOT: env.skillsRoot,
      DESIGN_AGENT_WORKSPACES_DIR: env.workspacesBase,
      ...extraEnv
    }
  })
}

/** 各场景通用的 mock 模型档案；场景可覆盖 baseUrl / contextWindowTokens 等字段 */
export function mockProfile(
  baseUrl: string,
  overrides?: Partial<ModelProviderProfile>
): ModelProviderProfile {
  return {
    id: 'mock',
    label: 'Mock Model',
    protocol: 'openai',
    baseUrl,
    apiKey: 'sk-mock',
    model: 'mock-v2',
    supportsThinking: true,
    ...overrides
  }
}
