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

const suites = [
  [join(root, 'scripts', 'test_plan_scripts.py')],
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

for (const args of suites) {
  const res = spawnSync(python, args, { stdio: 'inherit', cwd: root, env })
  if (res.error) {
    console.error('无法启动 Python：', res.error.message)
    process.exit(1)
  }
  if (res.status !== 0) process.exit(res.status ?? 1)
}
process.exit(0)
