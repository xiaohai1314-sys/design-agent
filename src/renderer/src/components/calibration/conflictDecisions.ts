import type {
  CalibrationBuildingReport,
  CalibrationDecisionPayload
} from '@shared/ipc'

/**
 * 冲突裁决：用户选择「采纳平面值」时，用该冲突真实识别的 plan_value，
 * 不能写死 900 / 1100（不同项目的窗台与女儿墙高度不同）。
 * plan_value 解析不出数字时保持原值，不凭空覆盖。
 */
export function applyConflictDecisions(
  report: Pick<CalibrationBuildingReport, 'conflicts'>,
  choices: Record<string, 'plan' | 'elev'>,
  decisions: CalibrationDecisionPayload
): void {
  for (const c of report.conflicts) {
    if (choices[c.id] !== 'plan') continue
    const match = /-?\d+(?:\.\d+)?/.exec(c.plan_value ?? '')
    const planNum = match ? Number(match[0]) : null
    if (planNum == null || !Number.isFinite(planNum)) continue
    if (c.category === 'window_sill' && c.level != null) {
      decisions.opening_overrides!.push({ level: c.level, only_calibrated: true, sill: planNum })
    } else if (c.category === 'parapet') {
      decisions.parapet_height = planNum
    }
  }
}
