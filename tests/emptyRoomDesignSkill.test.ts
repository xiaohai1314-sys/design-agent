import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 毛坯设计技能文档回归：
 * - 约束必须分层（锁镜头/几何，放开装修面层），不能写成整图像素级锁定；
 * - 无窗版本的洞口约束必须仍然保护门洞，不能退化成「墙体结构不变」；
 * - 模板库分片里的旧成品词含与毛坯目标冲突的条款，SKILL.md 必须给出筛除规则。
 */
const skillDir = resolve(__dirname, '../resources/skills/image-prompt-rewrite')
const emptyRoom = readFileSync(resolve(skillDir, 'empty_room_design.md'), 'utf8')
const skillMd = readFileSync(resolve(skillDir, 'SKILL.md'), 'utf8')
const structureLock = readFileSync(resolve(skillDir, 'structure_lock_render.md'), 'utf8')
const blenderSkill = readFileSync(resolve(__dirname, '../resources/skills/blender/SKILL.md'), 'utf8')

describe('empty_room_design.md 分层约束', () => {
  it('给出镜头层/几何层/装修层三层表达', () => {
    expect(emptyRoom).toContain('镜头层（必须锁）')
    expect(emptyRoom).toContain('几何层（必须锁）')
    expect(emptyRoom).toContain('装修层（必须放开）')
  })

  it('明确不对装修表面做像素级复刻', () => {
    expect(emptyRoom).toContain('装修面层不要求像素级复刻')
  })

  it('有窗版本保护门窗洞口与固定管线', () => {
    const withWindow = emptyRoom.split('底图存在窗户')[1]?.split('底图没有任何窗户')[0] ?? ''
    expect(withWindow).toContain('门窗洞口及固定管线')
    expect(withWindow).toContain('不新增或封闭任何洞口')
  })

  it('无窗版本仍然保护门洞，并禁止新增窗户', () => {
    const noWindow = emptyRoom.split('底图没有任何窗户')[1] ?? ''
    expect(noWindow).toContain('门洞及固定管线')
    expect(noWindow).toContain('不新增或封闭门洞')
    expect(noWindow).toContain('不新增窗户')
  })

  it('模板正文用 [毛坯保留约束] 占位，不再内联旧的洞口锁定句', () => {
    const templates = emptyRoom.split('## 提示词模板库')[1] ?? ''
    expect(templates).toContain('[毛坯保留约束]')
    expect(templates).not.toContain('保证原空房间室内的窗洞')
    expect(templates).not.toContain('保持画面结构逻辑和视角不变')
  })

  it('参考图按风格/材质方向处理，不要求像素级还原', () => {
    expect(emptyRoom).toContain('风格/材质方向')
    expect(emptyRoom).toContain('允许生图模型合理近似')
  })
})

describe('SKILL.md 成品词冲突条款筛除', () => {
  it('给出 empty_room_design 的冲突条款筛除规则', () => {
    expect(skillMd).toContain('冲突条款筛除')
    expect(skillMd).toContain('保持家具和电器位置不变')
    expect(skillMd).toContain('墙面吊顶和地板不变')
  })

  it('「保持空间结构不变」按几何层理解，不泛化到面层', () => {
    expect(skillMd).toContain('按几何层理解')
  })
})

describe('SKILL.md 路由与出图规则', () => {
  it('图像类型预检包含毛坯', () => {
    expect(skillMd).toContain('`毛坯`')
  })

  it('成品词只取毛坯装修分类，宁可不命中', () => {
    expect(skillMd).toContain('分类准入')
    expect(skillMd).toContain('只取分类路径含「毛坯装修」的条目')
    expect(skillMd).toContain('宁可未命中')
  })

  it('已有成品图的局部增删走 mask 局部重绘', () => {
    expect(skillMd).toContain('局部修改优先')
    expect(skillMd).toContain('ask_image_edit')
    expect(skillMd).toContain('mask_image_path')
  })

  it('同一问题最多重出一次', () => {
    expect(skillMd).toContain('同一个问题最多重出一次')
  })

  it('渠道未知时跟随用户语言，默认中文', () => {
    expect(skillMd).toContain('渠道未知时跟随用户语言，默认中文')
    expect(skillMd).not.toContain('判断不了渠道时优先英文')
  })

  it('参考图定位是全局规则，不只写在毛坯文档里', () => {
    expect(skillMd).toContain('## 参考图定位（全局）')
    expect(skillMd).toContain('不是逐像素复刻')
  })

  it('Fallback 触发条件表述统一', () => {
    expect(skillMd).toContain('场景/领域任一无法确定')
  })
})

describe('结构锁定工具不可用时的回退规则', () => {
  it('structure_lock_render.md 要求先确认工具列表里有没有 render_with_structure', () => {
    expect(structureLock).toContain('前置条件：先确认工具可用')
    expect(structureLock).toContain('工具列表里有没有它')
  })

  it('禁止搜仓库或自造假深度图，回退 edit_image_with_ref', () => {
    expect(structureLock).toContain('全仓库搜索线稿/深度图脚本')
    expect(structureLock).toContain('假深度图')
    expect(structureLock).toContain('edit_image_with_ref')
    expect(structureLock).toContain('主渠道单次最多参考图')
  })

  it('SKILL.md 场景准入与自检都要求确认工具存在', () => {
    expect(skillMd).toContain('仅当工具列表里存在 `render_with_structure` 时才判本场景')
    expect(skillMd).toContain('先确认工具列表里确实有它')
  })

  it('毛坯照片任务默认不走结构锁定', () => {
    expect(emptyRoom).toContain('毛坯照片没有白模线稿和深度图')
    expect(emptyRoom).toContain('不要进入 `structure_lock_render`')
  })

  it('blender 技能也指向回退规则', () => {
    expect(blenderSkill).toContain('structure_lock_render.md')
  })
})
