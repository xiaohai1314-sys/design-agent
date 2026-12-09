import React, { useMemo, useState } from 'react'
import {
  BookOpenCheck,
  Box,
  ChevronDown,
  Compass,
  FolderOpen,
  Layers,
  Presentation,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
  Wand2,
  X
} from 'lucide-react'
import clsx from 'clsx'
import type { McpConnectorInfo, RecentFileEntry, RegulationStatsResult } from '@shared/ipc'
import type { AgentAttachment, RegulationScope } from '@shared/protocol'
import {
  clearRegulationHistory,
  readRegulationHistory,
  type RegulationHistoryEntry
} from '../regulationHistory'
import {
  FEATURE_CATALOG,
  FEATURE_CATEGORIES,
  FEATURE_FORMS,
  filterFeatures,
  type FeatureCatalogItem
} from '../features/taskForm/compose'
import type { ComposerMode } from '../store/useWorkspaceStore'
import { FeatureCover } from './ui/FeatureCover'
import { Button } from './ui/Button'
import { Badge } from './ui/Badge'
import {
  MCP_APP_THEME,
  McpConnectorTogglePanel,
  probeAndToggleConnector
} from './McpConnectorMenu'

// 模式配置单一来源在 ../modeConfig：图标、标签、标题、占位符都从那里取，此处仅 re-export 保持旧 import 路径可用
export { MODE_TABS, MODE_HEADLINE, MODE_PLACEHOLDER } from '../modeConfig'

export const ReportTemplateSlot: React.FC<{
  templateAtt?: AgentAttachment
  onPickTemplate: () => void
  onClearTemplate: () => void
  onHelperPrompt: () => void
}> = ({ templateAtt, onPickTemplate, onClearTemplate, onHelperPrompt }) => (
  <div className="flex items-center gap-2 mb-2 pb-2 border-b border-line text-xs">
    {templateAtt ? (
      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-brand-soft border border-brand-border text-brand-deep">
        <Presentation className="w-3.5 h-3.5 text-brand shrink-0" />
        <span className="max-w-52 truncate font-medium">{templateAtt.name}</span>
        <button
          type="button"
          onClick={onClearTemplate}
          className="text-brand/70 hover:text-brand-deep cursor-pointer"
          title="移除已选模板"
        >
          <X className="w-3 h-3" />
        </button>
      </div>
    ) : (
      <button
        type="button"
        onClick={onPickTemplate}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-dashed border-line-strong bg-surface-muted text-secondary-ink hover:border-brand hover:text-brand cursor-pointer transition-colors"
      >
        <Presentation className="w-3.5 h-3.5" />
        <span>未选择模板（点此选本地 PPTX）</span>
      </button>
    )}

    <button
      type="button"
      onClick={onHelperPrompt}
      className="px-2.5 py-1 rounded-lg bg-surface-muted hover:bg-surface-hover text-xs text-secondary-ink cursor-pointer transition-colors"
    >
      帮我描述
    </button>
  </div>
)

export const ModelingMcpStrip: React.FC<{
  connectors: McpConnectorInfo[]
  onToggle: (name: string, enabled: boolean) => void
  onRefresh?: (force?: boolean) => Promise<void>
}> = ({ connectors, onToggle, onRefresh }) => {
  const [menuOpen, setMenuOpen] = useState(false)

  const modelingConns = connectors.filter((c) => c.name !== 'computer-use')
  if (modelingConns.length === 0) return null
  const enabledConns = modelingConns.filter((c) => c.enabled)

  const handleCircleClick = async (conn: McpConnectorInfo): Promise<void> => {
    const outcome = await probeAndToggleConnector(conn, onToggle, onRefresh)
    if (outcome === 'plugin-missing') {
      setMenuOpen(true)
    }
  }

  return (
    <div className="relative flex items-center gap-1.5 shrink-0 flex-nowrap">
      {/* 重叠横排圆标栈（点击即时检测：未安装弹顶部「未检测到 xxx」轻提示，已安装直接切换） */}
      <div className="group/mcp flex items-center -space-x-1.5 hover:space-x-1 transition-all duration-150 shrink-0 flex-nowrap py-0.5">
        {modelingConns.map((conn) => {
          const theme = MCP_APP_THEME[conn.name] ?? {
            bg: 'bg-shade-raised',
            short: conn.label.slice(0, 2).toUpperCase(),
            fg: 'text-white'
          }
          const stateLabel = conn.hostRunning
            ? '运行中 · 点击切换'
            : conn.hostInstalled
              ? conn.enabled
                ? '已安装 · 已启用'
                : '已安装 · 点击启用'
              : '未检测到此软件'
          return (
            <button
              key={conn.name}
              type="button"
              onClick={() => void handleCircleClick(conn)}
              title={`${conn.label}（${stateLabel}）`}
              className={clsx(
                'relative w-6 h-6 rounded-full flex items-center justify-center text-[9px] font-bold tracking-tight transition-all cursor-pointer shrink-0 select-none',
                theme.bg,
                theme.fg,
                conn.enabled
                  ? 'ring-2 ring-emerald-500 ring-offset-1 opacity-100 z-10 scale-105 shadow-xs'
                  : conn.hostInstalled
                    ? 'ring-2 ring-surface opacity-85 hover:opacity-100 hover:scale-110 hover:z-20'
                    : 'ring-2 ring-surface opacity-45 grayscale-[60%] hover:opacity-90 hover:grayscale-0 hover:scale-110 hover:z-20'
              )}
            >
              <span>{theme.short}</span>
              {conn.enabled && (
                <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-500 ring-1 ring-surface" />
              )}
            </button>
          )
        })}
      </div>

      <button
        type="button"
        onClick={() => {
          const next = !menuOpen
          setMenuOpen(next)
          if (next) void Promise.resolve(onRefresh?.(true)).catch(() => {})
        }}
        title="查看或切换三维建模 / CAD 连接器"
        className={clsx(
          'inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0',
          enabledConns.length > 0
            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium hover:bg-emerald-100/80'
            : 'text-secondary-ink hover:bg-surface-hover hover:text-ink'
        )}
      >
        <span>
          {enabledConns.length === 1
            ? enabledConns[0].label.replace(/连接器|MCP/g, '').trim()
            : enabledConns.length > 1
              ? `已连 ${enabledConns.length} 项`
              : '连接软件'}
        </span>
        <ChevronDown className="w-3 h-3 opacity-70" />
      </button>

      {menuOpen && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
          <div className="absolute left-0 bottom-10 z-40">
            <McpConnectorTogglePanel
              connectors={connectors}
              onToggle={onToggle}
              onRefresh={onRefresh}
              title="连接器"
            />
          </div>
        </>
      )}
    </div>
  )
}

export const RegulationScopeStrip: React.FC<{
  scope: 'comprehensive' | 'retrieve' | 'qa'
  onChange: (scope: 'comprehensive' | 'retrieve' | 'qa') => void
}> = ({ scope, onChange }) => {
  const items: Array<{ id: 'comprehensive' | 'retrieve' | 'qa'; label: string; hint: string }> = [
    { id: 'comprehensive', label: '综合', hint: '检索→核验→登记证据后作答，带条文引用' },
    { id: 'retrieve', label: '规范检索', hint: '只查本地规范库并列出条文，不调用模型' },
    { id: 'qa', label: 'AI规范问答', hint: '普通对话，可自由追问，不强制登记证据' }
  ]
  return (
    <div className="flex items-center gap-1">
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          title={it.hint}
          onClick={() => onChange(it.id)}
          className={clsx(
            'px-2.5 py-1 rounded-full text-xs border transition-colors cursor-pointer',
            scope === it.id
              ? 'bg-brand text-white border-brand font-medium'
              : 'bg-surface text-secondary-ink border-line hover:border-brand-border hover:text-brand'
          )}
        >
          {it.label}
        </button>
      ))}
    </div>
  )
}

const REG_SCOPE_LABEL: Record<RegulationScope, string> = {
  comprehensive: '综合',
  retrieve: '规范检索',
  qa: 'AI问答'
}

/** 最近查询：只记录问题与入口，点击回填输入框，不缓存回答正文 */
const RegulationHistoryPanel: React.FC<{
  onPick: (question: string, scope: RegulationScope) => void
}> = ({ onPick }) => {
  const [items, setItems] = React.useState<RegulationHistoryEntry[]>(() => readRegulationHistory())
  if (items.length === 0) return null
  return (
    <div className="rounded-card border border-line bg-surface p-4 space-y-2 shadow-2xs">
      <div className="flex items-center justify-between">
        <span className="text-[14px] font-semibold text-ink">最近查询</span>
        <button
          type="button"
          onClick={() => {
            clearRegulationHistory()
            setItems([])
          }}
          className="text-xs text-muted-ink hover:text-rose-600 cursor-pointer transition-colors"
        >
          清空
        </button>
      </div>
      <div className="space-y-1">
        {items.slice(0, 8).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onPick(item.question, item.scope)}
            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-surface-hover transition-colors cursor-pointer"
          >
            <span className="shrink-0 px-1.5 py-0.5 rounded bg-brand-soft text-brand text-[11px]">
              {REG_SCOPE_LABEL[item.scope]}
            </span>
            <span className="truncate text-xs text-ink">{item.question}</span>
            <span className="ml-auto shrink-0 text-[11px] text-subtle-ink">
              {new Date(item.createdAt).toLocaleDateString('zh-CN')}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

const REG_PRESET_POOL = [
  { mode: '规范检索', q: '建筑防火通用规范 GB 55037 关于疏散楼梯间净宽和梯段最小净宽的要求' },
  { mode: '规范检索', q: '建筑内部装修设计防火规范 GB 50222 对公共建筑墙面及吊顶燃烧性能等级的规定' },
  { mode: '规范检索', q: '住宅项目规范 GB 55038-2025 关于厨房、卫生间最小使用面积和净高的规定' },
  { mode: '综合', q: '多层办公建筑的袋形走道最大长度、疏散门开启方向和无障碍卫生间轮椅回转直径是多少？' },
  { mode: '综合', q: '餐饮店厨房与就餐区装修材料的燃烧性能等级（A/B1/B2）有哪些强制性要求？' },
  { mode: '综合', q: '无障碍建筑与室内设计中坡道最大坡度、扶手高度及抓杆安装尺寸的标准要求' },
  { mode: '规范检索', q: '民用建筑工程室内环境污染控制标准对甲醛、TVOC 等限量指标与验收条件要求' },
  { mode: 'AI规范问答', q: '老旧商业建筑改造做室内公共空间时，消防审核重点核查哪几类平面和材料条文？' },
  { mode: '综合', q: '中小学教学楼走廊净宽、栏杆安全高度及防攀爬构造的强制条文要求' }
]

const MODELING_PILLS = [
  { label: '图片转 CAD', code: 'B3.1', prompt: '请根据我上传的户型图/平面图提取轴网与空间尺寸并转化为规范 CAD/DXF 平面图：' },
  { label: '组件复刻', code: 'B3.6', prompt: '请根据参考图在已连接的建模软件中构建精细家具/构件三维模型：' },
  { label: '照图建模', code: 'B3.5', prompt: '请根据我的参考图与空间尺寸，在已连接的三维建模软件中还原空间建筑结构与主要体块：' },
  { label: '局部改模型', code: 'B3.8', prompt: '请结合当前建模场景或局部修改需求，对三维模型进行局部精细调整与替换：' }
]

export interface QuickPresetSceneConfig {
  id: string
  targetHost?: string
  params: Array<{ name: string; options: string[]; defaultValue: string }>
  values: Record<string, string>
}

const LIVING_ROOM_PRESET_PACKS: Array<{
  title: string
  styleLabel: string
  dimsLabel: string
  desc: string
  prompt: string
  presetScene: QuickPresetSceneConfig
}> = [
  {
    title: '现代极简 · 住宅客厅',
    styleLabel: '现代极简',
    dimsLabel: '4800×6400×2900',
    desc: 'L型布艺沙发+岩板木格栅电视墙+双眼皮吊顶灯槽+阳台推拉门',
    prompt:
      '请使用预置参数化建模包 living-room-modeling-v1 在 SketchUp 中直接生成一套现代极简风格住宅客厅三维精模（4800×6400×2900mm，含硬装吊顶、家具软装与主视角场景）。',
    presetScene: {
      id: 'living-room-modeling-v1',
      targetHost: 'sketchup',
      params: [
        { name: '预置包', options: ['living-room-modeling-v1'], defaultValue: 'living-room-modeling-v1' },
        { name: '建模软件', options: ['SketchUp'], defaultValue: 'SketchUp' },
        { name: '风格', options: ['现代极简', '新中式', '侘寂原木', '轻奢商业'], defaultValue: '现代极简' },
        { name: '尺寸规格', options: ['4800×6400×2900', '5200×7000×3000', '4500×6000×2800'], defaultValue: '4800×6400×2900' }
      ],
      values: {
        预置包: 'living-room-modeling-v1',
        建模软件: 'SketchUp',
        风格: '现代极简',
        尺寸规格: '4800×6400×2900'
      }
    }
  },
  {
    title: '新中式 · 禅意客厅',
    styleLabel: '新中式',
    dimsLabel: '5200×7000×3000',
    desc: '胡桃木实木格栅+素白肌理漆+山水意境挂画+大尺度客厅组团',
    prompt:
      '请使用预置参数化建模包 living-room-modeling-v1 在 SketchUp 中直接生成一套新中式风格住宅客厅三维模型（5200×7000×3000mm，胡桃木格栅背景与禅意软装）。',
    presetScene: {
      id: 'living-room-modeling-v1',
      targetHost: 'sketchup',
      params: [
        { name: '预置包', options: ['living-room-modeling-v1'], defaultValue: 'living-room-modeling-v1' },
        { name: '建模软件', options: ['SketchUp'], defaultValue: 'SketchUp' },
        { name: '风格', options: ['现代极简', '新中式', '侘寂原木', '轻奢商业'], defaultValue: '新中式' },
        { name: '尺寸规格', options: ['4800×6400×2900', '5200×7000×3000', '4500×6000×2800'], defaultValue: '5200×7000×3000' }
      ],
      values: {
        预置包: 'living-room-modeling-v1',
        建模软件: 'SketchUp',
        风格: '新中式',
        尺寸规格: '5200×7000×3000'
      }
    }
  },
  {
    title: '侘寂原木 · 温润起居室',
    styleLabel: '侘寂原木',
    dimsLabel: '4500×6000×2800',
    desc: '暖米微水泥肌理+原木橡木护墙与地板+亚麻织物+景观阳台',
    prompt:
      '请使用预置参数化建模包 living-room-modeling-v1 在 SketchUp 中直接生成一套侘寂原木风格客厅三维模型（4500×6000×2800mm，原木地板与亚麻布艺沙发组合）。',
    presetScene: {
      id: 'living-room-modeling-v1',
      targetHost: 'sketchup',
      params: [
        { name: '预置包', options: ['living-room-modeling-v1'], defaultValue: 'living-room-modeling-v1' },
        { name: '建模软件', options: ['SketchUp'], defaultValue: 'SketchUp' },
        { name: '风格', options: ['现代极简', '新中式', '侘寂原木', '轻奢商业'], defaultValue: '侘寂原木' },
        { name: '尺寸规格', options: ['4800×6400×2900', '5200×7000×3000', '4500×6000×2800'], defaultValue: '4500×6000×2800' }
      ],
      values: {
        预置包: 'living-room-modeling-v1',
        建模软件: 'SketchUp',
        风格: '侘寂原木',
        尺寸规格: '4500×6000×2800'
      }
    }
  }
]

export const ModeEcosystemPanel: React.FC<{
  mode: ComposerMode
  quickScenes: Array<{ title: string; desc: string; prompt: string; featureCode?: string }>
  recentFiles: RecentFileEntry[]
  regulationStats: RegulationStatsResult | null
  onOpenCatalogFeature: (code: string) => void
  onOpenAllToolbox: () => void
  onQuickPrompt: (
    prompt: string,
    toolTitle?: string,
    autoSend?: boolean,
    presetScene?: QuickPresetSceneConfig
  ) => void
  onPickTemplate: () => void
  onSelectLocalTemplate: (file: RecentFileEntry) => void
  onOpenRegulationSettings: () => void
  onOpenRegulationLibrary: () => void
  onPickRegulationHistory: (question: string, scope: RegulationScope) => void
  onRefreshRegulationStats: () => void
}> = ({
  mode,
  quickScenes,
  recentFiles,
  regulationStats,
  onOpenCatalogFeature,
  onOpenAllToolbox,
  onQuickPrompt,
  onPickTemplate,
  onSelectLocalTemplate,
  onOpenRegulationSettings,
  onOpenRegulationLibrary,
  onPickRegulationHistory,
  onRefreshRegulationStats
}) => {
  const [imgCat, setImgCat] = useState<string>('生图')
  const [imgSearch, setImgSearch] = useState('')
  const [regSeed, setRegSeed] = useState(0)

  const imageModeFeatures = useMemo(
    () => filterFeatures(FEATURE_CATALOG, imgCat, imgSearch),
    [imgCat, imgSearch]
  )
  const reportFeatures = useMemo(
    () => FEATURE_CATALOG.filter((f) => f.category === '汇报'),
    []
  )
  const localPptTemplates = useMemo(
    () => recentFiles.filter((f) => /\.(pptx|potx)$/i.test(f.name)),
    [recentFiles]
  )
  const regCards = useMemo(() => {
    const out: typeof REG_PRESET_POOL = []
    for (let i = 0; i < 6; i++) {
      out.push(REG_PRESET_POOL[(regSeed + i) % REG_PRESET_POOL.length])
    }
    return out
  }, [regSeed])

  if (mode === 'general') {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {quickScenes.map((sc, i) => (
            <button
              key={i}
              type="button"
              onClick={() =>
                sc.featureCode
                  ? onOpenCatalogFeature(sc.featureCode)
                  : onQuickPrompt(sc.prompt, sc.title, false)
              }
              className="group p-4 rounded-card da-card-surface text-left cursor-pointer space-y-1.5"
            >
              <div className="flex items-center justify-between text-[14px] font-semibold text-ink group-hover:text-brand transition-colors">
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-brand" />
                  <span>{sc.title}</span>
                </span>
                <span className="text-xs text-muted-ink group-hover:text-brand font-normal transition-colors">
                  打开表单 →
                </span>
              </div>
              <p className="text-[13px] text-muted-ink leading-relaxed">{sc.desc}</p>
            </button>
          ))}
        </div>
        <div className="flex justify-center">
          <button
            type="button"
            onClick={onOpenAllToolbox}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full border border-line bg-surface hover:border-brand-border hover:bg-brand-soft hover:text-brand text-xs font-medium text-secondary-ink transition-colors cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5" />
            <span>浏览全部 {FEATURE_CATALOG.length} 项专业设计工作流与表单 →</span>
          </button>
        </div>
      </div>
    )
  }

  if (mode === 'image') {
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1 flex-wrap">
            {FEATURE_CATEGORIES.filter((c) => c !== '全部').map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setImgCat(cat)}
                className={clsx(
                  'px-3 py-1 rounded-full text-xs transition-colors cursor-pointer',
                  imgCat === cat
                    ? 'bg-brand text-white font-medium shadow-2xs'
                    : 'text-secondary-ink hover:bg-surface hover:text-ink'
                )}
              >
                {cat}
              </button>
            ))}
          </div>
          <div className="relative w-48">
            <Search className="w-3.5 h-3.5 text-muted-ink absolute left-3 top-2" />
            <input
              type="text"
              value={imgSearch}
              onChange={(e) => setImgSearch(e.target.value)}
              placeholder="搜索生图或工作流…"
              className="w-full pl-8 pr-3 py-1.5 rounded-full border border-line bg-surface text-xs text-ink placeholder:text-subtle-ink outline-none focus:border-brand"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {imageModeFeatures.map((item: FeatureCatalogItem) => {
            const reqCount = FEATURE_FORMS[item.featureCode]?.fields?.filter((f) => f.required).length ?? 0
            return (
              <button
                key={item.featureCode}
                type="button"
                onClick={() => onOpenCatalogFeature(item.featureCode)}
                className="group p-3.5 rounded-card da-card-surface text-left cursor-pointer flex flex-col gap-1.5"
              >
                <FeatureCover cover={item.cover} alt={item.title} />
                <div className="flex items-center justify-between text-xs">
                  <Badge tone="brand">{item.category} · {item.featureCode}</Badge>
                  <span className="text-muted-ink">{reqCount} 项必填</span>
                </div>
                <div className="text-[14px] font-semibold text-ink group-hover:text-brand transition-colors">
                  {item.title}
                </div>
                <p className="text-[13px] text-muted-ink leading-relaxed line-clamp-2">
                  {item.description}
                </p>
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  if (mode === 'modeling') {
    const recommendedCodes = ['B3.1', 'B3.5', 'B3.6', 'B3.8']
    const modelingCards = recommendedCodes
      .map((code) => FEATURE_CATALOG.find((f) => f.featureCode === code))
      .filter((x): x is FeatureCatalogItem => Boolean(x))
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-center gap-2 flex-wrap">
          {MODELING_PILLS.map((pill) => (
            <button
              key={pill.code}
              type="button"
              onClick={() => onQuickPrompt(pill.prompt, pill.label, false)}
              className="px-3.5 py-1.5 rounded-full border border-line bg-surface hover:border-brand-border hover:bg-brand-soft hover:text-brand text-xs text-secondary-ink font-medium cursor-pointer transition-colors"
            >
              {pill.label}
            </button>
          ))}
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-xs font-medium text-secondary-ink">
              预置参数化建模包（极速直出 SketchUp · 确定性 Ruby 工程，无需现写几何代码）
            </span>
            <span className="text-xs px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200/70 text-emerald-700 font-medium">
              已就绪 · living-room-modeling-v1
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {LIVING_ROOM_PRESET_PACKS.map((pack) => (
              <button
                key={pack.title}
                type="button"
                onClick={() => onQuickPrompt(pack.prompt, '照图建模', false, pack.presetScene)}
                className="group p-3.5 rounded-card border border-emerald-200/80 bg-surface text-left hover:border-emerald-400 hover:shadow-sm transition-all cursor-pointer space-y-1.5"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 font-medium">
                    SketchUp · {pack.styleLabel}
                  </span>
                  <span className="text-muted-ink font-mono text-xs">{pack.dimsLabel}</span>
                </div>
                <div className="text-[14px] font-semibold text-ink group-hover:text-emerald-700 transition-colors">
                  {pack.title}
                </div>
                <p className="text-[13px] text-muted-ink line-clamp-2 leading-relaxed">{pack.desc}</p>
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-muted-ink px-0.5">
            常用建模场景（点击展开结构化参数表单）
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {modelingCards.map((card) => (
              <button
                key={card.featureCode}
                type="button"
                onClick={() => onOpenCatalogFeature(card.featureCode)}
                className="group p-3.5 rounded-card da-card-surface text-left cursor-pointer space-y-1.5"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="px-1.5 py-0.5 rounded bg-brand-soft text-brand font-medium">
                    {card.featureCode === 'B3.1' ? '2D / CAD' : '3D / MCP'}
                  </span>
                  <Box className="w-3.5 h-3.5 text-muted-ink group-hover:text-brand transition-colors" />
                </div>
                <div className="text-[14px] font-semibold text-ink group-hover:text-brand transition-colors">
                  {card.title}
                </div>
                <p className="text-[13px] text-muted-ink line-clamp-2 leading-relaxed">
                  {card.description}
                </p>
              </button>
            ))}
          </div>
        </div>
      </div>
    )
  }

  if (mode === 'report') {
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-end gap-2 flex-wrap">
          <button
            type="button"
            onClick={onPickTemplate}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-line bg-surface hover:border-brand-border hover:bg-brand-soft hover:text-brand text-xs font-medium text-secondary-ink cursor-pointer transition-colors"
          >
            <Upload className="w-3.5 h-3.5 text-brand" />
            <span>本地模板 (.pptx/.potx)</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <button
            type="button"
            onClick={onPickTemplate}
            className="p-4 rounded-card border border-dashed border-line-strong bg-surface/60 hover:bg-brand-soft/60 hover:border-brand text-center flex flex-col items-center justify-center gap-1.5 cursor-pointer transition-colors min-h-24"
          >
            <Upload className="w-4 h-4 text-brand" />
            <span className="text-xs font-medium text-ink">选择本机 PPTX / POTX 模板</span>
            <span className="text-xs text-muted-ink">基于自有母版风格生成汇报文件</span>
          </button>

          {localPptTemplates.slice(0, 2).map((tpl) => (
            <button
              key={tpl.path}
              type="button"
              onClick={() => onSelectLocalTemplate(tpl)}
              className="group p-3.5 rounded-card da-card-surface text-left flex flex-col justify-between gap-1.5 cursor-pointer min-h-24"
            >
              <Badge tone="success">最近使用模板</Badge>
              <div className="text-[14px] font-semibold text-ink truncate group-hover:text-brand transition-colors">
                {tpl.name}
              </div>
              <div className="text-xs text-muted-ink truncate">{tpl.path}</div>
            </button>
          ))}

          {reportFeatures.map((rf) => (
            <button
              key={rf.featureCode}
              type="button"
              onClick={() => onOpenCatalogFeature(rf.featureCode)}
              className="group p-3.5 rounded-card da-card-surface text-left flex flex-col gap-1.5 cursor-pointer min-h-24"
            >
              <div className="flex items-center justify-between text-xs">
                <Badge tone="brand">汇报工作流 · {rf.featureCode}</Badge>
                <Presentation className="w-3.5 h-3.5 text-muted-ink group-hover:text-brand transition-colors" />
              </div>
              <div className="text-[14px] font-semibold text-ink group-hover:text-brand transition-colors">
                {rf.title}
              </div>
              <p className="text-[13px] text-muted-ink line-clamp-2 leading-relaxed">
                {rf.description}
              </p>
            </button>
          ))}
        </div>
      </div>
    )
  }

  // regulation mode
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-secondary-ink">试试这样问</span>
          <button
            type="button"
            onClick={() => setRegSeed((s) => (s + 3) % REG_PRESET_POOL.length)}
            className="inline-flex items-center gap-1 text-xs text-muted-ink hover:text-brand cursor-pointer transition-colors"
          >
            <RefreshCw className="w-3 h-3" />
            <span>换一换</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {regCards.map((rc, i) => (
            <button
              key={i}
              type="button"
              onClick={() => onQuickPrompt(rc.q, '建筑规范检索与合规核查', false)}
              className="group p-3.5 rounded-card da-card-surface text-left cursor-pointer space-y-1"
            >
              <div className="text-xs text-muted-ink font-medium">{rc.mode}</div>
              <div className="text-xs text-ink leading-relaxed line-clamp-2 group-hover:text-brand transition-colors">
                {rc.q}
              </div>
            </button>
          ))}
        </div>
      </div>

      <RegulationHistoryPanel onPick={onPickRegulationHistory} />

      {/* 真实本地规范知识库统计卡片（只展示本机实际存在的文件与索引条文数） */}
      <div className="rounded-card border border-line bg-surface p-4 space-y-3 shadow-2xs">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-ink">
            <Compass className="w-4 h-4 text-brand" />
            <span>本地规范知识库</span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="xs"
              onClick={onOpenRegulationLibrary}
              className="border-brand-border bg-brand-soft text-brand hover:bg-brand-soft-hover"
            >
              <BookOpenCheck className="w-3 h-3" />
              <span>浏览规范库</span>
            </Button>
            {regulationStats?.folderPath && (
              <Button
                variant="secondary"
                size="xs"
                onClick={() => void window.designAgent.shell.openPath(regulationStats.folderPath)}
              >
                <FolderOpen className="w-3 h-3" />
                <span>打开规范目录</span>
              </Button>
            )}
            <Button
              variant="secondary"
              size="xs"
              onClick={() => onRefreshRegulationStats()}
              title="重新统计规范库文件数、条文数与最后更新时间"
            >
              <RefreshCw className="w-3 h-3" />
              <span>重新扫描</span>
            </Button>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => {
                onOpenRegulationSettings()
                onRefreshRegulationStats()
              }}
              className="border-brand-border bg-brand-soft text-brand hover:bg-brand-soft-hover"
            >
              设置目录
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
          <div className="rounded-xl bg-surface-muted border border-line/80 px-3 py-2.5">
            <div className="text-xs text-muted-ink">本地规范文件数</div>
            <div className="text-base font-semibold text-ink tabular-nums mt-0.5">
              {regulationStats?.fileCount ?? 0} 份
            </div>
          </div>
          <div className="rounded-xl bg-surface-muted border border-line/80 px-3 py-2.5">
            <div className="text-xs text-muted-ink">已收录 JSON 条文 / 文档</div>
            <div className="text-base font-semibold text-ink tabular-nums mt-0.5">
              {regulationStats?.chunkCount ?? 0} 项
            </div>
          </div>
          <div className="rounded-xl bg-surface-muted border border-line/80 px-3 py-2.5 col-span-2 sm:col-span-1">
            <div className="text-xs text-muted-ink">支持本地扩展格式</div>
            <div className="text-xs text-secondary-ink font-mono mt-1">.json / .md / .txt / .pdf / .docx / .html</div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 text-xs text-muted-ink">
          <span>
            {regulationStats?.updatedAt
              ? `资料最后更新：${new Date(regulationStats.updatedAt).toLocaleString()}`
              : '尚未读取到资料更新时间'}
          </span>
          <span>规范更新后无需手动重建，检索时会自动更新索引</span>
        </div>

        {regulationStats && regulationStats.sampleFiles.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {regulationStats.sampleFiles.map((fname) => (
              <span
                key={fname}
                className="px-2 py-0.5 rounded-md bg-surface-muted border border-line text-xs text-secondary-ink"
              >
                {fname}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
