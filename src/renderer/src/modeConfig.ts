import {
  BookOpenCheck,
  Box,
  Image as ImageIcon,
  MessageSquare,
  Presentation
} from 'lucide-react'
import type { ComposerMode } from './store/useWorkspaceStore'

/**
 * 模式配置单一来源：图标、标签、首页标题/副标题、输入框占位符都在这里定义。
 * WorkspaceModeHome（首页胶囊）与 WorkspaceSidebar（侧栏导航）都从这份配置取，
 * 消除此前两套图标各自维护、改一处漏一处的状态（对齐知末 HOME_MODES + NAV_ENTRY_ICONS 的做法）。
 */
export interface ModeConfigEntry {
  id: ComposerMode
  label: string
  /** 首页模式胶囊与侧栏共用同一图标组件 */
  icon: React.FC<{ className?: string }>
  headline: { title: string; subtitle: string }
  placeholder: string
}

export const MODE_CONFIG: Record<ComposerMode, ModeConfigEntry> = {
  general: {
    id: 'general',
    label: '通用',
    icon: MessageSquare,
    headline: {
      title: '有什么空间设计、图纸解析或三维建模任务？',
      subtitle: '支持多轮规划、CAD 框选批注、3D 视口打点、7 大设计软件 MCP 联动与本地规范核验'
    },
    placeholder: '给智能体发消息… (Enter 发送，Shift+Enter 换行)'
  },
  image: {
    id: 'image',
    label: '生图',
    icon: ImageIcon,
    headline: {
      title: '描绘空间画面或上传底图，即刻出图',
      subtitle: '支持文生概念意向、白模直出效果图、局部涂抹改图与平立剖填彩（推荐 DeepSeek + 生图 API）'
    },
    placeholder: '描述你想生成的空间画面、材质光影，或拖入 CAD / 白模底图开始出图…'
  },
  modeling: {
    id: 'modeling',
    label: '建模',
    icon: Box,
    headline: {
      title: '一切皆有可能',
      subtitle: '直连本机 SketchUp / 3ds Max / Rhino / Blender / MultiCAD，按尺度构建三维体块与构件'
    },
    placeholder: '拖入图纸、参考图或模型，或直接描述要构建的空间尺度与三维体块…'
  },
  report: {
    id: 'report',
    label: '汇报',
    icon: Presentation,
    headline: {
      title: '把设计方案，整理成一份好 PPT',
      subtitle: '支持选择本机 .pptx/.potx 模板，自动生成图文混排可编辑汇报并在右侧工作台逐页微调'
    },
    placeholder: '先选择下方或本地 PPTX 模板，然后描述汇报结构与内容，或点「帮我描述」…'
  },
  regulation: {
    id: 'regulation',
    label: '查规范',
    icon: BookOpenCheck,
    headline: {
      title: '国标、行标、地方规范一站查',
      subtitle: '优先检索本地规范知识库（PDF / DOCX / HTML / JSON），严格带条文号与原文依据回答'
    },
    placeholder: '输入要查询的建筑/消防/无障碍/装修规范问题，如：建筑内部装修设计防火规范…'
  }
}

/** 首页模式胶囊顺序 */
export const MODE_TABS: Array<{ id: ComposerMode; label: string; icon: React.FC<{ className?: string }> }> =
  (Object.values(MODE_CONFIG) as ModeConfigEntry[]).map(({ id, label, icon }) => ({ id, label, icon }))

export const MODE_HEADLINE: Record<ComposerMode, { title: string; subtitle: string }> = Object.fromEntries(
  (Object.values(MODE_CONFIG) as ModeConfigEntry[]).map((m) => [m.id, m.headline])
) as Record<ComposerMode, { title: string; subtitle: string }>

export const MODE_PLACEHOLDER: Record<ComposerMode, string> = Object.fromEntries(
  (Object.values(MODE_CONFIG) as ModeConfigEntry[]).map((m) => [m.id, m.placeholder])
) as Record<ComposerMode, string>
