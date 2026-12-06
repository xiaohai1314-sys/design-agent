import { execFile } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { MCP_CONNECTOR_LABELS, MCP_CONNECTOR_REQUIREMENTS } from '@shared/mcp'
import type { McpConnectorInfo, McpUpdateCheckResult, McpUpdateEntry } from '@shared/ipc'
import type { RuntimeMcpServerSpec } from '@shared/protocol'

const HOST_PROCESS_NAMES: Record<string, string[]> = {
  sketchup: ['SketchUp.exe'],
  blender: ['blender.exe'],
  multicad: ['acad.exe', 'zwcad.exe', 'gcad.exe', 'bricscad.exe'],
  '3dsmax': ['3dsmax.exe'],
  rhino: ['Rhino.exe'],
  revit: ['Revit.exe'],
  photoshop: ['Photoshop.exe'],
  indesign: ['InDesign.exe'],
  illustrator: ['Illustrator.exe'],
  'computer-use': []
}

/** 宿主最低支持版本：低于该版本时连接器保持关闭（SketchUp 2022 / 3ds Max 2023 / Revit 2023 / Rhino 8 / Blender 3.0） */
const HOST_MIN_VERSION: Record<string, { value: number; label: string }> = {
  sketchup: { value: 2022, label: '2022' },
  '3dsmax': { value: 2023, label: '2023' },
  revit: { value: 2023, label: '2023' },
  rhino: { value: 8, label: '8' },
  blender: { value: 3000, label: '3.0' },
  indesign: { value: 2022, label: '2022' },
  illustrator: { value: 2024, label: '2024' }
}

/** 从安装路径解析宿主版本；解析不出返回 null（按支持处理，避免误伤绿色版/非标准安装） */
export function parseHostVersion(name: string, hostPath?: string): { value: number; label: string } | null {
  if (!hostPath) return null
  if (name === 'sketchup') {
    const m = /SketchUp[ _-]?(\d{4})/i.exec(hostPath)
    return m ? { value: Number(m[1]), label: m[1] } : null
  }
  if (name === '3dsmax') {
    const m = /3ds ?Max[ _-]?(\d{4})/i.exec(hostPath)
    return m ? { value: Number(m[1]), label: m[1] } : null
  }
  if (name === 'revit') {
    const m = /Revit[ _-]?(\d{4})/i.exec(hostPath)
    return m ? { value: Number(m[1]), label: m[1] } : null
  }
  if (name === 'rhino') {
    const m = /Rhino[ _-]?(\d+)/i.exec(hostPath)
    return m ? { value: Number(m[1]), label: m[1] } : null
  }
  if (name === 'blender') {
    const m = /Blender[ _-]?(\d+)\.(\d+)/i.exec(hostPath)
    return m ? { value: Number(m[1]) * 1000 + Number(m[2]), label: `${m[1]}.${m[2]}` } : null
  }
  if (name === 'indesign') {
    const m = /Adobe InDesign[ _-]?(\d{4})/i.exec(hostPath)
    return m ? { value: Number(m[1]), label: m[1] } : null
  }
  if (name === 'illustrator') {
    const m = /Adobe Illustrator[ _-]?(\d{4})/i.exec(hostPath)
    return m ? { value: Number(m[1]), label: m[1] } : null
  }
  return null
}

interface RawMcpManifestServer {
  description?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  resolver?: string
  enabled?: boolean
}

export class McpConnectorManager {
  private readonly prefsPath: string
  private readonly localMcpRoot: string | null
  private readonly pythonExe: string
  private readonly nodeExe: string

  /** 宿主软件探测缓存：注册表/进程扫描较重，5 分钟内复用；手动「重新检测」传 force 绕过 */
  private static readonly HOST_PROBE_TTL_MS = 5 * 60 * 1000
  private static readonly RUNNING_PROBE_TTL_MS = 3000
  private installScanCache: { at: number; dirs: string[] } | null = null
  private runningScanCache: { at: number; set: Set<string> } | null = null
  private readonly hostDetectCache = new Map<string, { at: number; installed: boolean; hostPath?: string }>()
  private updateCheckCache: { at: number; result: McpUpdateCheckResult } | null = null

  constructor(userDataDir: string, bundledResourcesDir: string) {
    this.prefsPath = join(userDataDir, 'mcp-preferences.json')
    mkdirSync(dirname(this.prefsPath), { recursive: true })

    const appData = process.env.APPDATA ?? ''

    // 1. 优先使用项目独立内置的 resources/mcp，回退 AppData
    const bundledMcp = join(bundledResourcesDir, 'mcp')
    const appDataMcp = join(appData, '@design-agent', 'agent-desktop', 'agent-runtime', 'mcp')
    this.localMcpRoot = existsSync(bundledMcp) ? bundledMcp : existsSync(appDataMcp) ? appDataMcp : null

    // 2. 优先使用项目独立内置的 resources/runtime，回退 AppData 或系统环境
    const rtCandidatesPy = [
      join(bundledResourcesDir, 'runtime', 'python', 'python.exe'),
      join(appData, '@design-agent', 'agent-desktop', 'agent-runtime', 'python', 'python.exe'),
      join(appData, '@design-agent', 'agent-desktop', 'agent-runtime', 'runtime', 'python', 'python.exe')
    ]
    this.pythonExe = rtCandidatesPy.find((p) => existsSync(p)) ?? 'python'

    const rtCandidatesNode = [
      join(bundledResourcesDir, 'runtime', 'node', 'node.exe'),
      join(appData, '@design-agent', 'agent-desktop', 'agent-runtime', 'node', 'node.exe'),
      join(appData, '@design-agent', 'agent-desktop', 'agent-runtime', 'runtime', 'node', 'node.exe')
    ]
    this.nodeExe = rtCandidatesNode.find((p) => existsSync(p)) ?? process.execPath
  }

  private loadUserPrefs(): Record<string, boolean> {
    try {
      if (!existsSync(this.prefsPath)) return {}
      return JSON.parse(readFileSync(this.prefsPath, 'utf8')) as Record<string, boolean>
    } catch {
      return {}
    }
  }

  private saveUserPrefs(prefs: Record<string, boolean>): void {
    writeFileSync(this.prefsPath, JSON.stringify(prefs, null, 2), 'utf8')
  }

  private loadManifestServers(): Record<string, RawMcpManifestServer> {
    if (!this.localMcpRoot) return {}
    const manifestFile = join(this.localMcpRoot, 'mcp.json')
    if (!existsSync(manifestFile)) return {}
    try {
      const parsed = JSON.parse(readFileSync(manifestFile, 'utf8')) as {
        servers?: Record<string, RawMcpManifestServer>
      }
      return parsed.servers ?? {}
    } catch {
      return {}
    }
  }

  private async queryRunningProcesses(force = false): Promise<Set<string>> {
    if (process.platform !== 'win32') return new Set()
    const now = Date.now()
    if (
      !force &&
      this.runningScanCache &&
      now - this.runningScanCache.at < McpConnectorManager.RUNNING_PROBE_TTL_MS
    ) {
      return this.runningScanCache.set
    }
    const set = await new Promise<Set<string>>((resolveSet) => {
      execFile(
        'tasklist.exe',
        ['/NH', '/FO', 'CSV'],
        { timeout: 5000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout) {
            resolveSet(new Set())
            return
          }
          const names = new Set<string>()
          for (const line of stdout.split(/\r?\n/)) {
            const m = /^"([^"]+)"/.exec(line.trim())
            if (m) names.add(m[1].toLowerCase())
          }
          resolveSet(names)
        }
      )
    })
    this.runningScanCache = { at: Date.now(), set }
    return set
  }

  /** 对齐原版 agent-runtime npt()：探测本机 Rhino Yak 包里的 rhino-mcp-router.exe */
  private findRhinoRouterExe(): string | null {
    const appData = process.env.APPDATA ?? ''
    if (!appData) return null
    const pkgRoot = join(appData, 'McNeel', 'Rhinoceros', 'packages')
    const arch = process.arch === 'arm64' ? 'win-arm64' : 'win-x64'
    for (const ver of ['9.0', '8.0']) {
      const platformDir = join(pkgRoot, ver, 'Rhino-MCP-Platform')
      if (!existsSync(platformDir)) continue
      try {
        const versions = readdirSync(platformDir).sort((a, b) =>
          b.localeCompare(a, undefined, { numeric: true })
        )
        for (const pv of versions) {
          const exe = join(platformDir, pv, 'router', arch, 'rhino-mcp-router.exe')
          if (existsSync(exe)) return exe
        }
      } catch {
        // ignore
      }
    }
    return null
  }

  /** 对齐原版 agent-runtime QAr()：探测本机 computer-use/cua-driver.exe */
  private findComputerUseExe(): string | null {
    if (!this.localMcpRoot) return null
    const exe = join(this.localMcpRoot, 'computer-use', 'cua-driver.exe')
    return existsSync(exe) ? exe : null
  }

  resolveServerSpec(name: string): RuntimeMcpServerSpec | null {
    const manifest = this.loadManifestServers()
    const raw = manifest[name]
    const label = MCP_CONNECTOR_LABELS[name] ?? name
    const description = raw?.description ?? `${label} 本地建模与设计软件连接器`

    if (name === 'rhino') {
      const routerExe = this.findRhinoRouterExe()
      if (!routerExe) return null
      return {
        name,
        label,
        description,
        command: routerExe,
        args: []
      }
    }

    if (name === 'computer-use') {
      const driverExe = this.findComputerUseExe()
      if (!driverExe) return null
      return {
        name,
        label,
        description,
        command: driverExe,
        args: ['mcp'],
        env: { CUA_DRIVER_EMBEDDED: '1' }
      }
    }

    if (!this.localMcpRoot || !raw || !raw.command) return null
    const selfDir = join(this.localMcpRoot, name)
    if (!existsSync(selfDir)) return null

    const expandVars = (str: string): string =>
      str
        .replace(/\$\{MCP_PYTHON\}/g, this.pythonExe)
        .replace(/\$\{MCP_NODE\}/g, this.nodeExe)
        .replace(/\$\{SELF\}/g, selfDir)

    const command = expandVars(raw.command)
    const args = (raw.args ?? []).map(expandVars)
    const env: Record<string, string> = {}
    if (command === process.execPath) {
      env.ELECTRON_RUN_AS_NODE = '1'
    }
    for (const [k, v] of Object.entries(raw.env ?? {})) {
      env[k] = expandVars(v)
    }
    // 连接器自带的 pywin32 是便携布局，win32/lib 与 pywin32_system32 不在默认搜索路径上
    if (command === this.pythonExe) {
      const pyLib = join(selfDir, 'lib')
      const win32Root = join(pyLib, 'win32')
      const win32Lib = join(pyLib, 'win32', 'lib')
      const pywin32Sys = join(pyLib, 'pywin32_system32')
      if (existsSync(win32Root)) {
        env.PYTHONPATH = [env.PYTHONPATH, win32Root].filter(Boolean).join(';')
      }
      if (existsSync(win32Lib)) {
        env.PYTHONPATH = [env.PYTHONPATH, win32Lib].filter(Boolean).join(';')
      }
      if (existsSync(pywin32Sys)) {
        env.PATH = [pywin32Sys, env.PATH ?? process.env.PATH ?? ''].filter(Boolean).join(';')
      }
    }

    return {
      name,
      label,
      description,
      command,
      args,
      env
    }
  }

  private getBlenderAddonDirs(): string[] {
    const appData = process.env.APPDATA ?? ''
    const base = join(appData, 'Blender Foundation', 'Blender')
    if (!existsSync(base)) return []
    try {
      return readdirSync(base, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => ({ name: d.name, ver: parseFloat(d.name) }))
        .filter((x) => Number.isFinite(x.ver) && x.ver >= 3.0)
        .sort((a, b) => b.ver - a.ver)
        .map((x) => join(base, x.name, 'scripts', 'addons'))
    } catch {
      return []
    }
  }

  private get3dsMaxPluginTarget(): string | null {
    const appData = process.env.APPDATA ?? ''
    if (!appData) return null
    return join(appData, 'Autodesk', 'ApplicationPlugins', '3dsmax-mcp')
  }

  private findRhinoYakExe(): string | null {
    const candidates = [
      join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Rhino 8', 'System', 'yak.exe'),
      join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Rhino 9 WIP', 'System', 'yak.exe')
    ]
    return candidates.find((p) => existsSync(p)) ?? null
  }

  /** SketchUp 各年份版本的插件目录（%APPDATA%\SketchUp\SketchUp 20xx\SketchUp\Plugins），按版本号降序 */
  private getSketchUpPluginDirs(): string[] {
    const appData = process.env.APPDATA ?? ''
    const base = join(appData, 'SketchUp')
    const dirs: string[] = []
    if (!existsSync(base)) return dirs
    try {
      const entries = readdirSync(base)
        .filter((d) => /^SketchUp \d{4}$/i.test(d))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      for (const d of entries) {
        const plugins = join(base, d, 'SketchUp', 'Plugins')
        if (existsSync(plugins)) dirs.push(plugins)
      }
    } catch {
      // ignore
    }
    return dirs
  }

  /**
   * 仅放行本管理器明确识别出的宿主软件插件目录供 ShellOpenPath 在资源管理器中打开；
   * 若目标子目录尚未创建（如 3dsmax-mcp 尚未安装前），自动回退到已存在的父级插件目录。
   */
  resolveAllowedPluginDirForOpen(targetPath: string): string | null {
    if (!targetPath?.trim()) return null
    const candidate = resolve(targetPath).toLowerCase()
    const allowed = [
      ...this.getSketchUpPluginDirs(),
      ...this.getBlenderAddonDirs(),
      this.get3dsMaxPluginTarget()
    ].filter((d): d is string => Boolean(d))

    const matched = allowed.find((dir) => resolve(dir).toLowerCase() === candidate)
    if (!matched) return null
    if (existsSync(matched)) return matched
    const parent = dirname(matched)
    return existsSync(parent) ? parent : null
  }

  /** 读取内置连接器包版本（pack-resources 写入的 .design-agent-mcp.json） */
  private readPackageVersion(name: string): string | undefined {
    if (!this.localMcpRoot) return undefined
    const file = join(this.localMcpRoot, name, '.design-agent-mcp.json')
    if (!existsSync(file)) return undefined
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }
      return typeof raw.version === 'string' ? raw.version : undefined
    } catch {
      return undefined
    }
  }

  private checkPluginInstalled(name: string): { canInstall: boolean; installed: boolean } {
    if (name === 'blender') {
      const dirs = this.getBlenderAddonDirs()
      const hasSource = Boolean(
        this.localMcpRoot &&
          existsSync(join(this.localMcpRoot, 'blender', 'lib', 'blender_mcp', 'bundled', 'addon.py'))
      )
      return {
        canInstall: hasSource && dirs.length > 0,
        installed: dirs.some((d) => existsSync(join(d, 'blender_mcp.py')))
      }
    }
    if (name === '3dsmax') {
      const target = this.get3dsMaxPluginTarget()
      const hasSource = Boolean(
        this.localMcpRoot &&
          existsSync(join(this.localMcpRoot, '3dsmax', 'lib', 'maxmcp', 'bundle'))
      )
      return {
        canInstall: hasSource && Boolean(target),
        installed: Boolean(target && existsSync(join(target, 'PackageContents.xml')))
      }
    }
    if (name === 'rhino') {
      return {
        canInstall: Boolean(this.findRhinoYakExe()),
        installed: Boolean(this.findRhinoRouterExe())
      }
    }
    if (name === 'sketchup') {
      const dirs = this.getSketchUpPluginDirs()
      const hasSource = Boolean(
        this.localMcpRoot && existsSync(join(this.localMcpRoot, 'sketchup', 'extension', 'su_mcp.rb'))
      )
      const installed = dirs.some(
        (d) => existsSync(join(d, 'su_mcp.rb')) || existsSync(join(d, 'su_mcp', 'main.rb'))
      )
      return { canInstall: hasSource && dirs.length > 0, installed }
    }
    return { canInstall: false, installed: true }
  }

  /** 对齐原版 main/index.js 宿主插件铺设逻辑：一键将 Blender / 3dsMax / Rhino 插件装入宿主目录 */
  async installPlugin(name: string): Promise<{ ok: boolean; message: string }> {
    try {
      if (name === 'blender') {
        if (!this.localMcpRoot) return { ok: false, message: '缺少内置 blender 连接器文件' }
        const src = join(this.localMcpRoot, 'blender', 'lib', 'blender_mcp', 'bundled', 'addon.py')
        if (!existsSync(src)) return { ok: false, message: '未找到 blender_mcp 插件源码 addon.py' }
        const dirs = this.getBlenderAddonDirs()
        if (dirs.length === 0) {
          return {
            ok: false,
            message: '未检测到 Blender 3.0+ 配置目录（请先安装并至少启动过一次 Blender）'
          }
        }
        for (const d of dirs) {
          mkdirSync(d, { recursive: true })
          cpSync(src, join(d, 'blender_mcp.py'), { force: true })
        }
        return {
          ok: true,
          message: `已将 blender_mcp.py 安装到 ${dirs.length} 个 Blender 插件目录。请在 Blender「编辑 → 偏好设置 → 插件」搜索并勾选启用。`
        }
      }

      if (name === '3dsmax') {
        if (!this.localMcpRoot) return { ok: false, message: '缺少内置 3dsmax 连接器文件' }
        const srcDir = join(this.localMcpRoot, '3dsmax', 'lib', 'maxmcp', 'bundle')
        if (!existsSync(srcDir)) return { ok: false, message: '未找到 3dsmax 插件 bundle 目录' }
        const targetDir = this.get3dsMaxPluginTarget()
        if (!targetDir) return { ok: false, message: '无法确定 Autodesk ApplicationPlugins 目录' }
        // M5：只清理确实是本插件包的目录，避免误删用户放在同名目录里的其他文件
        if (existsSync(targetDir)) {
          const isOurBundle =
            existsSync(join(targetDir, 'PackageContents.xml')) ||
            existsSync(join(targetDir, 'PackageContents.xml.in')) ||
            readdirSync(targetDir).length === 0
          if (!isOurBundle) {
            return { ok: false, message: `目标目录 ${targetDir} 已存在且不是 3dsmax-mcp 插件包，为避免误删已停止安装，请手动检查。` }
          }
          rmSync(targetDir, { recursive: true, force: true })
        }
        mkdirSync(targetDir, { recursive: true })
        cpSync(srcDir, targetDir, { recursive: true, force: true })
        const xmlIn = join(targetDir, 'PackageContents.xml.in')
        const xmlOut = join(targetDir, 'PackageContents.xml')
        if (existsSync(xmlIn) && !existsSync(xmlOut)) {
          const tpl = readFileSync(xmlIn, 'utf8').replace(/@VERSION@/g, '1.7.6')
          writeFileSync(xmlOut, tpl, 'utf8')
        }
        return {
          ok: true,
          message: `已将 3dsmax-mcp 插件包铺设至 ${targetDir}，重启 3ds Max 后自动生效。`
        }
      }

      if (name === 'rhino') {
        const yak = this.findRhinoYakExe()
        if (!yak) {
          return {
            ok: false,
            message: '未在默认路径找到 Rhino 8+ 的 yak.exe，请手动在 Rhino 内运行 PackageManager 安装 Rhino-MCP-Platform。'
          }
        }
        await new Promise<void>((res, rej) => {
          execFile(
            yak,
            ['install', 'Rhino-MCP-Platform'],
            { cwd: dirname(yak), timeout: 120000, windowsHide: true },
            (err, _out, stderr) => {
              if (err) rej(new Error(String(stderr || err.message)))
              else res()
            }
          )
        })
        return { ok: true, message: '已通过 Rhino Yak 安装 Rhino-MCP-Platform 插件。' }
      }

      if (name === 'sketchup') {
        if (!this.localMcpRoot) return { ok: false, message: '缺少内置 sketchup 连接器文件' }
        const srcDir = join(this.localMcpRoot, 'sketchup', 'extension')
        const srcMain = join(srcDir, 'su_mcp.rb')
        if (!existsSync(srcMain)) {
          const targets = this.getSketchUpPluginDirs()
          const hint = targets[0] ? `目标目录：${targets[0]}` : '尚未检测到 SketchUp 插件目录'
          return {
            ok: false,
            message: `内置 SketchUp 扩展包缺失。请把上游 su_mcp.rb（及 su_mcp/ 目录）放入 ${srcDir}，或在 SketchUp「扩展程序管理器」中手动安装 .rbz。${hint}`
          }
        }
        const dirs = this.getSketchUpPluginDirs()
        if (dirs.length === 0) {
          return { ok: false, message: '未检测到 SketchUp 插件目录（请先安装并至少启动过一次 SketchUp）' }
        }
        for (const d of dirs) {
          cpSync(srcMain, join(d, 'su_mcp.rb'), { force: true })
          const sub = join(srcDir, 'su_mcp')
          if (existsSync(sub)) cpSync(sub, join(d, 'su_mcp'), { recursive: true, force: true })
          // 端口对齐：内置 Python 服务连 9877，上游扩展默认 9876，复制后统一改写
          const copied = [join(d, 'su_mcp.rb')]
          const subDest = join(d, 'su_mcp')
          if (existsSync(subDest)) {
            try {
              for (const f of readdirSync(subDest)) {
                if (f.toLowerCase().endsWith('.rb')) copied.push(join(subDest, f))
              }
            } catch {
              // ignore
            }
          }
          for (const f of copied) {
            try {
              const text = readFileSync(f, 'utf8')
              if (text.includes('9876')) writeFileSync(f, text.split('9876').join('9877'), 'utf8')
            } catch {
              // ignore
            }
          }
        }
        return {
          ok: true,
          message: `已将 su_mcp 扩展复制到 ${dirs.length} 个 SketchUp 插件目录（端口对齐 9877），重启 SketchUp 后生效。`
        }
      }

      return { ok: false, message: `${MCP_CONNECTOR_LABELS[name] ?? name} 当前无需自动安装或需在宿主内手动启用扩展` }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  }

  /** 版本号比较：按数字段比较，缺段按 0 处理；返回 >0 表示 a 比 b 新 */
  private static compareVersion(a: string, b: string): number {
    const pa = a.split(/[^0-9]+/).filter(Boolean).map(Number)
    const pb = b.split(/[^0-9]+/).filter(Boolean).map(Number)
    const len = Math.max(pa.length, pb.length)
    for (let i = 0; i < len; i++) {
      const x = pa[i] ?? 0
      const y = pb[i] ?? 0
      if (x !== y) return x - y
    }
    return 0
  }

  /**
   * 只读检查连接器包是否有新版本：读取 DESIGN_AGENT_MCP_INDEX_URL 指向的索引 JSON，
   * 与本地 .design-agent-mcp.json 的版本比较。不下载、不覆盖任何文件。
   */
  async checkPackageUpdates(force = false): Promise<McpUpdateCheckResult> {
    const indexUrl = (process.env.DESIGN_AGENT_MCP_INDEX_URL ?? '').trim()
    if (!indexUrl) return { configured: false, updates: [] }
    const now = Date.now()
    if (!force && this.updateCheckCache && now - this.updateCheckCache.at < 10 * 60 * 1000) {
      return this.updateCheckCache.result
    }
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 5000)
      try {
        const res = await fetch(indexUrl, { signal: controller.signal })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = (await res.json()) as {
          servers?: Record<string, { version?: unknown; notes?: unknown }>
        }
        const updates: McpUpdateEntry[] = []
        for (const [name, info] of Object.entries(data.servers ?? {})) {
          const latest = typeof info?.version === 'string' ? info.version.trim() : ''
          if (!latest) continue
          const current = this.readPackageVersion(name)
          if (!current || McpConnectorManager.compareVersion(latest, current) > 0) {
            updates.push({
              name,
              label: MCP_CONNECTOR_LABELS[name] ?? name,
              ...(current ? { current } : {}),
              latest,
              ...(typeof info?.notes === 'string' && info.notes.trim() ? { notes: info.notes.trim() } : {})
            })
          }
        }
        const result: McpUpdateCheckResult = {
          configured: true,
          indexUrl,
          checkedAt: new Date().toISOString(),
          updates
        }
        this.updateCheckCache = { at: Date.now(), result }
        return result
      } finally {
        clearTimeout(timer)
      }
    } catch (err) {
      return {
        configured: true,
        indexUrl,
        updates: [],
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  private decodeWinOutput(buf: Buffer | string): string[] {
    if (typeof buf === 'string') return [buf]
    const out = [buf.toString('utf8')]
    try {
      const gbk = new TextDecoder('gb18030').decode(buf)
      if (gbk !== out[0]) out.push(gbk)
    } catch {
      // ignore if ICU lacks gb18030
    }
    return out
  }

  private async queryUninstallInstallLocations(force = false): Promise<string[]> {
    if (process.platform !== 'win32') return []
    const now = Date.now()
    if (
      !force &&
      this.installScanCache &&
      now - this.installScanCache.at < McpConnectorManager.HOST_PROBE_TTL_MS
    ) {
      return this.installScanCache.dirs
    }
    const roots = [
      'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
    ]
    const chunks = await Promise.all(
      roots.map(
        (key) =>
          new Promise<string[]>((resolveDirs) => {
            execFile(
              'reg.exe',
              ['query', key, '/s', '/v', 'InstallLocation'],
              { timeout: 2500, windowsHide: true, encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 },
              (err, stdout) => {
                if (err || !stdout) {
                  resolveDirs([])
                  return
                }
                const found: string[] = []
                for (const text of this.decodeWinOutput(stdout)) {
                  for (const line of text.split(/\r?\n/)) {
                    const m = /InstallLocation\s+REG_(?:SZ|EXPAND_SZ)\s+(.+)$/i.exec(line.trim())
                    if (!m) continue
                    const dir = m[1].trim().replace(/^"|"$/g, '')
                    if (dir && existsSync(dir)) found.push(dir)
                  }
                }
                resolveDirs(found)
              }
            )
          })
      )
    )
    const dirs = Array.from(new Set(chunks.flat()))
    this.installScanCache = { at: Date.now(), dirs }
    return dirs
  }

  private async queryAppPathFromRegistry(exeName: string): Promise<string | null> {
    if (process.platform !== 'win32') return null
    const roots = [
      `HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exeName}`,
      `HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exeName}`,
      `HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exeName}`
    ]
    for (const key of roots) {
      const found = await new Promise<string | null>((resolvePath) => {
        execFile(
          'reg.exe',
          ['query', key, '/ve'],
          { timeout: 1500, windowsHide: true, encoding: 'buffer' },
          (err, stdout) => {
            if (err || !stdout) {
              resolvePath(null)
              return
            }
            for (const text of this.decodeWinOutput(stdout)) {
              const m = /REG_(?:SZ|EXPAND_SZ)\s+(.+)$/im.exec(text)
              if (!m) continue
              const raw = m[1].trim().replace(/^"|"$/g, '')
              if (raw && existsSync(raw)) {
                resolvePath(raw)
                return
              }
            }
            resolvePath(null)
          }
        )
      })
      if (found) return found
    }
    return null
  }

  private findExeInSubdirs(baseDir: string, prefix: string, relativeExe: string): string | null {
    if (!existsSync(baseDir)) return null
    try {
      const entries = readdirSync(baseDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name.toLowerCase().startsWith(prefix.toLowerCase()))
        .map((d) => d.name)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      for (const dir of entries) {
        const exe = join(baseDir, dir, relativeExe)
        if (existsSync(exe)) return exe
      }
    } catch {
      // ignore
    }
    return null
  }

  /** 探测本机是否安装了对应宿主软件（运行进程 → 常见安装目录 → 注册表 Uninstall InstallLocation → App Paths） */
  private async detectHostInstalled(
    name: string,
    hostRunning: boolean,
    uninstallDirs: string[],
    force = false
  ): Promise<{ installed: boolean; hostPath?: string }> {
    const now = Date.now()
    const cached = this.hostDetectCache.get(name)
    if (!force && cached && now - cached.at < McpConnectorManager.HOST_PROBE_TTL_MS) {
      return hostRunning ? { installed: true, hostPath: cached.hostPath } : cached
    }
    // 宿主正在运行也照样探测安装路径：版本门槛要用 hostPath 判断，不能因为进程在跑就跳过
    const result = await this.probeHostInstalled(name, uninstallDirs)
    this.hostDetectCache.set(name, { at: Date.now(), ...result })
    return hostRunning ? { installed: true, hostPath: result.hostPath } : result
  }

  private async probeHostInstalled(
    name: string,
    uninstallDirs: string[]
  ): Promise<{ installed: boolean; hostPath?: string }> {
    if (name === 'computer-use') {
      return { installed: Boolean(this.findComputerUseExe()) }
    }

    const pf = process.env.ProgramFiles ?? 'C:\\Program Files'
    const pf86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
    const localAppData = process.env.LOCALAPPDATA ?? ''
    const appData = process.env.APPDATA ?? ''

    const hitOnDisk = (): string | null => {
      if (name === 'sketchup') {
        return (
          this.findExeInSubdirs(join(pf, 'SketchUp'), 'SketchUp', 'SketchUp.exe') ??
          this.findExeInSubdirs(join(pf, 'Trimble'), 'SketchUp', 'SketchUp.exe') ??
          this.findExeInSubdirs(join(pf86, 'SketchUp'), 'SketchUp', 'SketchUp.exe')
        )
      }
      if (name === 'multicad') {
        return (
          this.findExeInSubdirs(join(pf, 'Autodesk'), 'AutoCAD', 'acad.exe') ??
          this.findExeInSubdirs(join(pf, 'ZWSOFT'), 'ZWCAD', 'ZWCAD.exe') ??
          this.findExeInSubdirs(join(pf, 'Gstarsoft'), 'GstarCAD', 'gcad.exe') ??
          this.findExeInSubdirs(join(pf, 'Bricsys'), 'BricsCAD', 'bricscad.exe')
        )
      }
      if (name === 'revit') {
        return (
          this.findExeInSubdirs(join(pf, 'Autodesk'), 'Revit', 'Revit.exe') ??
          this.findExeInSubdirs(join(pf86, 'Autodesk'), 'Revit', 'Revit.exe')
        )
      }
      if (name === 'blender') {
        return (
          this.findExeInSubdirs(join(pf, 'Blender Foundation'), 'Blender', 'blender.exe') ??
          this.findExeInSubdirs(join(localAppData, 'Programs', 'Blender Foundation'), 'Blender', 'blender.exe')
        )
      }
      if (name === '3dsmax') {
        return this.findExeInSubdirs(join(pf, 'Autodesk'), '3ds Max', '3dsmax.exe')
      }
      if (name === 'rhino') {
        return (
          this.findExeInSubdirs(pf, 'Rhino', join('System', 'Rhino.exe')) ??
          this.findRhinoYakExe()
        )
      }
      if (name === 'photoshop') {
        return this.findExeInSubdirs(join(pf, 'Adobe'), 'Adobe Photoshop', 'Photoshop.exe')
      }
      if (name === 'indesign') {
        return this.findExeInSubdirs(join(pf, 'Adobe'), 'Adobe InDesign', 'InDesign.exe')
      }
      if (name === 'illustrator') {
        return (
          this.findExeInSubdirs(
            join(pf, 'Adobe'),
            'Adobe Illustrator',
            join('Support Files', 'Contents', 'Windows', 'Illustrator.exe')
          ) ?? this.findExeInSubdirs(join(pf, 'Adobe'), 'Adobe Illustrator', 'Illustrator.exe')
        )
      }
      return null
    }

    const diskPath = hitOnDisk()
    if (diskPath) return { installed: true, hostPath: diskPath }

    const exes = HOST_PROCESS_NAMES[name] ?? []
    for (const dir of uninstallDirs) {
      for (const exe of exes) {
        const direct = join(dir, exe)
        if (existsSync(direct)) return { installed: true, hostPath: direct }
        if (name === 'rhino') {
          const sysRhino = join(dir, 'System', exe)
          if (existsSync(sysRhino)) return { installed: true, hostPath: sysRhino }
        }
        if (name === 'illustrator') {
          const winIllustrator = join(dir, 'Support Files', 'Contents', 'Windows', exe)
          if (existsSync(winIllustrator)) return { installed: true, hostPath: winIllustrator }
        }
      }
    }

    for (const exe of exes) {
      const regPath = await this.queryAppPathFromRegistry(exe)
      if (regPath) return { installed: true, hostPath: regPath }
    }

    // 兜底：部分绿色版/非标准安装目录可能只在 %APPDATA% 留有插件目录（如 SketchUp/Blender）
    if (name === 'blender' && this.getBlenderAddonDirs().length > 0) {
      return { installed: true, hostPath: join(appData, 'Blender Foundation', 'Blender') }
    }
    return { installed: false }
  }

  async listConnectors(force = false): Promise<McpConnectorInfo[]> {
    const prefs = this.loadUserPrefs()
    const manifest = this.loadManifestServers()
    const [runningSet, uninstallDirs] = await Promise.all([
      this.queryRunningProcesses(force),
      this.queryUninstallInstallLocations(force)
    ])
    const orderedKeys = [
      'sketchup',
      'multicad',
      'revit',
      'blender',
      '3dsmax',
      'rhino',
      'photoshop',
      'indesign',
      'illustrator',
      'computer-use'
    ]

    return await Promise.all(
      orderedKeys.map(async (name) => {
        const label = MCP_CONNECTOR_LABELS[name] ?? name
        const requirement = MCP_CONNECTOR_REQUIREMENTS[name] ?? ''
        const spec = this.resolveServerSpec(name)
        const raw = manifest[name]
        const available = Boolean(spec)
        const pluginState = this.checkPluginInstalled(name)

        const hostExes = HOST_PROCESS_NAMES[name] ?? []
        const hostRunning =
          hostExes.length === 0 ? available : hostExes.some((exe) => runningSet.has(exe.toLowerCase()))
        const hostDetect = await this.detectHostInstalled(name, hostRunning, uninstallDirs, force)
        const hostInstalled = hostDetect.installed
        const hostVersion = hostInstalled ? parseHostVersion(name, hostDetect.hostPath) : null
        const minVersion = HOST_MIN_VERSION[name]
        const hostOutdated = Boolean(hostVersion && minVersion && hostVersion.value < minVersion.value)

        const enabled = prefs[name] ?? false
        let statusText = '连接器未就绪'
        if (hostExes.length === 0) {
          statusText = available ? '桌面无障碍驱动已就绪' : '桌面驱动未就绪'
        } else if (!hostInstalled) {
          statusText = `本机未安装 ${label}${requirement ? `（${requirement}）` : ''}`
        } else if (hostOutdated && hostVersion && minVersion) {
          statusText = `已安装 ${label} ${hostVersion.label}，低于支持的 ${minVersion.label}，请升级后使用`
        } else if (!available) {
          statusText =
            name === 'rhino'
              ? `已安装 ${label}，未安装 Rhino-MCP-Platform 插件（可点右侧安装）`
              : `已安装 ${label}，连接器服务包未就绪`
        } else if (!pluginState.installed) {
          statusText = pluginState.canInstall
            ? `已安装 ${label}，宿主插件未安装（可点右侧一键安装）`
            : `已安装 ${label}，请在宿主软件中安装或启用 MCP 插件`
        } else if (hostRunning) {
          statusText = `已安装 · ${label} 正在运行`
        } else {
          statusText = `已安装 ${label}（未启动，调用时自动连接或拉起）`
        }

        return {
          name,
          label,
          requirement,
          description: raw?.description ?? `${label} 本地建模与设计软件连接器`,
          enabled: hostInstalled && !hostOutdated && available && enabled,
          available,
          hostInstalled,
          hostPath: hostDetect.hostPath,
          ...(hostVersion ? { hostVersion: hostVersion.label } : {}),
          hostOutdated,
          ...(minVersion ? { hostMinVersion: minVersion.label } : {}),
          hostRunning,
          canInstallPlugin: hostInstalled && !hostOutdated && pluginState.canInstall,
          pluginInstalled: pluginState.installed,
          ...(name === 'sketchup'
            ? { pluginTargetDir: this.getSketchUpPluginDirs()[0] }
            : name === 'blender'
              ? { pluginTargetDir: this.getBlenderAddonDirs()[0] }
              : name === '3dsmax'
                ? { pluginTargetDir: this.get3dsMaxPluginTarget() ?? undefined }
                : {}),
          packageVersion: this.readPackageVersion(name),
          statusText
        }
      })
    )
  }

  async setEnabled(name: string, enabled: boolean): Promise<McpConnectorInfo[]> {
    const prefs = this.loadUserPrefs()
    prefs[name] = enabled
    this.saveUserPrefs(prefs)
    return this.listConnectors()
  }

  getEnabledSpecs(): RuntimeMcpServerSpec[] {
    const prefs = this.loadUserPrefs()
    const specs: RuntimeMcpServerSpec[] = []
    for (const [name, on] of Object.entries(prefs)) {
      if (!on) continue
      const spec = this.resolveServerSpec(name)
      if (spec) specs.push(spec)
    }
    return specs
  }

  async getEnabledSpecsWithHostState(): Promise<RuntimeMcpServerSpec[]> {
    const prefs = this.loadUserPrefs()
    const [runningSet, uninstallDirs] = await Promise.all([
      this.queryRunningProcesses(),
      this.queryUninstallInstallLocations()
    ])
    const specs: RuntimeMcpServerSpec[] = []
    for (const [name, on] of Object.entries(prefs)) {
      if (!on) continue
      const spec = this.resolveServerSpec(name)
      if (!spec) continue
      const label = MCP_CONNECTOR_LABELS[name] ?? name
      const pluginState = this.checkPluginInstalled(name)
      const hostExes = HOST_PROCESS_NAMES[name] ?? []
      const hostRunning =
        hostExes.length === 0 ? true : hostExes.some((exe) => runningSet.has(exe.toLowerCase()))
      // 与界面 enabled 口径一致：宿主软件没装就不注入，避免「界面显示关闭、运行时仍在用」
      const hostDetect = await this.detectHostInstalled(name, hostRunning, uninstallDirs)
      if (!hostDetect.installed) continue
      // 宿主版本过低同样保持关闭，避免对着不兼容的软件反复连接失败
      const hostVersion = parseHostVersion(name, hostDetect.hostPath)
      const minVersion = HOST_MIN_VERSION[name]
      if (hostVersion && minVersion && hostVersion.value < minVersion.value) continue

      let hostState: RuntimeMcpServerSpec['hostState']
      if (!pluginState.installed) {
        hostState = {
          state: 'plugin-missing',
          hostRunning,
          pluginInstalled: false,
          reason: `${label} 宿主插件未安装或未启用`
        }
      } else if (!hostRunning) {
        hostState = {
          state: 'host-not-running',
          hostRunning: false,
          pluginInstalled: true,
          reason: `${label} 宿主软件尚未启动`
        }
      } else {
        hostState = {
          state: 'ready',
          hostRunning: true,
          pluginInstalled: true
        }
      }

      specs.push({ ...spec, hostState })
    }
    return specs
  }
}
