/**
 * 子进程环境隔离与敏感信息脱敏（主进程 / runtime / 工具共用，纯函数可单测）。
 *
 * - buildChildEnv：给 Python / 转换器 / shell / MCP 等子进程构造环境变量时剥离密钥类变量，
 *   避免模型 API Key、GitHub Token 等被任意子进程或第三方工具读取；
 * - redactSecrets / redactData：日志、runtime 管道、命令错误输出统一脱敏后再落盘或展示。
 */

const SECRET_ENV_NAME_RE =
  /(^|_)(API_?KEY|ACCESS_?KEY|SECRET_?KEY|PRIVATE_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?|AUTHORIZATION)(_|$)/i
const SECRET_ENV_SUFFIX_RE = /_(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)$/i

/** 变量名是否看起来像密钥（只按名称判断，不读取值） */
export function isSecretEnvName(name: string): boolean {
  return SECRET_ENV_NAME_RE.test(name) || SECRET_ENV_SUFFIX_RE.test(name)
}

/**
 * 构造子进程环境变量：继承非敏感变量 + 显式 extra 覆盖。
 * NODE_OPTIONS 一律剥离（可被用于向 Node 子进程注入 --require 代码）；
 * 显式通过 extra 传入的键（如连接器自身的 spec.env）不受密钥名过滤影响。
 */
export function buildChildEnv(
  base: NodeJS.ProcessEnv = process.env,
  extra: Record<string, string | undefined> = {}
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(base)) {
    if (typeof v !== 'string') continue
    if (k.toUpperCase() === 'NODE_OPTIONS') continue
    if (isSecretEnvName(k)) continue
    out[k] = v
  }
  for (const [k, v] of Object.entries(extra)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

/** 收集当前环境里的密钥值（用于日志脱敏；过短的值不参与，避免误伤普通文本） */
export function collectSecretValues(
  env: NodeJS.ProcessEnv = process.env,
  extraSecrets: string[] = []
): string[] {
  const values = new Set<string>()
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string' && isSecretEnvName(k) && v.trim().length >= 8) {
      values.add(v.trim())
    }
  }
  for (const s of extraSecrets) {
    if (typeof s === 'string' && s.trim().length >= 8) values.add(s.trim())
  }
  // 长的先替换，避免短密钥是长密钥子串时留下残片
  return [...values].sort((a, b) => b.length - a.length)
}

export interface RedactOptions {
  /** 额外需要脱敏的明文（例如当前模型 profile 的 apiKey） */
  secrets?: string[]
  env?: NodeJS.ProcessEnv
}

const REDACTED = '••••••••'

/**
 * 文本脱敏：先替换已知密钥明文，再按常见凭据格式兜底。
 * 对普通文本保持原样，可重复调用（幂等）。
 */
export function redactSecrets(text: string, opts: RedactOptions = {}): string {
  if (!text) return text
  let out = text
  const secrets = collectSecretValues(opts.env ?? process.env, opts.secrets ?? [])
  for (const secret of secrets) {
    if (out.includes(secret)) out = out.split(secret).join(REDACTED)
  }
  // URL 中的 user:pass@ 凭据
  out = out.replace(/(\bhttps?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, `$1$2:${REDACTED}@`)
  // Authorization / Bearer 头
  out = out.replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, `$1${REDACTED}`)
  out = out.replace(
    /((?:authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|secret|token)["']?\s*[:=]\s*["']?)(?!••)([A-Za-z0-9._~+/=-]{8,})/gi,
    `$1${REDACTED}`
  )
  // 常见模型 Key 前缀
  out = out.replace(/\bsk-ant-[A-Za-z0-9_-]{8,}/g, `sk-ant-${REDACTED}`)
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}/g, `sk-${REDACTED}`)
  return out
}

/** 递归脱敏日志附带数据（字符串字段脱敏；限制深度，避免循环引用拖垮日志） */
export function redactData(value: unknown, opts: RedactOptions = {}, depth = 0): unknown {
  if (depth > 6) return '[嵌套过深]'
  if (typeof value === 'string') return redactSecrets(value, opts)
  if (Array.isArray(value)) return value.map((v) => redactData(v, opts, depth + 1))
  if (value instanceof Error) {
    return redactSecrets(value.message, opts)
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSecretEnvName(k) || /^apiKey$/i.test(k)) {
        out[k] = typeof v === 'string' && v ? REDACTED : v
      } else {
        out[k] = redactData(v, opts, depth + 1)
      }
    }
    return out
  }
  return value
}
