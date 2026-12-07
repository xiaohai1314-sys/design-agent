import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalAppStore } from '../src/main/store'
import type { ModelSettingsState } from '../src/shared/ipc'

let sandbox = ''
let store: LocalAppStore

const minimalSettings = (): ModelSettingsState =>
  ({
    profiles: [
      { id: 'p1', name: '主模型', protocol: 'openai', baseUrl: 'https://api.x.com/v1', apiKey: 'k', model: 'm1' }
    ],
    imageGen: {
      enabled: false,
      baseUrl: 'b',
      apiKey: '',
      model: 'm',
      editModel: '',
      defaultSize: '1024x1024'
    }
  }) as unknown as ModelSettingsState

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'store-clip-dir-test-'))
  store = new LocalAppStore(sandbox, sandbox, sandbox)
})

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true })
})

describe('CLIP 模型目录清空/空白回退默认值', () => {
  it('saveModelSettings 保存空串前归一化为默认目录，返回值与读回一致', () => {
    const defaultDir = join(sandbox, 'models', 'chinese-clip-vit-b16')
    const saved = store.saveModelSettings({
      ...minimalSettings(),
      inspiration: { folderPath: join(sandbox, 'inspiration'), clipModelDir: '' }
    })
    expect(saved.inspiration?.clipModelDir).toBe(defaultDir)
    expect(store.getModelSettings().inspiration?.clipModelDir).toBe(defaultDir)
    const raw = JSON.parse(readFileSync(join(sandbox, 'model-settings.json'), 'utf8'))
    expect(raw.inspiration.clipModelDir).toBe(defaultDir)
  })

  it('纯空格目录同样回退默认值（trim 后为空）', () => {
    const defaultDir = join(sandbox, 'models', 'chinese-clip-vit-b16')
    const saved = store.saveModelSettings({
      ...minimalSettings(),
      inspiration: { folderPath: '   ', clipModelDir: '   ' }
    })
    expect(saved.inspiration?.clipModelDir).toBe(defaultDir)
    expect(saved.inspiration?.folderPath).toBe(join(sandbox, 'inspiration'))
    expect(store.getModelSettings().inspiration?.clipModelDir).toBe(defaultDir)
  })

  it('磁盘上已有的空串/空格在 getModelSettings 读取时也回退默认值', () => {
    const defaultDir = join(sandbox, 'models', 'chinese-clip-vit-b16')
    for (const bad of ['', '   ']) {
      const settings = {
        ...minimalSettings(),
        profiles: [
          { id: 'p1', name: '主模型', protocol: 'openai', baseUrl: 'https://api.x.com/v1', apiKey: 'k', model: 'm1' }
        ],
        inspiration: { folderPath: join(sandbox, 'inspiration'), clipModelDir: bad }
      }
      writeFileSync(join(sandbox, 'model-settings.json'), JSON.stringify(settings), 'utf8')
      expect(existsSync(join(sandbox, 'model-settings.json'))).toBe(true)
      expect(store.getModelSettings().inspiration?.clipModelDir).toBe(defaultDir)
    }
  })

  it('用户配置的非空目录被保留（trim 去首尾空格）', () => {
    const custom = join(sandbox, 'my-clip')
    const saved = store.saveModelSettings({
      ...minimalSettings(),
      inspiration: { folderPath: join(sandbox, 'inspiration'), clipModelDir: `  ${custom}  ` }
    })
    expect(saved.inspiration?.clipModelDir).toBe(custom)
    expect(store.getModelSettings().inspiration?.clipModelDir).toBe(custom)
  })
})
