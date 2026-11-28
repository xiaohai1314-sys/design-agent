import { basename } from 'node:path'

/**
 * plan.json 的文件名主干：xxx.plan.json → xxx。
 * 与 plan_revise.py / plan_review_prep.py 里 `name.replace(".plan.json","").replace(".json","")` 一致，
 * 派生文件（.revise.json / .review.json / .edited.json）都按它命名。
 */
export function planStem(planPath: string): string {
  return basename(planPath).replace(/\.plan\.json$/i, '').replace(/\.json$/i, '')
}

/**
 * 审核框确认后交回的 plan.json 存放位置：xxx.plan.json → xxx.edited.json。
 * runtime（挂起恢复路径）和 planTools（正常路径）都用它，两边必须指向同一个文件。
 */
export function editedPlanPath(planPath: string): string {
  return planPath.replace(/\.plan\.json$/i, '').replace(/\.json$/i, '') + '.edited.json'
}
