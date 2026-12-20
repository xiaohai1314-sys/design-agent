import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  checkResources,
  provisionResources,
  readStamp,
  stampAllowsSkip,
  writeStamp
} from '../src/main/resourceProvision'

const tmpRoot = () => mkdtempSync(join(tmpdir(), 'da-provision-'))
let cleanups: string[] = []
afterEach(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true })
  cleanups = []
})

function makeFullResources(): string {
  const root = tmpRoot()
  cleanups.push(root)
  mkdirSync(join(root, 'runtime', 'python'), { recursive: true })
  mkdirSync(join(root, 'runtime', 'node'), { recursive: true })
  writeFileSync(join(root, 'runtime', 'python', 'python.exe'), 'py')
  writeFileSync(join(root, 'runtime', 'node', 'node.exe'), 'node')
  mkdirSync(join(root, 'skills', 'cad', 'vendor', 'win64'), { recursive: true })
  mkdirSync(join(root, 'skills', 'cad', 'vendor', 'web'), { recursive: true })
  return root
}

describe('checkResources（资源体检）', () => {
  it('资源齐全时 ok=true 无降级', () => {
    const dir = makeFullResources()
    const report = checkResources(dir, '1.0.0')
    expect(report.ok).toBe(true)
    expect(report.degraded).toEqual([])
    expect(report.checks.length).toBe(4)
    expect(report.version).toBe('1.0.0')
  })

  it('已下线的规范语料包不再作为必需资源判定（避免打包冒烟误报）', () => {
    const dir = makeFullResources()
    const report = checkResources(dir, '1.0.0')
    expect(report.checks.some((c) => c.rel === 'regulations')).toBe(false)
    expect(report.degraded).toEqual([])
  })

  it('缺内置 Python：该条降级并给出回退去向，其余照常', () => {
    const dir = makeFullResources()
    rmSync(join(dir, 'runtime', 'python', 'python.exe'))
    const report = checkResources(dir, '1.0.0')
    expect(report.ok).toBe(false)
    expect(report.degraded.map((d) => d.rel)).toEqual(['runtime/python/python.exe'])
    expect(report.degraded[0].fallback).toContain('系统 python')
    const node = report.checks.find((c) => c.rel === 'runtime/node/node.exe')
    expect(node?.ok).toBe(true)
  })

  it('目录形资源（DWG vendor）以目录判定', () => {
    const dir = makeFullResources()
    rmSync(join(dir, 'skills', 'cad', 'vendor', 'win64'), { recursive: true })
    const report = checkResources(dir, '1.0.0')
    expect(report.degraded.map((d) => d.rel)).toContain('skills/cad/vendor/win64')
  })

  it('资源根不存在时不抛错，全部降级', () => {
    const report = checkResources(join(tmpRoot(), 'no-such-dir'), '1.0.0')
    cleanups.push(join(report.resourcesDir))
    expect(report.ok).toBe(false)
    expect(report.degraded.length).toBe(report.checks.length)
  })
})

describe('版本戳（stampAllowsSkip / readStamp / writeStamp）', () => {
  it('同版本且上次无降级 → 跳过全量探测', () => {
    expect(
      stampAllowsSkip({ appVersion: '1.0.0', checkedAt: '', ok: true, degradedRel: [] }, '1.0.0')
    ).toBe(true)
  })
  it('版本不同或有降级记录 → 不跳过', () => {
    expect(
      stampAllowsSkip({ appVersion: '1.0.0', checkedAt: '', ok: true, degradedRel: [] }, '2.0.0')
    ).toBe(false)
    expect(
      stampAllowsSkip(
        { appVersion: '1.0.0', checkedAt: '', ok: false, degradedRel: ['runtime/python/python.exe'] },
        '1.0.0'
      )
    ).toBe(false)
  })
  it('无戳/损坏 JSON/形状不完整 → readStamp 返回 null', () => {
    const dir = tmpRoot()
    cleanups.push(dir)
    const p = join(dir, '.resources-version.json')
    expect(readStamp(p)).toBeNull()
    writeFileSync(p, '{broken', 'utf8')
    expect(readStamp(p)).toBeNull()
    writeFileSync(p, JSON.stringify({ appVersion: 1 }), 'utf8')
    expect(readStamp(p)).toBeNull()
  })
  it('writeStamp 落盘可读回，含降级清单', () => {
    const dir = tmpRoot()
    cleanups.push(dir)
    const p = join(dir, 'sub', '.resources-version.json')
    const stamp = { appVersion: '9.9.9', checkedAt: 't', ok: false, degradedRel: ['a/b'] }
    writeStamp(p, stamp)
    expect(readStamp(p)).toEqual(stamp)
    const raw = JSON.parse(readFileSync(p, 'utf8'))
    expect(raw.degradedRel).toEqual(['a/b'])
  })
})

describe('provisionResources（启动体检入口）', () => {
  it('首启全量体检并写戳；降级逐条记录', () => {
    const dir = makeFullResources()
    const userData = tmpRoot()
    cleanups.push(userData)
    rmSync(join(dir, 'runtime', 'python', 'python.exe'))
    const report = provisionResources(dir, userData, '1.0.0')
    expect(report.ok).toBe(false)
    const stamp = readStamp(join(userData, '.resources-version.json'))
    expect(stamp?.ok).toBe(false)
    expect(stamp?.degradedRel).toEqual(['runtime/python/python.exe'])
  })

  it('同版本无降级二次启动走快路径（checks 为空、沿用上次时间）', () => {
    const dir = makeFullResources()
    const userData = tmpRoot()
    cleanups.push(userData)
    provisionResources(dir, userData, '1.0.0')
    const report = provisionResources(dir, userData, '1.0.0')
    expect(report.checks).toEqual([])
    expect(report.ok).toBe(true)
  })

  it('上次有降级 → 即使同版本也重新全量体检（资源可能已被修复）', () => {
    const dir = makeFullResources()
    const userData = tmpRoot()
    cleanups.push(userData)
    rmSync(join(dir, 'runtime', 'node', 'node.exe'))
    provisionResources(dir, userData, '1.0.0')
    // 用户修复了缺失资源
    writeFileSync(join(dir, 'runtime', 'node', 'node.exe'), 'node')
    const report = provisionResources(dir, userData, '1.0.0')
    expect(report.ok).toBe(true)
    expect(report.checks.length).toBeGreaterThan(0)
  })
})
