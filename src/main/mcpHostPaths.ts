import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

  /** 对齐原版 agent-runtime npt()：探测本机 Rhino Yak 包里的 rhino-mcp-router.exe */
export function findRhinoRouterExe(): string | null {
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

export function getBlenderAddonDirs(): string[] {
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

export function get3dsMaxPluginTarget(): string | null {
  const appData = process.env.APPDATA ?? ''
  if (!appData) return null
  return join(appData, 'Autodesk', 'ApplicationPlugins', '3dsmax-mcp')
}

export function findRhinoYakExe(): string | null {
  const candidates = [
    join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Rhino 8', 'System', 'yak.exe'),
    join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Rhino 9 WIP', 'System', 'yak.exe')
  ]
  return candidates.find((p) => existsSync(p)) ?? null
}

  /** SketchUp 各年份版本的插件目录（%APPDATA%\SketchUp\SketchUp 20xx\SketchUp\Plugins），按版本号降序 */
export function getSketchUpPluginDirs(): string[] {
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

export function decodeWinOutput(buf: Buffer | string): string[] {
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

export function findExeInSubdirs(baseDir: string, prefix: string, relativeExe: string): string | null {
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
