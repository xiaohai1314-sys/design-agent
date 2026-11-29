import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DynamicStructuredTool } from '@langchain/core/tools'
import { z } from 'zod'
import { TOOL_NAMES } from './toolNames'

const NAME_RE = /^[a-z0-9][a-z0-9-]{1,48}$/
const MAX_BODY = 64 * 1024
const MAX_DESCRIPTION = 400

function isInside(root: string, target: string): boolean {
  const absRoot = resolve(root)
  const absTarget = resolve(target)
  if (!absTarget.startsWith(absRoot)) return false
  const rest = absTarget.slice(absRoot.length)
  return rest === '' || rest.startsWith('\\') || rest.startsWith('/')
}

/** 正文里不允许再出现 frontmatter，否则会覆盖工具生成的 name / description */
function stripFrontmatter(body: string): string {
  return body.replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n/, '').trim()
}

export function createSkillAuthoringTool(params: {
  overlayRoot?: string
  bundledSkillsRoot?: string
}): DynamicStructuredTool[] {
  const tool = new DynamicStructuredTool({
    name: TOOL_NAMES.SAVE_SKILL,
    description:
      '把一套已经跑通、以后还会重复用的做法沉淀成新技能（写入用户技能目录的 SKILL.md，下一轮对话生效）。' +
      '只在用户明确说「把刚才这套存成技能」「以后都这么做」或你判断这条流程确实会重复时调用；一次性任务不要存。' +
      '正文写「怎么做」和「什么时候不要这么做」，不要抄本次的具体数值、文件名和路径。',
    schema: z.object({
      name: z
        .string()
        .regex(NAME_RE, '技能名只能是 2-49 位小写字母、数字或连字符，如 wall-quantity-check')
        .describe('技能目录名（小写 kebab-case），会作为 <技能名>/SKILL.md 的目录'),
      description: z
        .string()
        .min(10)
        .max(MAX_DESCRIPTION)
        .describe(
          '一句话说明「什么情况下该用这个技能」，写清触发场景（用户说什么、工具返回什么），这是系统判断要不要加载它的唯一依据'
        ),
      body: z.string().min(20).describe('技能正文（Markdown，不要写 frontmatter，工具会自动补 name/description）'),
      overwrite: z.boolean().optional().describe('同名技能已存在时是否覆盖；覆盖前要先跟用户确认')
    }),
    func: async ({ name, description, body, overwrite }) => {
      const overlayRoot = params.overlayRoot?.trim()
      if (!overlayRoot) {
        return '技能自建需要用户技能目录，但当前运行环境没有配置（DESIGN_AGENT_SKILLS_OVERLAY_ROOT）。请让用户检查应用安装是否完整。'
      }

      const cleanBody = stripFrontmatter(body)
      if (cleanBody.length < 20) {
        return '技能正文太短：至少要写清「什么时候用」「按什么步骤做」「哪里容易错」。'
      }
      if (Buffer.byteLength(cleanBody, 'utf8') > MAX_BODY) {
        return `技能正文超过 ${MAX_BODY / 1024} KB，请精简——技能是给模型看的提示，不是文档仓库。`
      }

      const skillDir = join(overlayRoot, name)
      const skillFile = join(skillDir, 'SKILL.md')
      if (!isInside(overlayRoot, skillFile)) {
        return `技能名不合法：${name}`
      }

      const shadowed = params.bundledSkillsRoot
        ? join(params.bundledSkillsRoot, name, 'SKILL.md')
        : ''
      const shadowsBundled = Boolean(shadowed && existsSync(shadowed))

      if (shadowsBundled && !overwrite) {
        return JSON.stringify(
          {
            ok: false,
            reason: 'shadows-bundled',
            path: skillFile,
            instruction: `「${name}」是随包内置的核心技能，直接同名保存会覆盖内置技能。请换一个更具体的名字（例如 custom-${name}）；若用户确实要求覆盖内置技能，先向用户确认后果后再传 overwrite: true。`
          },
          null,
          2
        )
      }

      if (existsSync(skillFile) && !overwrite) {
        return JSON.stringify(
          {
            ok: false,
            reason: 'exists',
            path: skillFile,
            instruction: `已有同名技能「${name}」。要覆盖就把 overwrite 设为 true，但覆盖前必须先告诉用户会替换掉什么；也可以换一个更具体的名字。`
          },
          null,
          2
        )
      }

      try {
        mkdirSync(skillDir, { recursive: true })
        const frontmatter = `---\nname: ${name}\ndescription: ${description.replace(/\r?\n/g, ' ').trim()}\n---\n\n`
        writeFileSync(skillFile, `${frontmatter}${cleanBody}\n`, 'utf8')
        // 读回校验：写坏了比没写更糟
        const written = readFileSync(skillFile, 'utf8')
        if (!written.includes(`name: ${name}`) || !written.includes(cleanBody.slice(0, 40))) {
          return `技能写入校验失败：${skillFile} 内容不完整，请让用户检查磁盘权限。`
        }
      } catch (err) {
        return `技能写入失败：${err instanceof Error ? err.message : String(err)}`
      }

      return JSON.stringify(
        {
          ok: true,
          name,
          path: skillFile,
          ...(shadowsBundled ? { warning: `这个技能名与随包技能「${name}」同名，已经把它覆盖掉了。` } : {}),
          instruction:
            '技能已保存，下一轮对话才会出现在可用技能列表里。现在先告诉用户存了什么、叫什么名字、以后什么时候会自动用上；不要宣称本轮已经生效。'
        },
        null,
        2
      )
    }
  })
  return [tool]
}
