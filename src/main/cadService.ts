import { execFile } from 'node:child_process'
import { buildChildEnv } from '@shared/childEnv'
import { createHash } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync
} from 'node:fs'
import { dirname, extname, join } from 'node:path'
import type { CadPreviewResult } from '@shared/ipc'
import { decodeDxfBuffer, localXrefResolver, parseDxfPreview } from './cadParse'
import { getComputePool, WorkerUnavailableError } from './computePool'

/** CAD 预览：DWG→DXF 转换与缓存留在主进程，DXF 解析下沉到 compute worker */
export class CadPreviewService {
  /** 同一图纸的并发转换共用一次执行，避免多个 dwg2dxf 进程同写一个输出文件 */
  private readonly inflight = new Map<string, Promise<string>>()

  constructor(
    private readonly cacheDir: string,
    private readonly skillsRoot: string,
    private readonly pythonExe: string = 'python'
  ) {
    mkdirSync(this.cacheDir, { recursive: true })
  }

  private findDwgConverter(): string | null {
    const winBin = join(this.skillsRoot, 'cad', 'vendor', 'win64', 'dwg2dxf.exe')
    if (existsSync(winBin)) return winBin
    return null
  }

  /**
   * DXF 缓存完整性：只查 size>128 会把转换中途崩溃留下的残缺文件永久当有效缓存。
   * DXF 以 EOF 段结尾（AcDbEntity 规范），残文件没有——校验尾部再命中。
   */
  private isValidDxfCache(path: string): boolean {
    let fd: number | null = null
    try {
      const st = statSync(path)
      if (st.size <= 128) return false
      // 只读尾部 64 字节判断 EOF（不能整读：DWG 转换出的 DXF 动辄几百 MB）
      fd = openSync(path, 'r')
      const len = Math.min(64, st.size)
      const buf = Buffer.alloc(len)
      readSync(fd, buf, 0, len, st.size - len)
      return /\bEOF\b\s*$/.test(buf.toString('latin1'))
    } catch {
      return false
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd)
        } catch {
          // ignore
        }
      }
    }
  }

  private async ensureDxfFile(filePath: string): Promise<string> {
    const ext = extname(filePath).toLowerCase()
    if (ext === '.dxf') return filePath
    if (ext !== '.dwg') throw new Error(`不支持的 CAD 后缀：${ext}`)

    const st = statSync(filePath)
    const key = createHash('sha256')
      .update(`${filePath}:${st.size}:${Math.floor(st.mtimeMs)}`)
      .digest('hex')
      .slice(0, 20)
    const cachedDxf = join(this.cacheDir, `${key}.dxf`)
    if (existsSync(cachedDxf) && this.isValidDxfCache(cachedDxf)) {
      return cachedDxf
    }

    // 并发请求（快速切换预览 / 重复点击）共用同一次转换
    const running = this.inflight.get(key)
    if (running) return running
    const task = this.convertDwg(filePath, key, cachedDxf).finally(() => {
      this.inflight.delete(key)
    })
    this.inflight.set(key, task)
    return task
  }

  private async convertDwg(filePath: string, key: string, cachedDxf: string): Promise<string> {
    // 残缺缓存：清掉再重转，否则转换器 -y 覆盖前异常退出时会一直命中坏文件
    if (existsSync(cachedDxf)) {
      try {
        unlinkSync(cachedDxf)
      } catch {
        // 清理失败不阻断，转换器 -y 会覆盖
      }
    }

    // Windows 下 dwg2dxf 对非 ASCII（中文）路径支持不稳：先中转成缓存目录内的 ASCII 临时文件
    let sourcePath = filePath
    let tempSource: string | null = null
    if (process.platform === 'win32' && /[^\x20-\x7E]/.test(filePath)) {
      tempSource = join(this.cacheDir, `${key}.src.dwg`)
      copyFileSync(filePath, tempSource)
      sourcePath = tempSource
    }

    // 原子写：先输出到同目录临时 .dxf，校验通过再 rename 成正式缓存，
    // 转换中途崩溃只会留下临时文件，不会被当作有效缓存命中
    const tmpDxf = join(this.cacheDir, `${key}.tmp.dxf`)
    const errors: string[] = []
    try {
      const converter = this.findDwgConverter()
      if (converter) {
        try {
          await this.runConverter(converter, sourcePath, tmpDxf)
          renameSync(tmpDxf, cachedDxf)
          return cachedDxf
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err))
          this.removeQuietly(tmpDxf)
        }
      } else {
        errors.push('未找到 dwg2dxf.exe')
      }

      // 与技能脚本同源的兜底：cad_core.convert_dwg 依次尝试 Windows DLL 与 LibreDWG WASM，
      // 覆盖 dwg2dxf 对中文路径 / 新版 DWG 失败的情况（脚本侧早已具备，预览侧此前未接）
      try {
        await this.runPythonConverter(sourcePath, tmpDxf)
        renameSync(tmpDxf, cachedDxf)
        return cachedDxf
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err))
      }
      throw new Error(`DWG 转换失败：${errors.join('；')}`)
    } finally {
      for (const p of [tmpDxf, tempSource]) {
        if (!p) continue
        this.removeQuietly(p)
      }
    }
  }

  private removeQuietly(path: string): void {
    try {
      if (existsSync(path)) unlinkSync(path)
    } catch {
      // ignore
    }
  }

  private runConverter(converter: string, sourcePath: string, tmpDxf: string): Promise<void> {
    return new Promise<void>((resolveConv, rejectConv) => {
      execFile(
        converter,
        ['-y', '-o', tmpDxf, sourcePath],
        { timeout: 60000, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: buildChildEnv(process.env) },
        (err, _stdout, stderr) => {
          if (this.isValidDxfCache(tmpDxf)) resolveConv()
          else rejectConv(new Error(`dwg2dxf：${err?.message || String(stderr).slice(-200)}`))
        }
      )
    })
  }

  private runPythonConverter(sourcePath: string, tmpDxf: string): Promise<void> {
    const scriptsDir = join(this.skillsRoot, 'cad', 'scripts')
    const script = [
      'import sys',
      'sys.path.insert(0, sys.argv[1])',
      'from pathlib import Path',
      'import cad_core',
      'cad_core.convert_dwg(Path(sys.argv[2]), Path(sys.argv[3]))'
    ].join('\n')
    return new Promise<void>((resolveConv, rejectConv) => {
      execFile(
        this.pythonExe,
        ['-c', script, scriptsDir, sourcePath, tmpDxf],
        {
          timeout: 180000,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024,
          env: buildChildEnv(process.env, {
            PYTHONIOENCODING: 'utf-8',
            PYTHONUTF8: '1',
            // cad_core 的 WASM 回退通过 node 跑 dwg_to_dxf.mjs：打包环境没有独立 node，
            // 用 Electron 自带二进制以 ELECTRON_RUN_AS_NODE 方式执行
            ELECTRON_RUN_AS_NODE: '1',
            DESIGN_AGENT_NODE: process.execPath
          })
        },
        (err, _stdout, stderr) => {
          if (this.isValidDxfCache(tmpDxf)) resolveConv()
          else {
            const detail = String(stderr || '').trim().slice(-400)
            rejectConv(new Error(`LibreDWG 回退（DLL/WASM）：${detail || err?.message || '未产出完整 DXF'}`))
          }
        }
      )
    })
  }

  async prepare(filePath: string, allowedRoots: string[] = []): Promise<CadPreviewResult> {
    try {
      if (!existsSync(filePath)) {
        return { ok: false, error: '图纸文件不存在' }
      }
      const dxfPath = await this.ensureDxfFile(filePath)
      try {
        // 解析下沉到 worker：主线程不再执行 DXF 词法与 65k 图元展开这类 CPU 密集任务
        return await getComputePool().parseDxf(dxfPath, allowedRoots)
      } catch (err) {
        // 只有 worker 根本拉不起来才回退主进程；坏图报错原样上抛，不在主线程重跑一遍
        if (!(err instanceof WorkerUnavailableError)) throw err
        const readXref = (abs: string): string | null => {
          try {
            return decodeDxfBuffer(readFileSync(abs))
          } catch {
            return null
          }
        }
        return parseDxfPreview(decodeDxfBuffer(readFileSync(dxfPath)), {
          resolveXref: localXrefResolver(dirname(dxfPath), readXref, allowedRoots)
        })
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
}
