#!/usr/bin/env node
// 在 SketchUp 之外跑 plan_builder 的桩件测试：用假的 Sketchup / Geom 模块顶掉真 API，
// 校验组层级、板厚、标高、材质这些「建错了也看不出来」的数值。
// 用法：npm run test:builder（没装 Ruby 时跳过并返回 0）
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const candidates = [process.env.RUBY, 'ruby', 'C:/Ruby32-x64/bin/ruby.exe', '/usr/bin/ruby', '/usr/local/bin/ruby'].filter(Boolean)
let ruby = null
for (const candidate of candidates) {
  const probe = spawnSync(candidate, ['-v'], { encoding: 'utf8' })
  if (probe.status === 0) {
    ruby = candidate
    break
  }
}
if (!ruby) {
  console.log('没有找到 ruby，跳过 plan_builder 桩件测试（装 Ruby 3.2 后自动跑）')
  process.exit(0)
}

const files = ['test_builder_railings.rb', 'test_builder_furniture.rb', 'test_builder_roof.rb', 'test_builder_curved.rb', 'test_builder_components.rb', 'test_builder_dimension_assert.rb', 'test_builder_geometry_lint.rb', 'test_builder_geometry_lint_host.rb']
let failed = 0
for (const file of files) {
  const path = join(root, 'scripts', file)
  if (!existsSync(path)) {
    console.log(`跳过 ${file}（不存在）`)
    continue
  }
  console.log(`\n=== ${file} ===`)
  const result = spawnSync(ruby, [path], { stdio: 'inherit', cwd: root })
  if (result.status !== 0) failed += 1
}
if (failed > 0) {
  console.error(`\n${failed} 个桩件测试失败`)
  process.exit(1)
}
