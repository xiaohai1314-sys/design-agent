import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

export type DiagnosticKind = 'tool-error' | 'invalid-args' | 'unknown-tool' | 'turn-error'

export interface ToolTraceEntry {
  at: string
  tool: string
  ok: boolean
  note?: string
}

export interface ErrorDiagnostic {
  schema: 'design-agent/diagnostics@1'
  at: string
  kind: DiagnosticKind
  code: string
  title: string
  hint: string
  tool?: string
  args?: Record<string, unknown>
  message: string
  /** 出错前最后几步工具调用，用来看「它是走到哪一步挂的」 */
  recent: ToolTraceEntry[]
}

interface Rule {
  code: string
  title: string
  hint: string
  test: RegExp
}

// 顺序即优先级：越具体的越靠前，宽泛的 ENOENT 必须排在 Python / 脚本缺失之后
const RULES: Rule[] = [
  {
    code: 'PYTHON_MISSING',
    title: '找不到 Python 运行环境',
    hint: '技能脚本依赖随包 Python（安装目录 resources/runtime/python）。若报找不到，先确认安装包完整、安全软件没有隔离 resources/runtime（隔离时重装并加白名单）。错误卡片上的「查看诊断」可看到运行环境检测结果。不要改用别的语言重写脚本绕过。',
    test: /python.*(?:ENOENT|not found|不是内部或外部命令|was not found)|(?:ENOENT|spawn).*python/i
  },
  {
    code: 'SKILL_SCRIPT_MISSING',
    title: '技能脚本文件缺失',
    hint: '技能目录里没有这个脚本，多半是技能热更新时被覆盖或误删。让用户到右侧工作台「技能」页签点「检查更新」（云下载图标）从远端恢复，或检查 userData/skills-overlay 下有没有残缺目录；随包技能缺失需重装安装包恢复。',
    test: /ENOENT.*\.(?:py|rb)|找不到.*脚本|no such file.*scripts?[\\/]/i
  },
  {
    code: 'CAD_TANGENT_OBJECTS',
    title: '图纸含天正私有对象',
    hint: '天正的墙、门窗、标高是私有对象，转换时会被丢弃——这是读取缺失，不是图纸没有这些内容。让用户在天正里用「图形导出」另存为 T3 版普通 DWG（不是仅另存低版本）再解析。不要据此下结论或开始建模。',
    test: /天正|Tangent/i
  },
  {
    code: 'CAD_NO_WALL_LAYER',
    title: '没识别到墙体图层',
    hint: '先跑 cad.py info 看图层清单和警告，再用 --wall-layer 指定。中文施工图常用缩写图层（QT 墙体、MC 门窗），按名称自动识别命中不了，列完图层按实际指定更稳。',
    test: /没有识别到墙体图层|未识别到墙体|no wall layer/i
  },
  {
    code: 'CAD_COVERAGE_GAP',
    title: '图层覆盖有缺口',
    hint: '有图层没进模型：coverage_gaps 是「映射了但产出 0 个对象」，unmapped_suspect 是「图元多但没映射」。把漏的层补进对应的 --*-layer 重新提取；确认不该用的层写进 layer_exclusions。不要把 UNMAPPED_SUSPECT 当噪音跳过。',
    test: /COVERAGE_GAP|UNMAPPED_SUSPECT|图层覆盖缺口|疑似遗漏图层/i
  },
  {
    code: 'CAD_RENDER_DEGRADED',
    title: '出图有实体没画出来',
    hint: 'CAD_RENDER_DEGRADED 表示较多实体渲染失败，不能单凭这张图判断某样东西「不存在」。缩小 --frame / --bbox 范围重出，或加 --all-layers 排除图层关闭的影响。',
    test: /CAD_RENDER_DEGRADED|渲染降级/i
  },
  {
    code: 'MCP_UNAVAILABLE',
    title: '连接器未启动或握手失败',
    hint: '对应的 CAD / SketchUp / Blender / 3ds Max 没打开，或 MCP 插件没连上。让用户在「连接器」里启动对应软件并重连；不要在脚本里改路径绕过连接器。',
    test: /ECONNREFUSED|ECONNRESET|连接被拒绝|MCP.*(?:未启动|连接失败|握手)|handshake.*fail|transport.*closed/i
  },
  {
    code: 'PERMISSION_DENIED',
    title: '文件被占用或没有权限',
    hint: '目标文件可能正在 CAD / Excel / WPS / Word 里开着，或落在受保护目录。让用户关掉占用的程序，或换一个输出目录再试。',
    test: /EACCES|EPERM|permission denied|拒绝访问|没有权限|无法访问.*文件/i
  },
  {
    code: 'DISK_FULL',
    title: '磁盘空间不足',
    hint: '输出盘写满了。让用户清理磁盘或换一个输出目录；大图纸解析和模型导出都会写临时文件。',
    test: /ENOSPC|no space left|磁盘空间不足|空间不足/i
  },
  {
    code: 'TIMEOUT',
    title: '操作超时',
    hint: '大图纸首次解析要遍历整张图，可能要几十秒；再跑一次通常走缓存就快了。反复超时就缩小 --frame 范围，或把长任务拆成几步。',
    test: /ETIMEDOUT|timed?\s*out|timeout|超时/i
  },
  {
    code: 'MODEL_AUTH',
    title: '模型接口鉴权失败',
    hint: 'API Key 或 Base URL 不对。让用户在「设置 → 模型」里核对，不要把 Key 贴进对话或写进文件。',
    test: /\b(?:401|403)\b|unauthorized|invalid.*api.?key|authentication.*fail|鉴权失败/i
  },
  {
    code: 'MODEL_RATE_LIMIT',
    title: '模型接口限流',
    hint: '请求太密集或额度用尽。等一会儿重试；批量任务要分批跑，不要并发硬怼。',
    test: /\b429\b|rate.?limit|too many requests|quota exceeded|限流/i
  },
  {
    code: 'CONTEXT_OVERFLOW',
    title: '上下文超出窗口',
    hint: '这一轮读进来的内容太多。先压缩历史再继续；不要一次性把整个大文件读进上下文，改用 grep / 分段读。',
    test: /context.*(?:length|window|limit)|maximum context|too many tokens|token limit/i
  },
  {
    code: 'JSON_PARSE_ERROR',
    title: 'JSON 参数或返回值不合法',
    hint: '检查引号、逗号和转义：Windows 路径里的反斜杠要写成 \\\\。返回体不完整时多半是命令输出被截断，改用 --out 写文件再读。',
    test: /unexpected token|unexpected end of (?:json|input)|JSON.*(?:parse|解析).*失败|not valid JSON/i
  },
  {
    code: 'COMMAND_NOT_FOUND',
    title: '命令不存在',
    hint: '系统里没有这个可执行文件，或不在 PATH 上。先确认软件装没装、装在哪，用绝对路径调用；不要假设它在 PATH 里。',
    test: /不是内部或外部命令|command not found|is not recognized as/i
  },
  {
    code: 'FILE_NOT_FOUND',
    title: '路径不存在',
    hint: '先 ls 确认目录和文件名，注意工作区之外的路径要用绝对路径。文件名里的中文和空格不要漏引号。',
    test: /ENOENT|no such file|系统找不到指定的路径|找不到文件|cannot find the path/i
  }
]

const FALLBACK: Omit<Rule, 'test'> = {
  code: 'UNKNOWN',
  title: '未归类的执行错误',
  hint: '看 message 里的原始报错定位；能复现的话把上一条成功调用的参数对照一遍，通常是某一步的输入和上一步的产出对不上。'
}

export function classifyError(message: string): Omit<Rule, 'test'> {
  for (const rule of RULES) {
    if (rule.test.test(message)) {
      return { code: rule.code, title: rule.title, hint: rule.hint }
    }
  }
  return FALLBACK
}

/** 拼在工具报错后面直接交给模型，模型当轮就能照着改，不用再查文件 */
export function formatDiagnosticHint(d: { code: string; title: string; hint: string }): string {
  return `\n\n[诊断 ${d.code}] ${d.title}\n处理建议：${d.hint}`
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…（已截断）` : text
}

const SECRET_KEY_RE = /key|token|secret|password|authorization|cookie|credential/i

/** 参数里可能带 API Key 或令牌，落盘前按字段名抹掉 */
function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[过深已省略]'
  if (typeof value === 'string') return truncate(value, 500)
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => sanitizeValue(v, depth + 1))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_RE.test(k) ? '***' : sanitizeValue(v, depth + 1)
    }
    return out
  }
  return String(value)
}

export function sanitizeArgs(args: Record<string, unknown>): Record<string, unknown> {
  return sanitizeValue(args) as Record<string, unknown>
}

const MAX_RECENT = 12
const MAX_HISTORY_LINES = 200
/** 历史文件超过 2MB 时只读尾部 1MB：超大日志不再整个读进内存 */
const HISTORY_TAIL_BYTES = 1024 * 1024

export function diagnosticsDir(rootDir: string): string {
  return join(rootDir, '.design-agent', 'diagnostics')
}

function trimHistory(historyPath: string): void {
  try {
    const size = statSync(historyPath).size
    let text: string
    if (size > 2 * 1024 * 1024) {
      const fd = openSync(historyPath, 'r')
      try {
        const start = size - HISTORY_TAIL_BYTES
        const buf = Buffer.alloc(HISTORY_TAIL_BYTES)
        readSync(fd, buf, 0, HISTORY_TAIL_BYTES, start)
        text = buf.toString('utf8')
        // 丢掉首行：尾部截断处可能不是行首
        const nl = text.indexOf('\n')
        if (nl >= 0) text = text.slice(nl + 1)
      } finally {
        closeSync(fd)
      }
    } else {
      text = readFileSync(historyPath, 'utf8')
    }
    const lines = text.split('\n').filter((l) => l.trim())
    if (size <= 2 * 1024 * 1024 && lines.length <= MAX_HISTORY_LINES) return
    writeFileSync(historyPath, `${lines.slice(-MAX_HISTORY_LINES).join('\n')}\n`, 'utf8')
  } catch {
    // 历史裁剪失败不影响主流程
  }
}

export class DiagnosticRecorder {
  private readonly recent: ToolTraceEntry[] = []

  constructor(private readonly rootDir?: string) {}

  note(tool: string, ok: boolean, note?: string): void {
    this.recent.push({
      at: new Date().toISOString(),
      tool,
      ok,
      ...(note ? { note: truncate(note, 200) } : {})
    })
    if (this.recent.length > MAX_RECENT) this.recent.splice(0, this.recent.length - MAX_RECENT)
  }

  record(input: {
    kind: DiagnosticKind
    tool?: string
    args?: Record<string, unknown>
    message: string
  }): ErrorDiagnostic {
    const cls = classifyError(input.message)
    const diag: ErrorDiagnostic = {
      schema: 'design-agent/diagnostics@1',
      at: new Date().toISOString(),
      kind: input.kind,
      code: cls.code,
      title: cls.title,
      hint: cls.hint,
      ...(input.tool ? { tool: input.tool } : {}),
      ...(input.args ? { args: sanitizeArgs(input.args) } : {}),
      message: truncate(input.message, 4000),
      recent: this.recent.slice()
    }
    this.persist(diag)
    return diag
  }

  private persist(diag: ErrorDiagnostic): void {
    if (!this.rootDir) return
    try {
      const dir = diagnosticsDir(this.rootDir)
      mkdirSync(dir, { recursive: true })
      const lastPath = join(dir, 'last-error.json')
      const tmpPath = `${lastPath}.tmp`
      writeFileSync(tmpPath, `${JSON.stringify(diag, null, 2)}\n`, 'utf8')
      renameSync(tmpPath, lastPath)
      const historyPath = join(dir, 'errors.jsonl')
      appendFileSync(historyPath, `${JSON.stringify(diag)}\n`, 'utf8')
      trimHistory(historyPath)
    } catch {
      // 诊断落盘失败不能影响工具本身的报错
    }
  }
}

/** 一轮成功跑完后清掉「当前错误」，errors.jsonl 里的历史保留 */
export function clearLastError(rootDir?: string): void {
  if (!rootDir) return
  try {
    const lastPath = join(diagnosticsDir(rootDir), 'last-error.json')
    if (existsSync(lastPath)) rmSync(lastPath, { force: true })
  } catch {
    // 清理失败无所谓
  }
}
