import { copyFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, statSync, unlinkSync, WriteStream, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { redactData, redactSecrets } from '@shared/childEnv'

/**
 * A+ 可观测性：主进程结构化日志（JSONL）+ 环形内存缓冲 + 日志包导出。
 *
 * 设计要点：
 * - 单文件按天滚动（logs/app-YYYYMMDD.jsonl），保留最近 7 天
 * - 每条日志 JSONL：{ t, level, scope, msg, data? }，t 为 ISO 时间
 * - 内存环形缓冲（最近 500 条）：进程刚崩、磁盘写入失败时，导出包里仍能拿到最后现场
 * - runtime worker 的 stdout/stderr 由 runtimeHost 接进来，统一落在同一时间线
 * - 绝不抛错：日志器自身故障静默（console.error 兜底），不能反过来拖垮业务
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface AppLogEntry {
  t: string
  level: LogLevel
  scope: string
  msg: string
  data?: unknown
}

const MAX_BUFFER = 500
const RETENTION_DAYS = 7

let logDir: string | null = null
let stream: WriteStream | null = null
let streamDate = ''
const buffer: AppLogEntry[] = []

export function initAppLogger(userDataDir: string): void {
  try {
    logDir = join(userDataDir, 'logs')
    if (!existsSync(logDir)) mkdirSync(logDir, { recursive: true })
    pruneOldLogs()
  } catch (err) {
    console.error('[appLogger] init failed', err)
  }
}

export function getLogsDir(): string | null {
  return logDir
}

function pruneOldLogs(): void {
  if (!logDir) return
  const cutoff = Date.now() - RETENTION_DAYS * 24 * 3600 * 1000
  try {
    for (const name of readdirSync(logDir)) {
      const full = join(logDir, name)
      if (!/^app-\d{8}\.jsonl$/.test(name)) continue
      if (statSync(full).mtimeMs < cutoff) {
        try {
          unlinkSync(full)
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
}

function ensureStream(): void {
  if (!logDir) return
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '')
  if (stream && streamDate === today) return
  try {
    stream?.end()
    stream = createWriteStream(join(logDir, `app-${today}.jsonl`), { flags: 'a' })
    streamDate = today
  } catch (err) {
    console.error('[appLogger] open stream failed', err)
    stream = null
  }
}

export function logApp(level: LogLevel, scope: string, msg: string, data?: unknown): void {
  const safeMsg = redactSecrets(msg)
  const safeData = data !== undefined ? redactData(data) : undefined
  const entry: AppLogEntry = {
    t: new Date().toISOString(),
    level,
    scope,
    msg: safeMsg
  }
  if (safeData !== undefined) entry.data = safeData
  buffer.push(entry)
  if (buffer.length > MAX_BUFFER) buffer.shift()
  try {
    ensureStream()
    stream?.write(JSON.stringify(entry) + '\n')
  } catch {
    // 日志写入失败不拖垮业务
  }
  if (level === 'error') console.error(`[${scope}]`, safeMsg, safeData ?? '')
  else if (level === 'warn') console.warn(`[${scope}]`, safeMsg, safeData ?? '')
}

export const appLog = {
  debug: (scope: string, msg: string, data?: unknown): void => logApp('debug', scope, msg, data),
  info: (scope: string, msg: string, data?: unknown): void => logApp('info', scope, msg, data),
  warn: (scope: string, msg: string, data?: unknown): void => logApp('warn', scope, msg, data),
  error: (scope: string, msg: string, data?: unknown): void => logApp('error', scope, msg, data)
}

/** runtime worker 的 stdout/stderr 行接入同一条时间线（runtimeHost 透传处调用） */
export function logRuntimePipe(source: 'stdout' | 'stderr', chunk: string): void {
  for (const line of chunk.split('\n')) {
    const text = line.trim()
    if (!text) continue
    logApp(source === 'stderr' ? 'error' : 'info', 'runtime', text)
  }
}

export function recentBuffer(): AppLogEntry[] {
  return [...buffer]
}

export interface LogsExportResult {
  ok: boolean
  exportPath?: string
  fileCount?: number
  error?: string
}

/**
 * 一键打包用户现场：logs/ 全部 + 最近缓冲 + 各任务工作区 diagnostics。
 * 导出到 userData/logs-export/<时间戳>/，完成后由调用方决定是否 showItemInFolder。
 */
export function exportLogsBundle(taskRoots: string[]): LogsExportResult {
  try {
    if (!logDir) return { ok: false, error: '日志目录未初始化' }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const dest = join(logDir, 'export', stamp)
    mkdirSync(dest, { recursive: true })
    let fileCount = 0

    // 1. 日志文件原样拷贝
    const copyIn = (src: string, subdir: string): void => {
      try {
        if (!existsSync(src)) return
        const targetDir = join(dest, subdir)
        mkdirSync(targetDir, { recursive: true })
        if (statSync(src).isDirectory()) {
          for (const name of readdirSync(src)) {
            const full = join(src, name)
            if (statSync(full).isFile()) {
              copyFileSync(full, join(targetDir, name))
              fileCount++
            }
          }
        } else {
          copyFileSync(src, join(targetDir, src.split(/[\\/]/).pop() ?? 'file'))
          fileCount++
        }
      } catch {
        // 单个文件拷贝失败不阻断导出
      }
    }

    for (const name of readdirSync(logDir)) {
      const full = join(logDir, name)
      if (statSync(full).isFile()) copyIn(full, 'logs')
    }

    // 2. 内存缓冲（进程崩溃现场）
    if (buffer.length > 0) {
      writeFileSync(
        join(dest, 'logs', 'memory-buffer.jsonl'),
        buffer.map((e) => JSON.stringify(e)).join('\n') + '\n'
      )
      fileCount++
    }

    // 3. 各任务工作区的运行时诊断
    for (const root of taskRoots) {
      const diagDir = join(root, '.design-agent', 'diagnostics')
      if (existsSync(diagDir)) copyIn(diagDir, `diagnostics/${root.split(/[\\/]/).pop() || 'task'}`)
    }

    // 4. 环境摘要（版本/平台，不含用户数据内容）
    writeFileSync(
      join(dest, 'environment.json'),
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          appVersion: app.getVersion(),
          electron: process.versions.electron,
          node: process.versions.node,
          platform: process.platform,
          arch: process.arch
        },
        null,
        2
      )
    )
    fileCount++

    return { ok: true, exportPath: dest, fileCount }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
