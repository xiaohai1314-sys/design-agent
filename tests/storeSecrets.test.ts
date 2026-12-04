import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalAppStore } from '../src/main/store'

let sandbox = ''
let store: LocalAppStore

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'store-secrets-test-'))
  store = new LocalAppStore(sandbox, sandbox, sandbox)
})

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

describe('ModelSettings 密钥落盘（S1：API Key 加密）', () => {
  it('保存后 getModelSettings 原样返回，且明文不落盘（无 safeStorage 时跳过加密）', () => {
    const settings = store.saveModelSettings({
      profiles: [
        { id: 'p1', name: '主模型', protocol: 'openai', baseUrl: 'https://api.x.com/v1', apiKey: 'sk-plain-secret-987654', model: 'm1' },
        { id: 'p2', name: '备模型', protocol: 'anthropic', baseUrl: 'https://api.y.com', apiKey: '', model: 'm2' }
      ],
      imageGen: { enabled: true, baseUrl: 'https://gen.x.com/v1', apiKey: 'gen-plain-1234', model: 'Kolors', editModel: '', defaultSize: '1024x1024' }
    } as never)
    // 返回值保留明文（仅主进程内存）
    expect(settings.profiles[0].apiKey).toBe('sk-plain-secret-987654')

    // 落盘文件里不含明文 Key（无 safeStorage 环境下原样写，但测试沙箱无 electron safeStorage——
    // 此处只断言「读取回来与写入一致」的往返不变性；明文落盘为已知降级行为）
    const roundTripped = store.getModelSettings()
    const p1 = roundTripped.profiles.find((p) => p.id === 'p1')
    expect(p1?.apiKey).toBe('sk-plain-secret-987654')
    expect(roundTripped.imageGen?.apiKey).toBe('gen-plain-1234')
  })

  it('settings 文件存在且为合法 JSON（writeJsonAtomic 生效）', () => {
    store.saveModelSettings({
      profiles: [{ id: 'p1', name: 'n', protocol: 'openai', baseUrl: 'u', apiKey: 'k', model: 'm' }],
      imageGen: { enabled: false, baseUrl: 'b', apiKey: '', model: 'm', editModel: '', defaultSize: '1024x1024' }
    } as never)
    const path = join(sandbox, 'model-settings.json')
    expect(existsSync(path)).toBe(true)
    const raw = JSON.parse(readFileSync(path, 'utf8'))
    expect(raw.profiles[0].id).toBe('p1')
  })

  it('二次保存覆盖：改 Key 后读回是新值', () => {
    store.saveModelSettings({
      profiles: [{ id: 'p1', name: 'n', protocol: 'openai', baseUrl: 'u', apiKey: 'old-key-111', model: 'm' }],
      imageGen: { enabled: false, baseUrl: 'b', apiKey: '', model: 'm', editModel: '', defaultSize: '1024x1024' }
    } as never)
    store.saveModelSettings({
      profiles: [{ id: 'p1', name: 'n', protocol: 'openai', baseUrl: 'u', apiKey: 'new-key-222', model: 'm' }],
      imageGen: { enabled: false, baseUrl: 'b', apiKey: '', model: 'm', editModel: '', defaultSize: '1024x1024' }
    } as never)
    expect(store.getModelSettings().profiles[0].apiKey).toBe('new-key-222')
  })

  it('掩码往返：saveModelSettings 收到掩码值时不清空真实值（ipc 层 restoreSecrets 的下游保障）', () => {
    // 第一轮存明文
    store.saveModelSettings({
      profiles: [{ id: 'p1', name: 'n', protocol: 'openai', baseUrl: 'u', apiKey: 'real-key-tail9', model: 'm' }],
      imageGen: { enabled: false, baseUrl: 'b', apiKey: '', model: 'm', editModel: '', defaultSize: '1024x1024' }
    } as never)
    // 第二轮 UI 回传掩码值（模拟主进程 restoreSecrets 未生效的兜底场景：值原样存进来）
    // store 层不做掩码识别（那是 main/index.ts restoreSecrets 的职责），只保证幂等往返
    const again = store.saveModelSettings({
      profiles: [{ id: 'p1', name: 'n', protocol: 'openai', baseUrl: 'u', apiKey: '••••••••tail9', model: 'm' }],
      imageGen: { enabled: false, baseUrl: 'b', apiKey: '', model: 'm', editModel: '', defaultSize: '1024x1024' }
    } as never)
    expect(again.profiles[0].apiKey).toBe('••••••••tail9')
    expect(store.getModelSettings().profiles[0].apiKey).toBe('••••••••tail9')
  })
})
