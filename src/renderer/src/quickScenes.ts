/** App.tsx 首页的快速场景常量（原 App.tsx 内联，拆出以缩小文件体积） */

import type { LucideIcon } from 'lucide-react'
import { Compass, FileSpreadsheet, Sparkles, Wand2 } from 'lucide-react'

export const QUICK_SCENES: Array<{
  title: string
  featureCode: string
  desc: string
  prompt: string
  icon: LucideIcon
}> = [
  {
    title: 'AI 空间方案策划',
    featureCode: 'B2.1',
    desc: '基于任务书、CAD 或现状资料完成功能分区、动线分析与概念方案',
    prompt:
      '请帮我根据项目任务条件做一份空间概念设计与功能动线分析方案，如果有缺失的核心设计边界请先向我确认。',
    icon: Compass
  },
  {
    title: 'CAD 图纸深度解析',
    featureCode: 'B3.1',
    desc: '调用本地 cad.py 提取图幅、图层、房间尺寸与标高，支持右侧交互框选批注',
    prompt:
      '请读取我上传的 CAD 图纸（.dwg/.dxf），先列出图幅总览与主要空间尺寸指标，并检查是否存在天正对象或缺失项。',
    icon: FileSpreadsheet
  },
  {
    title: 'SketchUp / Blender 建模联动',
    featureCode: 'B3.6',
    desc: '开启下方软件连接器后，直接驱动本机 SketchUp 或 Blender 生成三维体块',
    prompt:
      '请检查当前已启用的三维建模软件连接器状态，并帮我创建一个现代极简客厅的基础墙体与沙发岛台体块模型。',
    icon: Sparkles
  },
  {
    title: '建筑规范检索与效果图精修',
    featureCode: 'C1.2',
    desc: '支持本地建筑规范知识库条文核验与 13 类室内/建筑效果图生成改图',
    prompt:
      '请帮我检索无障碍卫生间轮椅回转空间和抓杆尺寸的国家与北京规范要求，并附上条文引用。',
    icon: Wand2
  }
]
