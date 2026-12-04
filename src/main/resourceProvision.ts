import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { appLog } from './appLogger'

/**
 * 自带资源供给体检（P2-1 资源链补强，对齐知末「ensureRuntime/ensureSkills + 版本戳 + 降级可追溯」形态）：
 *
 * - resources/ 原位读取（extraResources），不做 userData 拷贝，因此不涉及解包失败回退，
 *   需要补的是「启动时一次体检 + 版本戳 + 降级落日志」。
 * - 版本戳 `.resources-version.json` 写在 userData：记录 app 版本、上次体检时间与降级清单，
 *   用于「同版本重复启动跳过逐项探测」（判 version 与 degraded 空即可，快路径），
 *   同时诊断包/冒烟摘要可直接引用，用户报障时现场自洽。
 * - 所有降级不致命：缺什么、哪个功能回退到什么路径，逐条 appLog.warn 并进结构化结果。
 */

export interface ResourceCheck {
  /** 资源标签（中文，直接进日志/诊断包） */
  label: string
  /** 相对 resources/ 的路径（正斜杠） */
  rel: string
  ok: boolean
  /** 缺失时的降级去向（与 check-resources.mjs 的 impact 同源） */
  fallback?: string
}

export interface ResourceProvisionReport {
  version: string
  checkedAt: string
  /** 随包资源根目录 */
  resourcesDir: string
  /** 全部必需资源在位 */
  ok: boolean
  /** 降级项（fallback 已生效的缺失资源） */
  degraded: ResourceCheck[]
  checks: ResourceCheck[]
}

export interface ResourceStamp {
  appVersion: string
  checkedAt: string
  ok: boolean
  /** 降级项 rel 列表：非空则下次启动仍需全量体检（降级可能被用户/升级修复） */
  degradedRel: string[]
}

/** 与 scripts/check-resources.mjs checks 数组同源（同 label/rel/impact） */
const CHECKS: Array<{ label: string; rel: string; dir?: boolean; impact: string }> = [
  { label: '内置 Python', rel: 'runtime/python/python.exe', impact: '技能脚本与 Python 类连接器回退到系统 python' },
  { label: '内置 Node', rel: 'runtime/node/node.exe', impact: 'Photoshop 连接器回退到 Electron 自带的 Node' },
  { label: '规范索引器', rel: 'runtime/reg-indexer.exe', impact: '规范检索回退到逐文件扫描（较慢）' },
  { label: '原生分词库', rel: 'runtime/design_native.dll', impact: '规范索引器无法运行' },
  { label: 'DWG 转换（LibreDWG）', rel: 'skills/cad/vendor/win64', dir: true, impact: '无法解析 .dwg 图纸（.dxf 不受影响）' },
  { label: 'DWG WASM 回退', rel: 'skills/cad/vendor/web', dir: true, impact: 'LibreDWG WASM 第三级回退不可用（原生 exe/DLL 仍可工作）' },
  { label: '规范语料包', rel: 'regulations', dir: true, impact: '规范检索走用户自配目录' }
]

function existsTarget(resourcesDir: string, rel: string, isDir: boolean | undefined): boolean {
  const p = join(resourcesDir, rel)
  try {
    if (isDir) return statSync(p).isDirectory()
    return existsSync(p)
  } catch {
    return false
  }
}

/** 逐项体检（纯函数，可单测） */
export function checkResources(resourcesDir: string, appVersion: string): ResourceProvisionReport {
  const checks: ResourceCheck[] = CHECKS.map((c) => {
    const ok = existsTarget(resourcesDir, c.rel, c.dir)
    return { label: c.label, rel: c.rel, ok, fallback: ok ? undefined : c.impact }
  })
  const degraded = checks.filter((c) => !c.ok)
  return {
    version: appVersion,
    checkedAt: new Date().toISOString(),
    resourcesDir,
    ok: degraded.length === 0,
    degraded,
    checks
  }
}

/** 上次体检的同版本且无降级 → 跳过全量探测（快路径） */
export function stampAllowsSkip(stamp: ResourceStamp | null, appVersion: string): boolean {
  return Boolean(stamp && stamp.appVersion === appVersion && stamp.ok)
}

export function readStamp(stampPath: string): ResourceStamp | null {
  try {
    if (!existsSync(stampPath)) return null
    const raw = JSON.parse(readFileSync(stampPath, 'utf8')) as Partial<ResourceStamp>
    if (!raw || raw.appVersion !== '' + (raw.appVersion ?? '')) {
      // 形状不完整按无戳处理
      if (typeof raw?.appVersion !== 'string' || !Array.isArray(raw?.degradedRel)) return null
    }
    return {
      appVersion: String(raw.appVersion ?? ''),
      checkedAt: String(raw.checkedAt ?? ''),
      ok: raw.ok === true,
      degradedRel: Array.isArray(raw.degradedRel) ? raw.degradedRel.map(String) : []
    }
  } catch {
    return null
  }
}

export function writeStamp(stampPath: string, stamp: ResourceStamp): void {
  try {
    // 延迟导入避免纯净单测环境依赖 electron
    const { mkdirSync, writeFileSync } = require('node:fs') as typeof import('node:fs')
    mkdirSync(join(stampPath, '..'), { recursive: true })
    writeFileSync(stampPath, JSON.stringify(stamp, null, 2), 'utf8')
  } catch {
    // 戳写失败不致命：下次启动多做一次全量体检而已
  }
}

/** 体检自身异常时的空报告占位（不阻断启动） */
export function emptyResourceReport(resourcesDir: string, appVersion: string): ResourceProvisionReport {
  return {
    version: appVersion,
    checkedAt: new Date().toISOString(),
    resourcesDir,
    ok: true,
    degraded: [],
    checks: []
  }
}

/**
 * 启动体检入口：同版本无降级时跳过（仅记一行日志），否则全量探测。
 * 返回本次报告；降级项逐条 appLog.warn，结果供冒烟模式/诊断包引用。
 */
export function provisionResources(resourcesDir: string, userDataDir: string, appVersion: string): ResourceProvisionReport {
  const stampPath = join(userDataDir, '.resources-version.json')
  const prev = readStamp(stampPath)
  if (stampAllowsSkip(prev, appVersion)) {
    appLog.info('resources', '资源体检快路径：同版本且上次无降级，跳过逐项探测', { appVersion })
    return {
      version: appVersion,
      checkedAt: prev!.checkedAt,
      resourcesDir,
      ok: true,
      degraded: [],
      checks: []
    }
  }
  const report = checkResources(resourcesDir, appVersion)
  for (const d of report.degraded) {
    appLog.warn('resources', `资源降级：${d.label} 缺失（${d.rel}），${d.fallback}`, { appVersion })
  }
  if (report.ok) {
    appLog.info('resources', '资源体检通过：全部必需资源在位', { appVersion })
  }
  writeStamp(stampPath, {
    appVersion,
    checkedAt: report.checkedAt,
    ok: report.ok,
    degradedRel: report.degraded.map((d) => d.rel)
  })
  return report
}
