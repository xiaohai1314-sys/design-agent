import { dirname } from 'node:path'
import { checkAutomaticModelDelivery, type AutomaticModelingParams } from './automaticModelingTool'
import { checkModelingArtifact } from './modelingArtifacts'
import { createModelingGateTool } from './modelingGateTool'
import { resolveTarget } from './workspaceTools'

/** Used by the real deliver tool: automatic GLB remeasurement, or fresh host gate + byte binding. */
export function createModelDeliveryValidator(params: AutomaticModelingParams): (
  path: string, jobDir?: string
) => Promise<string[]> {
  return async (path, jobDir) => {
    resolveTarget(params.rootDir, path)
    const automatic = await checkAutomaticModelDelivery(params, path)
    if (automatic !== null) return automatic
    const job = jobDir ? resolveTarget(params.rootDir, jobDir) : dirname(path)
    const binding = checkModelingArtifact(job, path)
    if (binding.length) return binding
    let blockers: string[] = ['无法读取最新建模验收结果']
    const gate = createModelingGateTool({ rootDir: params.rootDir, recordToolData: (_id, data) => {
      blockers = data.readyToDeliver ? [] : data.blockers
    } })
    await gate.func({ job_dir: job, refresh: true }, {} as never, {} as never)
    return blockers
  }
}
