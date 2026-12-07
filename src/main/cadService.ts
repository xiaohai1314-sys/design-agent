import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, unlinkSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { CadPreviewResult } from '@shared/ipc'
import { decodeDxfBuffer, parseDxfPreview } from './cadParse'
import { getComputePool, WorkerUnavailableError } from './computePool'

/** CAD 预览：DWG→DXF 转换与缓存留在主进程，DXF 解析下沉到 compute worker */
export class CadPreviewService {
  constructor(
    private readonly cacheDir: string,
    private readonly skillsRoot: string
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
    // 残缺缓存：清掉再重转，否则转换器 -y 覆盖前异常退出时会一直命中坏文件
    if (existsSync(cachedDxf)) {
      try {
        unlinkSync(cachedDxf)
      } catch {
        // 清理失败不阻断，转换器 -y 会覆盖
      }
    }

    const converter = this.findDwgConverter()
    if (!converter) {
      throw new Error('缺少 LibreDWG 转换组件（dwg2dxf.exe），无法转换 DWG 图纸')
    }

    await new Promise<void>((resolveConv, rejectConv) => {
      execFile(
        converter,
        ['-y', '-o', cachedDxf, filePath],
        { timeout: 60000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
        (err, _stdout, stderr) => {
          if (this.isValidDxfCache(cachedDxf)) {
            resolveConv()
          } else {
            // 残缺产物一并清掉，下次进来自动重转
            try {
              if (existsSync(cachedDxf)) unlinkSync(cachedDxf)
            } catch {
              // ignore
            }
            rejectConv(new Error(`DWG 转换失败：${err?.message || String(stderr).slice(-200)}`))
          }
        }
      )
    })

    return cachedDxf
  }

  async prepare(filePath: string): Promise<CadPreviewResult> {
    try {
      if (!existsSync(filePath)) {
        return { ok: false, error: '图纸文件不存在' }
      }
      const dxfPath = await this.ensureDxfFile(filePath)
      try {
        // 解析下沉到 worker：主线程不再执行 DXF 词法与 65k 图元展开这类 CPU 密集任务
        return await getComputePool().parseDxf(dxfPath)
      } catch (err) {
        // 只有 worker 根本拉不起来才回退主进程；坏图报错原样上抛，不在主线程重跑一遍
        if (!(err instanceof WorkerUnavailableError)) throw err
        return parseDxfPreview(decodeDxfBuffer(readFileSync(dxfPath)))
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
}
