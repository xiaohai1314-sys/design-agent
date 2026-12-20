import { describe, expect, it } from 'vitest'
import { join, resolve, sep } from 'node:path'
import {
  createWorkspaceGuards,
  findDebugSwitches,
  isBlockedOpenExtension,
  isDevToolsShortcut,
  isMaskedKey,
  isSafeExternalUrl,
  maskKey,
  maskSecrets,
  restoreSecrets
} from '../src/main/security'

describe('maskKey / isMaskedKey', () => {
  it('明文只留尾 4 位，前缀统一', () => {
    expect(maskKey('sk-ant-abcdef123456')).toBe('••••••••3456')
    expect(maskKey('')).toBe('')
  })

  it('isMaskedKey 只认带掩码前缀的字符串', () => {
    expect(isMaskedKey('••••••••3456')).toBe(true)
    expect(isMaskedKey('sk-ant-abcdef123456')).toBe(false)
    expect(isMaskedKey(123)).toBe(false)
    expect(isMaskedKey(undefined)).toBe(false)
  })
})

describe('maskSecrets / restoreSecrets 往返', () => {
  it('嵌套对象与数组里所有 apiKey 被脱敏', () => {
    const input = {
      profiles: [
        { id: 'p1', name: '主模型', apiKey: 'sk-ant-abcdef123456' },
        { id: 'p2', name: '备模型', apiKey: 'key-9876xyzw', nested: { apiKey: 'inner12345678' } }
      ],
      imageGen: { apiKey: 'gen-key-0011' }
    }
    const masked = maskSecrets(input)
    expect(masked.profiles[0]!.apiKey).toBe('••••••••3456')
    expect(masked.profiles[1]!.nested!.apiKey).toBe('••••••••5678')
    expect(masked.imageGen!.apiKey).toBe('••••••••0011')
    // 非 apiKey 字段不受影响
    expect(masked.profiles[0].name).toBe('主模型')
  })

  it('还原：掩码值用 current 的真实值替换，明文值保留', () => {
    const current = { apiKey: 'real-secret-9999' }
    const next = { apiKey: '••••••••9999' }
    expect(restoreSecrets(next, current).apiKey).toBe('real-secret-9999')
    // 用户这轮真正改了 key：明文直接生效
    expect(restoreSecrets({ apiKey: 'brand-new-key' }, current).apiKey).toBe('brand-new-key')
    // current 缺失时掩码值清空，不残留假值
    expect(restoreSecrets({ apiKey: '••••••••3456' }, {}).apiKey).toBe('')
    expect(restoreSecrets({ apiKey: '••••••••3456' }, undefined).apiKey).toBe('')
  })

  it('数组按 id 对应还原（乱序 UI 回传）', () => {
    const current = [
      { id: 'a', apiKey: 'key-aaaa-tail1' },
      { id: 'b', apiKey: 'key-bbbb-tail2' }
    ]
    const next = [
      { id: 'b', apiKey: '••••••••tail2' },
      { id: 'a', apiKey: '••••••••tail1' }
    ]
    const restored = restoreSecrets(next, current)
    expect(restored[0].apiKey).toBe('key-bbbb-tail2')
    expect(restored[1].apiKey).toBe('key-aaaa-tail1')
  })

  it('数组无 id 时按位置对应', () => {
    const current = [{ apiKey: 'pos0-real' }, { apiKey: 'pos1-real' }]
    const next = [{ apiKey: '••••••••real' }, { apiKey: '••••••••real' }]
    const restored = restoreSecrets(next, current)
    expect(restored[0].apiKey).toBe('pos0-real')
    expect(restored[1].apiKey).toBe('pos1-real')
  })

  it('完整往返：mask → restore 得到原值（数组按 id）', () => {
    const original = { profiles: [{ id: 'x', apiKey: 'round-trip-tail9' }] }
    const restored = restoreSecrets(maskSecrets(original), original)
    expect(restored.profiles[0].apiKey).toBe('round-trip-tail9')
  })
})

describe('isSafeExternalUrl', () => {
  it('放行 http/https/mailto，其余协议与畸形串拒绝', () => {
    expect(isSafeExternalUrl('https://example.com')).toBe(true)
    expect(isSafeExternalUrl('http://example.com/path?q=1')).toBe(true)
    expect(isSafeExternalUrl('mailto:a@b.c')).toBe(true)
    for (const bad of [
      'file:///C:/Windows/System32/calc.exe',
      'javascript:alert(1)',
      'data:text/html,<script>',
      'ftp://example.com',
      'vbscript:msgbox',
      'not a url',
      '',
      '//cdn.example.com'
    ]) {
      expect(isSafeExternalUrl(bad), bad).toBe(false)
    }
  })
})

describe('isBlockedOpenExtension', () => {
  it('可执行与脚本后缀全部拦截（大小写不敏感）', () => {
    for (const name of ['evil.exe', 'RUN.BAT', 'x.Cmd', 'a.p s1'.replace(/ /g, ''), 't.ps1', 'hook.vbs', 'x.msi', 'a.lnk', 'e.chm', 'x.jar']) {
      expect(isBlockedOpenExtension(name), name).toBe(true)
    }
  })

  it('常规设计文件放行', () => {
    for (const name of ['plan.dwg', 'model.skp', 'render.png', 'report.pptx', '预算.xlsx', '说明.pdf']) {
      expect(isBlockedOpenExtension(name), name).toBe(false)
    }
  })

  it('无扩展名不拦截', () => {
    expect(isBlockedOpenExtension('README')).toBe(false)
  })
})

const W = resolve('/ws').toLowerCase()
const PROJECT = resolve('/ws/projects/p1').toLowerCase()

function makeGuards(over: Partial<Parameters<typeof createWorkspaceGuards>[0]> = {}) {
  return createWorkspaceGuards({
    roots: [resolve('/ws'), PROJECT],
    knownProjectIds: new Set(['p1']),
    pickedFolders: new Set([resolve('/picked')]),
    pickedModelFolders: new Set([resolve('/picked-models')]),
    ...over
  })
}

describe('createWorkspaceGuards 路径断言', () => {
  it('assertWorkspaceRoot：已登记根通过，未登记/空值拒绝', () => {
    const g = makeGuards()
    expect(g.assertWorkspaceRoot(resolve('/ws'))).toBeTruthy()
    expect(g.assertWorkspaceRoot(join(PROJECT, 'sub', 'dir'))).toBeTruthy()
    expect(() => g.assertWorkspaceRoot(resolve('/elsewhere'))).toThrow(/未获用户选择或登记/)
    expect(() => g.assertWorkspaceRoot('')).toThrow('缺少工作区根目录')
    expect(() => g.assertWorkspaceRoot(undefined)).toThrow('缺少工作区根目录')
  })

  it('assertWorkspacePath：穿越到根外直接抛错（resolvePathWithinRoot 硬断言）', () => {
    const g = makeGuards()
    const inside = g.assertWorkspacePath('renders/a.png', resolve('/ws'))
    expect(inside.toLowerCase()).toContain(W)
    // .. 穿越：抛错而不是静默收敛
    expect(() => g.assertWorkspacePath('../outside.png', PROJECT)).toThrow(/超出当前工作区范围/)
  })

  it('assertWritableWorkspacePath：根内放行，根外抛错', () => {
    const g = makeGuards()
    expect(g.assertWritableWorkspacePath(join(PROJECT, 'out.skp'))).toBeTruthy()
    expect(() => g.assertWritableWorkspacePath(resolve('/system32/evil.dll'))).toThrow(/不在已登记工作区内/)
  })

  it('项目 id 断言：已知通过、未知/空拒绝', () => {
    const g = makeGuards()
    expect(g.requireKnownProjectId('p1')).toBe('p1')
    expect(() => g.requireKnownProjectId('nope')).toThrow(/项目未登记/)
    expect(() => g.requireKnownProjectId('')).toThrow(/项目未登记/)
    expect(() => g.requireKnownProjectId('  ')).toThrow(/项目未登记/)
    // assertKnownProjectId 允许 null/undefined（可选语义）
    expect(g.assertKnownProjectId(null)).toBeNull()
    expect(g.assertKnownProjectId(undefined)).toBeUndefined()
    expect(() => g.assertKnownProjectId('nope')).toThrow(/项目未登记/)
  })

  it('picked 文件夹判定：精确匹配 pickedFolders，模型夹含子路径', () => {
    const g = makeGuards()
    expect(g.isApprovedPickedFolder(resolve('/picked'))).toBe(true)
    expect(g.isApprovedPickedFolder(resolve('/other'))).toBe(false)
    expect(g.isApprovedModelFolder(resolve('/picked-models/sub'))).toBe(true)
    expect(g.isApprovedModelFolder(resolve('/ws'))).toBe(true)
    expect(g.isApprovedModelFolder(resolve('/random'))).toBe(false)
    expect(g.isApprovedModelFolder('')).toBe(false)
  })

  it('roots 里的空字符串被过滤，不产生误放行', () => {
    const g = makeGuards({ roots: ['', resolve('/ws')] })
    expect(() => g.assertWritableWorkspacePath(resolve('/nowhere/x'))).toThrow()
    expect(g.assertWritableWorkspacePath(join(resolve('/ws'), 'a.png'))).toBeTruthy()
  })
})

describe('路径分隔符鲁棒性（Windows）', () => {
  it('正反斜杠混用归一到系统分隔符后判定', () => {
    const g = makeGuards()
    const mixed = ['/', '\\'].map((s) => resolve(`/ws${s}renders${s}a.png`))
    for (const p of mixed) {
      expect(g.assertWritableWorkspacePath(p)).toBeTruthy()
    }
    expect(sep).toBe('\\') // 本测试在 Windows 语义下运行
  })
})

describe('join consistency', () => {
  it('resolve 后大小写不敏感的盘符仍可通过（Windows 盘符语义）', () => {
    const g = makeGuards()
    expect(g.assertWorkspaceRoot(resolve('/WS'))).toBeTruthy()
  })
})


describe('生产环境调试防护', () => {
  it('isDevToolsShortcut 拦截 F12 与常见 DevTools 组合键', () => {
    expect(isDevToolsShortcut({ key: 'F12' })).toBe(true)
    expect(isDevToolsShortcut({ key: 'I', control: true, shift: true })).toBe(true)
    expect(isDevToolsShortcut({ key: 'j', control: true, shift: true })).toBe(true)
    expect(isDevToolsShortcut({ key: 'C', meta: true, shift: true })).toBe(true)
    expect(isDevToolsShortcut({ key: 'i', meta: true, alt: true })).toBe(true)
    expect(isDevToolsShortcut({ key: 'u', control: true })).toBe(true)
    expect(isDevToolsShortcut({ key: 'U', meta: true, alt: true })).toBe(true)
    // 普通快捷键不拦截
    expect(isDevToolsShortcut({ key: 'C', control: true })).toBe(false)
    expect(isDevToolsShortcut({ key: 'I', control: true })).toBe(false)
    expect(isDevToolsShortcut({ key: 'u', control: true, shift: true })).toBe(false)
    expect(isDevToolsShortcut({ key: 'F5' })).toBe(false)
  })

  it('findDebugSwitches 识别 --inspect / --remote-debugging-*', () => {
    expect(findDebugSwitches(['electron', '.'])).toEqual([])
    expect(findDebugSwitches(['electron', '--inspect=9229'])).toEqual(['--inspect=9229'])
    expect(findDebugSwitches(['electron', '--inspect-brk', '--remote-debugging-port=9222'])).toEqual([
      '--inspect-brk',
      '--remote-debugging-port=9222'
    ])
    expect(findDebugSwitches(['electron', '--remote-debugging-address=0.0.0.0'])).toEqual([
      '--remote-debugging-address=0.0.0.0'
    ])
    expect(findDebugSwitches(['electron', '--inspect-port=9230', '--inspect-wait'])).toEqual([
      '--inspect-port=9230',
      '--inspect-wait'
    ])
    expect(findDebugSwitches(['electron', '--debug', '--debug-brk', '--debug-port=5858'])).toEqual([
      '--debug',
      '--debug-brk',
      '--debug-port=5858'
    ])
    expect(findDebugSwitches(['electron', '--enable-logging'])).toEqual([])
  })
})
