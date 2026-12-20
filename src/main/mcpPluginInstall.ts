import { execFile } from 'node:child_process'
import { buildChildEnv } from '@shared/childEnv'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { MCP_CONNECTOR_LABELS } from '@shared/mcp'
import {
  findRhinoYakExe,
  get3dsMaxPluginTarget,
  getBlenderAddonDirs,
  getSketchUpPluginDirs
} from './mcpHostPaths'

/** 对齐原版 main/index.js 宿主插件铺设逻辑：一键将 Blender / 3dsMax / Rhino 插件装入宿主目录 */
export async function installMcpPlugin(
  name: string,
  localMcpRoot: string | null
): Promise<{ ok: boolean; message: string }> {
  try {
    if (name === 'blender') {
      if (!localMcpRoot) return { ok: false, message: '缺少内置 blender 连接器文件' }
      const src = join(localMcpRoot, 'blender', 'lib', 'blender_mcp', 'bundled', 'addon.py')
      if (!existsSync(src)) return { ok: false, message: '未找到 blender_mcp 插件源码 addon.py' }
      const dirs = getBlenderAddonDirs()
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
      if (!localMcpRoot) return { ok: false, message: '缺少内置 3dsmax 连接器文件' }
      const srcDir = join(localMcpRoot, '3dsmax', 'lib', 'maxmcp', 'bundle')
      if (!existsSync(srcDir)) return { ok: false, message: '未找到 3dsmax 插件 bundle 目录' }
      const targetDir = get3dsMaxPluginTarget()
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
      const yak = findRhinoYakExe()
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
          { cwd: dirname(yak), timeout: 120000, windowsHide: true, env: buildChildEnv(process.env) },
          (err, _out, stderr) => {
            if (err) rej(new Error(String(stderr || err.message)))
            else res()
          }
        )
      })
      return { ok: true, message: '已通过 Rhino Yak 安装 Rhino-MCP-Platform 插件。' }
    }

    if (name === 'sketchup') {
      if (!localMcpRoot) return { ok: false, message: '缺少内置 sketchup 连接器文件' }
      const srcDir = join(localMcpRoot, 'sketchup', 'extension')
      const srcMain = join(srcDir, 'su_mcp.rb')
      if (!existsSync(srcMain)) {
        const targets = getSketchUpPluginDirs()
        const hint = targets[0] ? `目标目录：${targets[0]}` : '尚未检测到 SketchUp 插件目录'
        return {
          ok: false,
          message: `内置 SketchUp 扩展包缺失。请把上游 su_mcp.rb（及 su_mcp/ 目录）放入 ${srcDir}，或在 SketchUp「扩展程序管理器」中手动安装 .rbz。${hint}`
        }
      }
      const dirs = getSketchUpPluginDirs()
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
