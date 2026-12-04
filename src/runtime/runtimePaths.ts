import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** 额外的运行时搜索路径（环境变量目录、AppData 安装目录、cad vendor），存在才保留。 */
export function detectExtraRuntimePaths(): string[] {
  const candidates: string[] = []
  const envRt = process.env.DESIGN_AGENT_RT_DIR
  if (envRt) {
    candidates.push(envRt, join(envRt, 'python'), join(envRt, 'python', 'Scripts'), join(envRt, 'node'))
  }
  const appData = process.env.APPDATA
  if (appData) {
    const existingRuntime = join(appData, '@design-agent', 'agent-desktop', 'agent-runtime')
    if (existsSync(existingRuntime)) {
      candidates.push(
        existingRuntime,
        join(existingRuntime, 'python'),
        join(existingRuntime, 'python', 'Scripts'),
        join(existingRuntime, 'node')
      )
    }
  }
  const cadVendor = join(process.env.DESIGN_AGENT_SKILLS_ROOT ?? '', 'cad', 'vendor', 'win64')
  if (existsSync(cadVendor)) candidates.push(cadVendor)
  return candidates.filter((p) => existsSync(p))
}

export function findPythonExe(extraPaths: string[]): string {
  for (const dir of extraPaths) {
    const py = join(dir, 'python.exe')
    if (existsSync(py)) return py
  }
  return 'python'
}
