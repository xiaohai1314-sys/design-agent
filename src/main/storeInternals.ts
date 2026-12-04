import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import * as electron from 'electron'
import { dirname } from 'node:path'

/**
 * store 拆分共享内部工具（ADR #13 拆分纪律：类型/工具单一来源）。
 * storeSettings / storeLibrary / storeTasks 三个域模块从这里取得 JSON 读写、
 * 安全 ID 断言与 API Key 加密原语；语义与原 store.ts 内联版本逐行一致。
 */

export function isSafeStorageId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
}

export function assertSafeStorageId(value: string, label: string): string {
  if (!isSafeStorageId(value)) throw new Error(`${label}不合法`)
  return value
}

export function readJsonSafe<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T
  } catch (err) {
    // M2：文件损坏时先留一份备份再回退默认值，避免下一次写入把仅存的数据覆盖掉
    try {
      copyFileSync(filePath, `${filePath}.corrupt-${Date.now()}`)
    } catch {
      // ignore
    }
    console.error(`[store] 读取 ${filePath} 失败，已备份损坏文件并使用默认值：`, err)
    return fallback
  }
}

export function writeJsonAtomic(filePath: string, data: unknown, pretty = true): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.tmp`
  writeFileSync(tmp, pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data), 'utf8')
  try {
    // M2：写临时文件后 rename 替换，保证正式文件要么是旧内容、要么是完整的新内容
    renameSync(tmp, filePath)
  } catch {
    // rename 偶尔会因为杀毒软件或其他进程占用失败，退回直接写入
    writeFileSync(filePath, pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data), 'utf8')
    try {
      rmSync(tmp, { force: true })
    } catch {
      // ignore
    }
  }
}

// ---------------- S1：API Key 落盘加密 ----------------

export const SECRET_PREFIX = 'enc:v1:'

export function getSafeStorage(): Electron.SafeStorage | null {
  try {
    const ss = (electron as unknown as { safeStorage?: Electron.SafeStorage }).safeStorage
    return ss && ss.isEncryptionAvailable() ? ss : null
  } catch {
    return null
  }
}

export function encryptSecret(value: string): string {
  if (!value || value.startsWith(SECRET_PREFIX)) return value
  const ss = getSafeStorage()
  if (!ss) return value
  return SECRET_PREFIX + ss.encryptString(value).toString('base64')
}

export function decryptSecret(value: string): string {
  if (!value || !value.startsWith(SECRET_PREFIX)) return value
  const ss = getSafeStorage()
  if (!ss) return ''
  try {
    return ss.decryptString(Buffer.from(value.slice(SECRET_PREFIX.length), 'base64'))
  } catch {
    return ''
  }
}

/** 深拷贝对象，对其中所有 apiKey 字段应用 fn */
export function mapApiKeys<T>(value: T, fn: (key: string) => string): T {
  if (Array.isArray(value)) return value.map((v) => mapApiKeys(v, fn)) as unknown as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = k === 'apiKey' && typeof v === 'string' ? fn(v) : mapApiKeys(v, fn)
    }
    return out as T
  }
  return value
}

export function hasPlaintextKeys(value: unknown): boolean {
  let found = false
  mapApiKeys(value, (k) => {
    if (k && !k.startsWith(SECRET_PREFIX)) found = true
    return k
  })
  return found
}
