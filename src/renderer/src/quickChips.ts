import type { SceneToolboxPreset } from './components/SceneToolboxBar'
import type { ComposerMode } from './store/useWorkspaceStore'

/**
 * 输入框上方的快速工具芯片（对齐知末「功能工具参数内联」）：
 * 高频场景不开表单，点芯片即激活场景参数（就地下拉选择），复杂场景仍走工具箱表单。
 * params 复用 SceneToolboxPreset 的参数下拉协议（FunctionToolChips 渲染）。
 */
export interface QuickChipDef {
  id: string
  title: string
  desc: string
  /** 适配的 composer 模式；空 = 全部模式显示 */
  modes: ComposerMode[]
  preset: SceneToolboxPreset
}

export const QUICK_CHIPS: QuickChipDef[] = [
  {
    id: 'regulation-query',
    title: '查规范',
    desc: '本地规范库条文核验，带条文号引用',
    modes: ['regulation', 'general'],
    preset: {
      id: 'quick-regulation',
      category: '快速工具',
      title: '查规范',
      desc: '本地规范库条文核验，带条文号引用',
      prompt:
        '请检索并核验以下规范问题，回答附条文号与原文依据：',
      params: [
        {
          name: '范围',
          options: ['建筑/防火', '无障碍', '装修', '结构', '给排水', '暖通', '综合'],
          defaultValue: '综合'
        },
        {
          name: '深度',
          options: ['只给结论条文', '结论+参数表', '逐条核验'],
          defaultValue: '结论+参数表'
        }
      ]
    }
  },
  {
    id: 'render-atmosphere',
    title: '换氛围出图',
    desc: '上传底图，一句话改氛围/时段出效果图',
    modes: ['image'],
    preset: {
      id: 'quick-atmosphere',
      category: '快速工具',
      title: '更换氛围',
      desc: '上传底图，一句话改氛围/时段出效果图',
      prompt:
        '请对我上传的设计底图做效果美化，保持空间结构与视角不变，只调整画面氛围：',
      params: [
        {
          name: '氛围',
          options: ['日光清晨', '黄昏暖阳', '夜景灯光', '阴天柔和', '中性白光'],
          defaultValue: '黄昏暖阳'
        },
        {
          name: '强度',
          options: ['轻微', '适中', '强烈'],
          defaultValue: '适中'
        }
      ]
    }
  },
  {
    id: 'plan-coloring',
    title: '平立剖填彩',
    desc: '上传 CAD/白模图，一键上色成方案表现图',
    modes: ['image'],
    preset: {
      id: 'quick-plan-coloring',
      category: '快速工具',
      title: '平立剖填彩',
      desc: '上传 CAD/白模图，一键上色成方案表现图',
      prompt:
        '请对我上传的平/立/剖面图做填彩表现，保持图形轮廓与尺寸精确不变：',
      params: [
        {
          name: '风格',
          options: ['马克笔风', '水彩风', '扁平色块', '素雅灰调', '分析图配色'],
          defaultValue: '马克笔风'
        },
        {
          name: '用色',
          options: ['按材质真实色', '低饱和', '高对比'],
          defaultValue: '按材质真实色'
        }
      ]
    }
  },
  {
    id: 'generate-video',
    title: '生成视频',
    desc: '图生/文生视频：附首帧图并描述镜头运动，出 5–10 秒短片',
    modes: ['image'],
    preset: {
      id: 'quick-video',
      category: '快速工具',
      title: '生成视频',
      desc: '图生/文生视频：附首帧图并描述镜头运动，出 5–10 秒短片',
      prompt:
        '请改用视频生成工具 generate_video 生成视频（不要生成静态图片）：以我附带的图片作为首帧（没有附带图片则按文字直接生成），提示词用下面描述的画面与镜头运动，生成完成后调用 deliver 交付视频文件：',
      params: [
        {
          name: '时长',
          options: ['5 秒', '8 秒', '10 秒'],
          defaultValue: '5 秒'
        },
        {
          name: '画幅',
          options: ['16:9', '9:16', '1:1'],
          defaultValue: '16:9'
        }
      ]
    }
  },
  {
    id: 'render-refine',
    title: '渲染精修',
    desc: '白模出写实渲染，或已有效果图提质——按模式自动适配',
    modes: ['image'],
    preset: {
      id: 'quick-render-refine',
      category: '快速工具',
      title: '渲染精修',
      desc: '白模出写实渲染，或已有效果图提质——按模式自动适配',
      prompt:
        '请对我上传的设计底图做渲染精修，保持空间结构、视角与家具布局不变：',
      params: [
        {
          name: '领域',
          options: ['住宅室内', '办公空间', '商业空间', '餐饮空间', '酒店空间', '建筑外观', '景观'],
          defaultValue: '住宅室内'
        },
        {
          name: '模式',
          options: ['白模 → 写实渲染', '效果图提质'],
          defaultValue: '白模 → 写实渲染'
        },
        {
          name: '方向',
          options: ['材质真实感', '光线氛围', '整体高级感', '色彩协调', '自然日光', '黄昏暖光', '夜景灯光'],
          defaultValue: '整体高级感'
        }
      ]
    }
  },
  {
    id: 'sketch-to-cad',
    title: '图转CAD',
    desc: '手绘/图片稿转绘为规范 CAD 图',
    modes: ['modeling', 'general'],
    preset: {
      id: 'quick-sketch-to-cad',
      category: '快速工具',
      title: '图转CAD',
      desc: '手绘/图片稿转绘为规范 CAD 图',
      prompt:
        '请把我上传的图纸/手绘稿转绘为规范 CAD 图，几何与标注按制图标准执行：',
      params: [
        {
          name: '比例单位',
          options: ['1:50 (mm)', '1:100 (mm)', '1:200 (mm)', '1:500 (mm)', '实际尺寸 (mm)'],
          defaultValue: '实际尺寸 (mm)'
        },
        {
          name: '图层',
          options: ['A-WALL/A-DOOR/A-WIND 标准', '按原图图层', '简化三图层'],
          defaultValue: 'A-WALL/A-DOOR/A-WIND 标准'
        }
      ]
    }
  },
  {
    id: 'material-list',
    title: '材料清单',
    desc: '从图纸/plan.json 统计工程量与材料表',
    modes: ['general', 'modeling'],
    preset: {
      id: 'quick-material-list',
      category: '快速工具',
      title: '材料清单',
      desc: '从图纸/plan.json 统计工程量与材料表',
      prompt:
        '请基于我上传的图纸或项目 plan.json 统计材料清单与工程量：',
      params: [
        {
          name: '范围',
          options: ['全屋主材', '硬装 only', '硬装+软装', '单项（备注说明）'],
          defaultValue: '全屋主材'
        },
        {
          name: '输出',
          options: ['Excel 清单', 'Word 表格', '对话内表格'],
          defaultValue: 'Excel 清单'
        }
      ]
    }
  },
  {
    id: 'cost-estimate',
    title: '造价估算',
    desc: '按面积/范围出分项造价估算表',
    modes: ['general'],
    preset: {
      id: 'quick-cost-estimate',
      category: '快速工具',
      title: '造价估算',
      desc: '按面积/范围出分项造价估算表',
      prompt:
        '请对我描述的项目做分项造价估算，输出估算表并说明取费假设：',
      params: [
        {
          name: '深度',
          options: ['快速概算', '分项估算', '对标清单计价'],
          defaultValue: '分项估算'
        },
        {
          name: '档位',
          options: ['经济型', '中档', '高品质'],
          defaultValue: '中档'
        }
      ]
    }
  },
  {
    id: 'marketing-copy',
    title: '营销文案',
    desc: '项目卖点提炼，按渠道出推广文案',
    modes: ['general', 'report'],
    preset: {
      id: 'quick-marketing-copy',
      category: '快速工具',
      title: '营销文案',
      desc: '项目卖点提炼，按渠道出推广文案',
      prompt:
        '请基于我提供的项目信息提炼卖点，撰写营销文案：',
      params: [
        {
          name: '渠道',
          options: ['小红书图文', '公众号长文', '朋友圈短文案', '项目推介 PPT 大纲'],
          defaultValue: '小红书图文'
        },
        {
          name: '调性',
          options: ['专业克制', '生活方式', '高端质感', '亲切口语'],
          defaultValue: '专业克制'
        }
      ]
    }
  }
]

/** 给定 composer 模式下应显示的快速芯片 */
export function quickChipsForMode(mode: ComposerMode): QuickChipDef[] {
  return QUICK_CHIPS.filter((c) => c.modes.length === 0 || c.modes.includes(mode))
}
