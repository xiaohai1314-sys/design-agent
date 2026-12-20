#!/usr/bin/env node
// 跑 scripts/test_plan_scripts.py 与 Rhino measure 桩件：优先内置 Python，没有就退回系统 python。
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const bundled = join(root, 'resources', 'runtime', 'python', 'python.exe')
const python = existsSync(bundled) ? bundled : process.platform === 'win32' ? 'python' : 'python3'
const env = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }

const stressOnly = process.argv.includes('--stress')
const allSuites = [
  ['-m', 'unittest', 'discover', '-s', join(root, 'resources', 'skills', 'cad', 'scripts'), '-p', 'test_plan_model_pipeline.py'],
  [join(root, 'scripts', 'test_plan_scripts.py')],
  [join(root, 'scripts', 'test_stress_complex_drawings.py')],
  ['-m', 'unittest', 'discover', '-s', join(root, 'resources', 'skills', 'rhino', 'scripts'), '-p', 'test_plan_to_rhino.py'],
  ['-m', 'unittest', 'discover', '-s', join(root, 'resources', 'skills', 'blender', 'scripts'), '-p', 'test_plan_to_blender_measure.py'],
  ['-m', 'unittest', 'discover', '-s', join(root, 'resources', 'skills', 'blender', 'scripts'), '-p', 'test_plan_to_blender_build.py'],
  ['-m', 'unittest', 'discover', '-s', join(root, 'resources', 'skills', 'cad', 'scripts'), '-p', 'test_geometry_lint_core.py'],
  ['-m', 'unittest', 'discover', '-s', join(root, 'resources', 'skills', 'blender', 'scripts'), '-p', 'test_geometry_lint.py'],
  ['-m', 'unittest', 'discover', '-s', join(root, 'resources', 'skills', 'blender', 'scripts'), '-p', 'test_plan_to_blender.py'],
  ['-m', 'unittest', 'discover', '-s', join(root, 'resources', 'skills', 'blender', 'scripts'), '-p', 'test_dimension_assert.py'],
  ['-m', 'unittest', 'discover', '-s', join(root, 'resources', 'skills', 'blender', 'scripts'), '-p', 'test_register_mesh_draft.py'],
  ['-m', 'unittest', 'discover', '-s', join(root, 'resources', 'skills', 'blender', 'scripts'), '-p', 'test_register_mesh_draft_host.py']
]
const suites = stressOnly ? [[join(root, 'scripts', 'test_stress_complex_drawings.py')]] : allSuites

for (const args of suites) {
  const label = args.join(' ')
  console.log(`\n=== ${label} ===`)
  const res = spawnSync(python, args, { cwd: root, env, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 })
  if (res.stdout) process.stdout.write(res.stdout)
  if (res.stderr) process.stderr.write(res.stderr)
  if (res.error) {
    console.error('无法启动 Python：', res.error.message)
    process.exit(1)
  }
  if (res.status !== 0) {
    // CI 日志不便回读时，把失败套件与输出尾巴打成 annotation，PR 页上直接可见
    if (process.env.GITHUB_ACTIONS) {
      const tail = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.slice(-1500)
      const esc = tail.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
      console.log(`::error title=test:plan 失败：${label}::${esc}`)
    }
    process.exit(res.status ?? 1)
  }
}
process.exit(0)
