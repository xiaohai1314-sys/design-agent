import React from 'react'
import clsx from 'clsx'
import { Compass, FolderPlus, MessageSquare, ShieldCheck, X } from 'lucide-react'
import type { ProjectSummary, RecentFileEntry, RegulationStatsResult } from '@shared/ipc'
import { MODE_HEADLINE, MODE_TABS, ModeEcosystemPanel } from '../WorkspaceModeHome'
import { QUICK_SCENES } from '../../quickScenes'
import type { ComposerMode } from '../../store/useWorkspaceStore'

/** 首页（会话为空）视图：原 App.tsx isHomeEmpty 分支整体外移，只搬家不改行为 */
export const HomeView: React.FC<{
  headline: { title: string; subtitle: string }
  composerMode: ComposerMode
  setComposerMode: (m: ComposerMode) => void
  hasApiKey: boolean
  openSettingsAt: (tab?: 'llm' | 'regulation') => void
  sendError: string | null
  setSendError: (v: string | null) => void
  setDiagnosticsOpen: (v: boolean) => void
  composerCard: React.ReactNode
  activeProj: ProjectSummary | undefined
  handleCreateProject: () => void
  permissionMode: string
  setPermissionMode: (v: 'default' | 'auto') => void
  tasks: Array<{ id: string; title: string }>
  projects: ProjectSummary[]
  activeProjectId: string | null
  setActiveView: (v: 'chat' | 'calibration' | 'toolbox') => void
  selectTask: (id: string) => void
  setActiveProjectId: (id: string) => void
  onOpenCatalogFeature: (code: string) => void
  setInitialToolboxCode: (v: string | null) => void
  recentFiles: RecentFileEntry[]
  regulationStats: RegulationStatsResult | null
  onQuickPrompt: (
    p: string,
    toolTitle: string | undefined,
    autoSend: boolean | undefined,
    presetScene?: import('../WorkspaceModeHome').QuickPresetSceneConfig
  ) => void
  onPickTemplate: () => void
  onSelectLocalTemplate: (rf: RecentFileEntry) => void
  onOpenRegulationSettings: () => void
  onRefreshRegulationStats: () => void
}> = (props) => {
  const {
    headline,
    composerMode,
    setComposerMode,
    hasApiKey,
    openSettingsAt,
    sendError,
    setSendError,
    setDiagnosticsOpen,
    composerCard,
    activeProj,
    handleCreateProject,
    permissionMode,
    setPermissionMode,
    tasks,
    projects,
    activeProjectId,
    setActiveView,
    selectTask,
    setActiveProjectId,
    onOpenCatalogFeature,
    setInitialToolboxCode,
    recentFiles,
    regulationStats,
    onQuickPrompt,
    onPickTemplate,
    onSelectLocalTemplate,
    onOpenRegulationSettings,
    onRefreshRegulationStats
  } = props

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-5 py-9">
      <div className="max-w-[840px] mx-auto space-y-5">
        <div className="text-center space-y-2 pt-1">
          <h1 className="text-[26px] font-semibold tracking-tight text-ink leading-snug">
            {headline.title}
          </h1>
          <p className="text-[14px] text-muted-ink">{headline.subtitle}</p>
        </div>

        {/* 顶部 5 大模式切换胶囊（通用 / 生图 / 建模 / 汇报 / 查规范） */}
        <div className="flex items-center justify-center gap-1.5 flex-wrap">
          {MODE_TABS.map((m) => {
            const Icon = m.icon
            const active = composerMode === m.id
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setComposerMode(m.id)}
                className={clsx(
                  'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[13px] border transition-all cursor-pointer',
                  active
                    ? 'bg-surface border-brand-border text-brand font-semibold shadow-2xs'
                    : 'bg-transparent border-transparent text-secondary-ink hover:text-ink hover:bg-surface-hover/80'
                )}
              >
                <Icon className="w-4 h-4" />
                <span>{m.label}</span>
              </button>
            )
          })}
          <button
            type="button"
            onClick={() => setActiveView('calibration')}
            title="进入独立全屏图纸校准台（体检分幅、图层悬停映射、平立剖校准、精修与导出分层 DXF）"
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[13px] border border-brand-border bg-brand-soft text-brand font-semibold hover:bg-brand hover:text-white hover:border-brand transition-all cursor-pointer shadow-2xs"
          >
            <Compass className="w-4 h-4" />
            <span>图纸校准台</span>
          </button>
        </div>

        {!hasApiKey && (
          <div className="rounded-card border border-amber-200 bg-amber-50/90 px-4 py-3 flex items-center justify-between gap-3 text-xs text-amber-900">
            <span>
              开始对话前，请先配置模型 API Key（可在输入框右下角点击「请配置模型」直接选用已识别配置）。
            </span>
            <button
              type="button"
              onClick={() => openSettingsAt('llm')}
              className="px-3.5 py-1.5 rounded-lg bg-brand text-white hover:bg-brand-hover font-medium shrink-0 cursor-pointer transition-colors"
            >
              立即配置
            </button>
          </div>
        )}

        {sendError && (
          <div className="rounded-card border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 flex items-center justify-between gap-2">
            <span>{sendError}</span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setDiagnosticsOpen(true)}
                className="text-rose-600 hover:text-rose-800 underline underline-offset-2 cursor-pointer"
              >
                查看诊断
              </button>
              <button
                type="button"
                onClick={() => setSendError(null)}
                className="text-rose-500 hover:text-rose-800 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2.5">
          {composerCard}
          <div className="flex items-center gap-4 px-2 text-xs text-muted-ink">
            <button
              type="button"
              onClick={handleCreateProject}
              className="inline-flex items-center gap-1.5 hover:text-ink cursor-pointer transition-colors"
              title="绑定或切换当前项目目录"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>{activeProj ? `项目：${activeProj.name}` : '进入项目工作'}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                setPermissionMode(permissionMode === 'auto' ? 'default' : 'auto')
              }
              className={clsx(
                'inline-flex items-center gap-1 cursor-pointer transition-colors',
                permissionMode === 'auto'
                  ? 'text-amber-700 font-medium'
                  : 'text-secondary-ink hover:text-ink'
              )}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{permissionMode === 'auto' ? '完全访问' : '默认权限'}</span>
            </button>
          </div>
        </div>

        {(tasks.length > 0 || projects.length > 0) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {tasks.length > 0 && (
              <section className="da-card-surface rounded-card p-3 space-y-1">
                <div className="flex items-center justify-between px-1 pb-0.5">
                  <span className="text-xs font-semibold text-muted-ink">最近任务</span>
                  <span className="text-[11px] text-subtle-ink tabular-nums">{tasks.length} 条</span>
                </div>
                {tasks.slice(0, 5).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setActiveView('chat')
                      selectTask(t.id)
                    }}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded-control text-left text-[13px] text-secondary-ink hover:bg-surface hover:text-ink transition-colors cursor-pointer"
                  >
                    <MessageSquare className="w-3.5 h-3.5 text-muted-ink shrink-0" />
                    <span className="truncate flex-1">{t.title}</span>
                  </button>
                ))}
              </section>
            )}
            {projects.length > 0 && (
              <section className="da-card-surface rounded-card p-3 space-y-1">
                <div className="flex items-center justify-between px-1 pb-0.5">
                  <span className="text-xs font-semibold text-muted-ink">项目空间</span>
                  <span className="text-[11px] text-subtle-ink tabular-nums">{projects.length} 个</span>
                </div>
                {projects.slice(0, 5).map((proj) => (
                  <button
                    key={proj.id}
                    type="button"
                    onClick={() => {
                      setActiveView('chat')
                      setActiveProjectId(proj.id)
                    }}
                    title={proj.folderPath}
                    className={clsx(
                      'w-full flex items-center gap-2 px-2 py-1.5 rounded-control text-left text-[13px] transition-colors cursor-pointer',
                      activeProjectId === proj.id
                        ? 'text-brand font-medium bg-surface'
                        : 'text-secondary-ink hover:bg-surface hover:text-ink'
                    )}
                  >
                    <FolderPlus className="w-3.5 h-3.5 text-muted-ink shrink-0" />
                    <span className="truncate flex-1">{proj.name}</span>
                  </button>
                ))}
              </section>
            )}
          </div>
        )}

        <div className="pt-2">
          <ModeEcosystemPanel
            mode={composerMode}
            quickScenes={QUICK_SCENES}
            recentFiles={recentFiles}
            regulationStats={regulationStats}
            onOpenCatalogFeature={onOpenCatalogFeature}
            onOpenAllToolbox={() => {
              setInitialToolboxCode(null)
              setActiveView('toolbox')
            }}
            onQuickPrompt={onQuickPrompt}
            onPickTemplate={onPickTemplate}
            onSelectLocalTemplate={onSelectLocalTemplate}
            onOpenRegulationSettings={onOpenRegulationSettings}
            onRefreshRegulationStats={onRefreshRegulationStats}
          />
        </div>
      </div>
    </div>
  )
}
