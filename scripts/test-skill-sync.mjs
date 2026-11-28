#!/usr/bin/env node
// 远端技能后台增量热更新（SkillSyncService + 叠加层发现）端到端测试。
// 用法：node scripts/test-skill-sync.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// 使用内置 esbuild 或直接读取编译产物？这里直接用轻量内联构建把 skillSyncService.ts 与 prompts.ts 编到临时 mjs 测试，零额外依赖。
import { buildSync } from 'esbuild'

const scratch = mkdtempSync(join(tmpdir(), 'da-skill-sync-'))
const outDir = join(scratch, 'dist')
mkdirSync(outDir, { recursive: true })

buildSync({
  entryPoints: [
    'src/main/skillSyncService.ts',
    'src/runtime/prompts.ts'
  ],
  outdir: outDir,
  bundle: true,
  platform: 'node',
  format: 'esm',
  external: ['electron']
})

const { SkillSyncService, resolveSafeRelativePath } = await import(`file:///${join(outDir, 'main', 'skillSyncService.js').replace(/\\/g, '/')}`)
const { discoverSkills } = await import(`file:///${join(outDir, 'runtime', 'prompts.js').replace(/\\/g, '/')}`)

const sha256 = (s) => createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex')

function writeIn(root, rel, body) {
  const full = join(root, rel)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, body, 'utf8')
}

async function main() {
  const bundled = join(scratch, 'bundled')
  const overlay = join(scratch, 'overlay')
  const userData = join(scratch, 'userData')
  mkdirSync(bundled, { recursive: true })
  mkdirSync(userData, { recursive: true })

  const unchangedCadMd = '---\nname: cad\ndescription: bundled cad v1\n---\n# CAD v1\n'
  const oldRhinoMd = '---\nname: rhino\ndescription: bundled rhino v1\n---\n# Rhino v1\n'
  const newRhinoMd = '---\nname: rhino\ndescription: hot-updated rhino v2\n---\n# Rhino v2\n'
  const remoteNewMd = '---\nname: grass-remote\ndescription: brand new remote skill\n---\n# Remote\n'

  writeIn(bundled, 'cad/SKILL.md', unchangedCadMd)
  writeIn(bundled, 'rhino/SKILL.md', oldRhinoMd)

  // 1. 路径穿越拦截
  assert.throws(() => resolveSafeRelativePath(overlay, '../escape.txt'), /越界/)
  assert.throws(() => resolveSafeRelativePath(overlay, '/abs/path.txt'), /绝对/)
  console.log('✅ 清单越界/绝对路径被拒绝')

  // 2. 启动本地测试 HTTP 服务，记录被请求路径
  const requestedPaths = []
  let serveCorrupt = false
  const remoteFiles = {
    'cad/SKILL.md': unchangedCadMd,
    'rhino/SKILL.md': newRhinoMd,
    'grass-remote/SKILL.md': remoteNewMd
  }

  const server = createServer((req, res) => {
    const urlPath = (req.url || '/').replace(/^\/+/, '')
    requestedPaths.push(urlPath)
    if (urlPath === 'skills-manifest.json') {
      const files = {}
      for (const [k, body] of Object.entries(remoteFiles)) {
        files[k] = { size: Buffer.byteLength(body, 'utf8'), sha256: sha256(body) }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ version: '2026.11.28-1', files }))
      return
    }
    if (Object.prototype.hasOwnProperty.call(remoteFiles, urlPath)) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(serveCorrupt ? 'CORRUPTED_DATA' : remoteFiles[urlPath])
      return
    }
    res.writeHead(404)
    res.end('not found')
  })

  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const manifestUrl = `http://127.0.0.1:${port}/skills-manifest.json`

  try {
    const svc = new SkillSyncService({
      bundledSkillsRoot: bundled,
      overlaySkillsRoot: overlay,
      userDataDir: userData,
      manifestUrl
    })

    // 2a. 损坏内容时应拒绝落盘且不污染 overlay
    serveCorrupt = true
    const badState = await svc.syncNow()
    assert.equal(badState.status, 'error')
    assert.equal(existsSync(join(overlay, 'rhino', 'SKILL.md')), false)
    console.log('✅ 远端文件哈希/大小不匹配时拒绝落盘，overlay 保持干净')

    // 2b. 正常增量同步：cad 未变应跳过，只下载 rhino + grass-remote
    serveCorrupt = false
    requestedPaths.length = 0
    const st1 = await svc.syncNow()
    assert.equal(st1.status, 'updated')
    assert.equal(st1.skippedFiles, 1)
    assert.deepEqual(st1.updatedSkills, ['grass-remote', 'rhino'])
    assert.equal(requestedPaths.includes('cad/SKILL.md'), false, 'unchanged bundled file must not be downloaded')
    assert.equal(readFileSync(join(overlay, 'rhino', 'SKILL.md'), 'utf8'), newRhinoMd)
    console.log('✅ 增量热更新只下载变更与新增技能，未变随包技能 0 请求跳过')

    // 2c. 再次同步应直接 up-to-date，0 文件下载
    requestedPaths.length = 0
    const st2 = await svc.syncNow()
    assert.equal(st2.status, 'up-to-date')
    assert.equal(st2.skippedFiles, 3)
    assert.equal(requestedPaths.length, 1) // 仅拉取 manifest
    console.log('✅ 二次检查全部命中本地哈希，0 文件重复下载')

    // 3. discoverSkills 叠加层优先覆盖同名技能 + 发现新增远端技能
    const skills = discoverSkills(bundled, overlay)
    const map = new Map(skills.map((s) => [s.name, s]))
    assert.equal(map.size, 3)
    assert.equal(map.get('cad')?.description, 'bundled cad v1')
    assert.equal(map.get('rhino')?.description, 'hot-updated rhino v2')
    assert.ok(map.get('rhino')?.path.includes('overlay'))
    assert.equal(map.get('grass-remote')?.description, 'brand new remote skill')
    console.log('✅ discoverSkills 正确叠加：热更技能覆盖随包版本且识别新增远端技能')
  } finally {
    server.close()
    rmSync(scratch, { recursive: true, force: true })
  }

  console.log('\n全部通过')
}

main().catch((err) => {
  console.error(err)
  try { rmSync(scratch, { recursive: true, force: true }) } catch {}
  process.exit(1)
})
