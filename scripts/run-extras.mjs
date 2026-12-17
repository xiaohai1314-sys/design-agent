import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

// 独立执行，前一项失败时仍收集其余检查结果。
const checks = ['diagnostics', 'documents', 'skill-authoring', 'feature-skills', 'project-profile', 'subagent-tools', 'mcp-pool']
const failed = []
for (const check of checks) {
  const result = spawnSync(process.execPath, [
    fileURLToPath(import.meta.resolve('tsx/cli')), '--tsconfig', 'tsconfig.node.json',
    'scripts/verify-runtime.ts', `--${check}-only`
  ], { stdio: 'inherit' })
  if (result.status !== 0) failed.push(check)
}
if (failed.length > 0) {
  console.error('附加检查失败', failed.join(', '))
  process.exitCode = 1
}
