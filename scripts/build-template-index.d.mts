/** scripts/build-template-index.mjs 的类型声明（供 tests 以 TS 导入其纯函数做单测） */
export interface SkillTemplateRecord {
  id: string
  name: string
  model: string
  category: string
  catalogs: string[][]
  prompt: string
}

export interface SkillTemplateGroup {
  title: string
  fileName: string
  entries: SkillTemplateRecord[]
}

export declare const SKILL_SPLIT_THRESHOLD: number
export declare function templateTopCategoryOf(rec: SkillTemplateRecord): string
export declare function templateSecondCategoryOf(rec: SkillTemplateRecord): string
export declare function groupTemplatesForSkill(
  templates: SkillTemplateRecord[]
): SkillTemplateGroup[]
export declare function renderSkillTemplateFile(group: SkillTemplateGroup): string
export declare function renderSkillTemplateIndex(groups: SkillTemplateGroup[]): string
export declare function extractOfficialTemplates(raw: unknown[]): SkillTemplateRecord[]
