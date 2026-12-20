import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildSkillContractReport, buildSupervisorSystemPrompt, discoverSkills } from './prompts'
import { loadEffectiveRulesText } from './projectRules'
import { discoverModelingPresets, type ModelingPresetInfo } from './presets'
import {
  applyMetaToProfile,
  emptyProfile,
  loadProjectProfile,
  projectProfilePath,
  summarizeProfile
} from './projectProfile'

/** 直接生图意图判定与项目上下文（系统提示词/项目档案）组装。由 index.ts 的回合入口调用。 */
export function isDirectImageGenerationIntent(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  // P2：去掉过宽的“来”“出”，避免“接下来分析这张图片”“读出这张照片上的尺寸”被误判为生图
  const asksImage =
    /(生成|画|渲染|制作|做|改成|改为|换成|出一?[张版套幅个]|来一?[张版套幅个])\S{0,10}(效果图|夜景图|日景图|黄昏图|鸟瞰图|彩平图|透视图|人视图|意向图|概念图|实景图|方案图|图片|照片)|改图|出图|生图|文生图|图生图|垫图出图/i.test(
      t
    )
  if (!asksImage) return false
  // 若用户明确还要纯 CAD 尺寸分析、规范核查、文档生成或三维软件建模，不直接拦截
  const asksOtherDeliverable =
    /(三维建模|建模型|白模|sketchup|blender|rhino|3ds\s*max|ppt|pptx|word|docx|excel|xlsx|pdf|规范|条文|核查|面积表|尺寸表|分析|识别|读取|读出|看看|看一下|标注|尺寸|测量|说明|解释|描述|重命名|文件名)/i.test(
      t
    )
  return !asksOtherDeliverable
}

export function buildProjectContext(
  rootDir: string,
  projectId: string | null,
  skillsRoot: string,
  profile: 'ai-scheme-v1' | 'default' | undefined,
  imageGenCapability?: { enabled: boolean; modelName: string },
  presets?: ModelingPresetInfo[],
  visionReview?: boolean
): { projectMemoryFile: string; projectProfileFile: string; systemPrompt: string } {
  const skillsOverlayRoot = process.env.DESIGN_AGENT_SKILLS_OVERLAY_ROOT || ''
  const skills = discoverSkills(skillsRoot, skillsOverlayRoot || undefined)
  // 技能契约校验（A+ 隔离）：契约破坏的技能已从目录剔除，这里把清单打到 stderr（主进程 appLogger 会收进时间线）
  const broken = buildSkillContractReport(skills)
  if (broken.length > 0) {
    console.error(
      `[skills] ${broken.length} 个技能契约校验失败，已从技能目录降级剔除：${broken
        .map((b) => `${b.name}(缺: ${b.missingTools.join(', ')})`)
        .join('；')}`
    )
  }
  const resolvedPresets = presets ?? discoverModelingPresets(undefined, skillsRoot)
  const workspacesBase = process.env.DESIGN_AGENT_WORKSPACES_DIR || join(rootDir, '.design-agent-workspaces')
  const projectMemoryFile = projectId
    ? join(workspacesBase, projectId, 'memory.md')
    : join(rootDir, '.design-agent', 'memory.md')
  const projectDecisionsFile = projectId
    ? join(workspacesBase, projectId, 'project_decisions.md')
    : join(rootDir, '.design-agent', 'project_decisions.md')
  const projectMetaFile = projectId ? join(workspacesBase, projectId, 'project-meta.json') : ''
  const charterFile = join(rootDir, 'DESIGN-AGENT.md')

  const charterParts: string[] = []
  if (existsSync(charterFile)) charterParts.push(readFileSync(charterFile, 'utf8'))
  const projectCharter = charterParts.length > 0 ? charterParts.join('\n\n') : undefined

  const memChunks: string[] = []
  if (existsSync(projectMemoryFile)) memChunks.push(readFileSync(projectMemoryFile, 'utf8'))
  if (existsSync(projectDecisionsFile)) memChunks.push(readFileSync(projectDecisionsFile, 'utf8'))
  const projectMemory = memChunks.length > 0 ? memChunks.join('\n\n') : undefined
  const projectProfileFile = projectProfilePath(projectMemoryFile)
  const projectRules = loadEffectiveRulesText(projectProfileFile)
  const profileData = loadProjectProfile(projectProfileFile)
  // 兼容旧版 project-meta.json：尚未迁移的项目把基本档案并入内存里的档案一起注入
  let effectiveProfile = profileData
  if (!effectiveProfile && projectMetaFile && existsSync(projectMetaFile)) {
    try {
      const legacyMeta = JSON.parse(readFileSync(projectMetaFile, 'utf8')) as import('@shared/ipc').ProjectMeta
      effectiveProfile = applyMetaToProfile(emptyProfile(), legacyMeta)
    } catch {
      // ignore
    }
  }
  const projectProfile = effectiveProfile ? summarizeProfile(effectiveProfile) : undefined
  const globalPrefsFile = process.env.DESIGN_AGENT_GLOBAL_PREFS || ''
  const globalPreferences =
    globalPrefsFile && existsSync(globalPrefsFile) ? readFileSync(globalPrefsFile, 'utf8') : undefined

  return {
    projectMemoryFile,
    projectProfileFile,
    systemPrompt: buildSupervisorSystemPrompt({
      rootDir,
      skillsRoot,
      skills,
      presets: resolvedPresets,
      profile,
      projectMemory,
      projectCharter,
      projectProfile,
      projectRules,
      globalPreferences,
      imageGenCapability,
      visionReview
    })
  }
}
