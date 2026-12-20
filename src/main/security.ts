import { resolve } from 'node:path'
import { isPathWithinRoot, resolvePathWithinRoot, samePath } from '@shared/workspacePaths'

/**
 * 主进程安全边界（纯逻辑，可单测）：
 * - 密钥脱敏/还原（settings 往返 renderer 时不泄明文）
 * - 外链白名单
 * - 工作区/项目/任务路径断言（防路径穿越与越权读写）
 *
 * 依赖（store 根列表、已拾取文件夹集合）由调用方注入，本模块不做 IO。
 */

const MASKED_KEY_PREFIX = '••••••••'

export function maskKey(key: string): string {
  return key ? `${MASKED_KEY_PREFIX}${key.slice(-4)}` : ''
}

export function isMaskedKey(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(MASKED_KEY_PREFIX)
}

export function maskSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => maskSecrets(v)) as unknown as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = k === 'apiKey' && typeof v === 'string' ? maskKey(v) : maskSecrets(v)
    }
    return out as T
  }
  return value
}

/** 界面回传的配置里，仍是脱敏值的 Key 用当前保存的真实值替换（数组按 id 对应，没有 id 时按位置） */
export function restoreSecrets<T>(next: T, current: unknown): T {
  if (Array.isArray(next)) {
    const curArr = Array.isArray(current) ? current : []
    return next.map((item, idx) => {
      const id = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined
      const match =
        id !== undefined
          ? curArr.find((c) => c && typeof c === 'object' && (c as { id?: unknown }).id === id)
          : curArr[idx]
      return restoreSecrets(item, match)
    }) as unknown as T
  }
  if (next && typeof next === 'object') {
    const cur = current && typeof current === 'object' ? (current as Record<string, unknown>) : {}
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(next as Record<string, unknown>)) {
      if (k === 'apiKey' && isMaskedKey(v)) {
        out[k] = typeof cur.apiKey === 'string' ? cur.apiKey : ''
      } else {
        out[k] = restoreSecrets(v, cur[k])
      }
    }
    return out as T
  }
  return next
}

// ---------------- 外链白名单 ----------------
const BLOCKED_OPEN_EXTS = new Set([
  '.exe', '.com', '.bat', '.cmd', '.ps1', '.psm1', '.psd1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh',
  '.msi', '.msp', '.scr', '.lnk', '.url', '.reg', '.hta', '.cpl', '.jar', '.pif', '.application',
  '.appref-ms', '.gadget', '.msc', '.scf', '.inf', '.sct', '.chm', '.sh'
])

export function isBlockedOpenExtension(fileName: string): boolean {
  const dot = fileName.lastIndexOf('.')
  if (dot < 0) return false
  return BLOCKED_OPEN_EXTS.has(fileName.slice(dot).toLowerCase())
}

export function isSafeExternalUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:'
  } catch {
    return false
  }
}

// ---------------- 生产环境调试防护 ----------------
export interface KeyLikeInput {
  key: string
  control?: boolean
  meta?: boolean
  shift?: boolean
  alt?: boolean
}

/** 打包版需要拦截的 DevTools / 查看源码快捷键（F12、Ctrl/Cmd+Shift+I/J/C/K、Ctrl/Cmd+U、Cmd+Alt+I/J/C/U） */
export function isDevToolsShortcut(input: KeyLikeInput): boolean {
  const key = (input.key ?? '').toLowerCase()
  const mod = Boolean(input.control || input.meta)
  if (key === 'f12') return true
  if (mod && input.shift && (key === 'i' || key === 'j' || key === 'c' || key === 'k')) return true
  if (mod && !input.alt && !input.shift && key === 'u') return true
  if (input.meta && input.alt && (key === 'i' || key === 'j' || key === 'c' || key === 'u')) return true
  return false
}

/** 从 argv / NODE_OPTIONS 中找出调试类启动参数 */
export function findDebugSwitches(argv: readonly string[]): string[] {
  const found: string[] = []
  for (const arg of argv) {
    const match = /^--([a-z0-9-]+)(?:=|$)/i.exec(arg)
    if (!match) continue
    const name = match[1].toLowerCase()
    if (
      name === 'debug' ||
      name.startsWith('debug-') ||
      name === 'inspect' ||
      name.startsWith('inspect-') ||
      name.startsWith('remote-debugging')
    ) {
      found.push(arg)
    }
  }
  return found
}

// ---------------- 工作区/项目路径断言 ----------------
export interface WorkspaceGuardsOptions {
  /** 已登记的工作区根（默认工作区 + 各项目目录 + 各任务 rootDir） */
  roots: string[]
  /** 已知项目 id 集合 */
  knownProjectIds: ReadonlySet<string>
  /** 用户通过对话框明确拾取的文件夹（视为已授权读取范围） */
  pickedFolders?: ReadonlySet<string>
  /** 用户通过对话框明确拾取的模型文件夹 */
  pickedModelFolders?: ReadonlySet<string>
}

export function createWorkspaceGuards(options: WorkspaceGuardsOptions) {
  const rootsOf = (): string[] => options.roots.filter(Boolean)

  const assertWorkspaceRoot = (rootDir: string | undefined): string => {
    if (!rootDir?.trim()) throw new Error('缺少工作区根目录')
    const candidate = resolve(rootDir)
    if (!rootsOf().some((root) => isPathWithinRoot(root, candidate))) {
      throw new Error(`工作区未获用户选择或登记：${candidate}`)
    }
    return candidate
  }

  const assertKnownProjectId = (projectId: string | null | undefined): string | null | undefined => {
    if (projectId !== null && projectId !== undefined) {
      if (!projectId.trim() || !options.knownProjectIds.has(projectId)) {
        throw new Error(`项目未登记：${projectId}`)
      }
    }
    return projectId
  }

  const requireKnownProjectId = (projectId: string): string => {
    if (!projectId?.trim() || !options.knownProjectIds.has(projectId)) {
      throw new Error(`项目未登记：${projectId}`)
    }
    return projectId
  }

  const assertWorkspacePath = (targetPath: string, rootDir: string | undefined): string => {
    return resolvePathWithinRoot(assertWorkspaceRoot(rootDir), targetPath)
  }

  const assertWritableWorkspacePath = (targetPath: string): string => {
    const candidate = resolve(targetPath)
    for (const root of rootsOf()) {
      if (isPathWithinRoot(root, candidate)) return resolvePathWithinRoot(root, candidate)
    }
    throw new Error(`写入目标不在已登记工作区内：${candidate}`)
  }

  const isApprovedPickedFolder = (folderPath: string): boolean => {
    if (!folderPath?.trim()) return false
    return [...(options.pickedFolders ?? [])].some((picked) => samePath(picked, folderPath))
  }

  const isApprovedModelFolder = (folderPath: string): boolean => {
    if (!folderPath?.trim()) return false
    const candidate = resolve(folderPath)
    return (
      [...(options.pickedModelFolders ?? [])].some((picked) => isPathWithinRoot(picked, candidate)) ||
      rootsOf().some((root) => isPathWithinRoot(root, candidate))
    )
  }

  return {
    assertWorkspaceRoot,
    assertKnownProjectId,
    requireKnownProjectId,
    assertWorkspacePath,
    assertWritableWorkspacePath,
    isApprovedPickedFolder,
    isApprovedModelFolder
  }
}

export type WorkspaceGuards = ReturnType<typeof createWorkspaceGuards>
