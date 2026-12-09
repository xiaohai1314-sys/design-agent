import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'resources', 'runtime')

function run(cmd, args) {
  console.log(`> ${cmd} ${args.join(' ')}`)
  execFileSync(cmd, args, { stdio: 'inherit', cwd: root })
}

mkdirSync(outDir, { recursive: true })

// 随包 Python 的纯 Python 依赖：wheel 放 resources/python-wheels（可提交），构建时解到 site-packages。
// resources/runtime 被 .gitignore 排除，依赖不能只留在本机，否则新机器还原资源包后 .xls 抽取会失败。
const wheelsDir = join(root, 'resources', 'python-wheels')
const bundledPy = join(outDir, 'python', 'python.exe')
const pySite = join(outDir, 'python', 'Lib', 'site-packages')
if (existsSync(wheelsDir) && existsSync(bundledPy)) {
  for (const wheel of readdirSync(wheelsDir).filter((name) => name.endsWith('.whl'))) {
    run(bundledPy, ['-m', 'zipfile', '-e', join(wheelsDir, wheel), pySite])
  }
} else if (existsSync(wheelsDir)) {
  console.warn('⚠️  未找到随包 Python，跳过 resources/python-wheels 安装')
}

console.log(`runtime 产物已就绪：${outDir}`)
