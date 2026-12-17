import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const EVIDENCE_FILES = ['dimension_source.json', 'evidence_pack.json', 'acceptance/diffs.json',
  'acceptance/dimensions.json', 'geometry/geometry_lint.json']

function digest(path: string): string | null {
  return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null
}

function evidence(jobDir: string): Record<string, string | null> {
  return Object.fromEntries(EVIDENCE_FILES.map((name) => [name, digest(join(jobDir, name))]))
}

interface Binding {
  schema: string
  artifacts: Array<{ path: string; sha256: string }>
  evidence: Record<string, string | null>
}

/** Bind a successful gate to the exact model and exact reports, never a whole directory. */
export function registerModelingArtifacts(jobDir: string, paths: string[]): void {
  const artifacts = paths.map((path) => ({ path: resolve(path), sha256: digest(path) }))
  if (artifacts.some((item) => !item.sha256)) throw new Error('待登记模型不存在')
  const bindingPath = join(jobDir, 'modeling', 'artifacts.json')
  const current = evidence(jobDir)
  if (existsSync(bindingPath)) {
    const previous: Binding = JSON.parse(readFileSync(bindingPath, 'utf8'))
    const changed = artifacts.some(item => !previous.artifacts.some(old => old.sha256 === item.sha256))
    if (changed) {
      // A new measurement can have identical values. Allow a freshly rewritten report.
      const lastBinding = statSync(bindingPath, { bigint: true }).mtimeNs
      const stale = ['acceptance/dimensions.json', 'acceptance/diffs.json', 'geometry/geometry_lint.json']
        .filter(name => current[name] && previous.evidence[name] === current[name]
          && statSync(join(jobDir, name), { bigint: true }).mtimeNs <= lastBinding)
      if (stale.length) throw new Error('模型已变化，须重新实测并更新验收报告：' + stale.join('、'))
    }
  }
  mkdirSync(join(jobDir, 'modeling'), { recursive: true })
  writeFileSync(bindingPath, JSON.stringify({
    schema: 'design-agent/modeling-artifacts@1', artifacts, evidence: current
  }, null, 2), 'utf8')
}

export function checkModelingArtifact(jobDir: string, modelPath: string): string[] {
  try {
    const raw: Binding = JSON.parse(readFileSync(join(jobDir, 'modeling', 'artifacts.json'), 'utf8'))
    const item = raw.artifacts?.find((artifact) => !relative(artifact.path, modelPath))
    if (raw.schema !== 'design-agent/modeling-artifacts@1' || !item) {
      return ['模型未绑定验收：请调用 check_modeling_gate 并传 model_paths 登记实际交付文件']
    }
    if (item.sha256 !== digest(modelPath)) return ['模型在验收后已修改，请重跑测量和验收再登记']
    if (JSON.stringify(raw.evidence) !== JSON.stringify(evidence(jobDir))) {
      return ['验收依据已修改或缺失，请重新检查建模闸门并登记模型']
    }
    return []
  } catch {
    return ['缺少有效模型验收绑定：请调用 check_modeling_gate(job_dir, refresh=true, model_paths=[模型路径])']
  }
}
