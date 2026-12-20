import { describe, expect, it } from 'vitest'
import {
  buildChildEnv,
  collectSecretValues,
  isSecretEnvName,
  redactData,
  redactSecrets
} from '../src/shared/childEnv'

describe('isSecretEnvName / buildChildEnv', () => {
  it('识别常见密钥类环境变量名', () => {
    for (const name of [
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'DEEPSEEK_API_KEY',
      'IMAGE_GEN_API_KEY',
      'GITHUB_TOKEN',
      'GH_TOKEN',
      'AWS_SECRET_ACCESS_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'DB_PASSWORD',
      'SERVICE_SECRET',
      'DESIGN_AGENT_SMOKE_KEY',
      'GOOGLE_APPLICATION_CREDENTIALS'
    ]) {
      expect(isSecretEnvName(name), name).toBe(true)
    }
  })

  it('不误伤普通环境变量', () => {
    for (const name of [
      'PATH',
      'HOME',
      'USERPROFILE',
      'PYTHONUTF8',
      'PYTHONIOENCODING',
      'ELECTRON_RUN_AS_NODE',
      'DESIGN_AGENT_SKILLS_ROOT',
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'NO_PROXY',
      'NODE_USE_ENV_PROXY',
      'SSH_AUTH_SOCK',
      'TEMP'
    ]) {
      expect(isSecretEnvName(name), name).toBe(false)
    }
  })

  it('构造子进程环境时剥离密钥与 NODE_OPTIONS，保留普通变量并应用 extra', () => {
    const base: NodeJS.ProcessEnv = {
      PATH: 'C:/bin',
      HOME: 'C:/Users/x',
      OPENAI_API_KEY: 'sk-openai-secret-123456',
      GITHUB_TOKEN: 'ghp_secret_token_123456',
      NODE_OPTIONS: '--require evil.js',
      node_options: '--inspect=9229',
      HTTP_PROXY: 'http://127.0.0.1:7890',
      PYTHONUTF8: '1'
    }
    const env = buildChildEnv(base, {
      PYTHONIOENCODING: 'utf-8',
      ELECTRON_RUN_AS_NODE: '1',
      // 显式传入的 extra 不受密钥名过滤（例如连接器自带配置）
      CUSTOM_TOKEN: 'explicit'
    })
    expect(env.PATH).toBe('C:/bin')
    expect(env.HOME).toBe('C:/Users/x')
    expect(env.PYTHONUTF8).toBe('1')
    expect(env.PYTHONIOENCODING).toBe('utf-8')
    expect(env.ELECTRON_RUN_AS_NODE).toBe('1')
    expect(env.HTTP_PROXY).toBe('http://127.0.0.1:7890')
    expect(env.CUSTOM_TOKEN).toBe('explicit')
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.GITHUB_TOKEN).toBeUndefined()
    expect(env.NODE_OPTIONS).toBeUndefined()
    expect(env.node_options).toBeUndefined()
  })
})

describe('redactSecrets / redactData', () => {
  it('替换环境变量中的密钥明文', () => {
    const env = { OPENAI_API_KEY: 'sk-proj-verysecretvalue12345', PATH: 'C:/bin' }
    expect(collectSecretValues(env)).toContain('sk-proj-verysecretvalue12345')
    const out = redactSecrets('调用失败 key=sk-proj-verysecretvalue12345 结束', { env })
    expect(out).not.toContain('sk-proj-verysecretvalue12345')
    expect(out).toContain('••••••••')
    expect(out).toContain('结束')
  })

  it('按常见凭据格式脱敏（Bearer / apiKey / URL 凭据 / sk- 前缀）', () => {
    expect(redactSecrets('Authorization: Bearer abcdef1234567890')).not.toContain('abcdef1234567890')
    expect(redactSecrets('{"apiKey":"my-secret-key-value"}')).not.toContain('my-secret-key-value')
    expect(redactSecrets('https://user:supersecret@proxy.example.com/path')).toBe(
      'https://user:••••••••@proxy.example.com/path'
    )
    expect(redactSecrets('token sk-abcdefghijklmnop')).not.toContain('sk-abcdefghijklmnop')
  })

  it('空串与普通文本保持原样，重复调用幂等', () => {
    expect(redactSecrets('')).toBe('')
    const plain = '构建成功，输出 12 个文件'
    expect(redactSecrets(plain)).toBe(plain)
    const once = redactSecrets('Bearer abcdef1234567890')
    expect(redactSecrets(once)).toBe(once)
  })

  it('redactData 递归脱敏对象并隐藏密钥字段', () => {
    const env = { MY_API_KEY: 'super-secret-value-123' }
    const out = redactData(
      {
        msg: 'key is super-secret-value-123',
        apiKey: 'anything',
        nested: [{ token: 'abc' }, 'Bearer zzzzzzzzzzzz']
      },
      { env }
    ) as { msg: string; apiKey: string; nested: unknown[] }
    expect(out.msg).not.toContain('super-secret-value-123')
    expect(out.apiKey).toBe('••••••••')
    expect(JSON.stringify(out.nested)).not.toContain('zzzzzzzzzzzz')
  })
})
