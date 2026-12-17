import React from 'react'
import { BookOpen, CloudDownload, RefreshCw, Sparkles } from 'lucide-react'
import clsx from 'clsx'
import type { SkillInfo, SkillSyncStateInfo } from '@shared/ipc'
import { EmptyState } from '../ui/EmptyState'

interface SkillsTabProps {
  skills: SkillInfo[]
  brokenSkillCount: number
  skillSync: SkillSyncStateInfo | null
  skillSyncing: boolean
  onRefreshSkills: () => Promise<void>
  runSkillSync: () => Promise<void>
  onSelectPreview: (path: string, title: string) => void
}

export const SkillsTab: React.FC<SkillsTabProps> = ({
  skills,
  brokenSkillCount,
  skillSync,
  skillSyncing,
  onRefreshSkills,
  runSkillSync,
  onSelectPreview
}) => (
          <div className="p-3 space-y-2.5">
            <div className="rounded-xl bg-brand-soft border border-brand-border p-3 space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs text-brand-deep leading-relaxed">
                  {skills.length === 0
                    ? '尚未在技能目录发现可用的本地技能。'
                    : brokenSkillCount > 0
                      ? `已发现 ${skills.length} 个本地技能，其中 ${brokenSkillCount} 个契约不完整、本轮不会被加载（见下方标黄卡片）。`
                      : `以下 ${skills.length} 个本地专业技能已原装挂载至智能体。`}
                  智能体会在命中对应设计场景时自动按需读取对应的{' '}
                  <code className="font-mono">SKILL.md</code> 与执行脚本。
                </p>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void onRefreshSkills()}
                    title="重新扫描本地技能目录（模型自建技能无需重启即可显示）"
                    className="p-1 rounded hover:bg-brand-soft-hover cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-brand" />
                  </button>
                  <button
                    type="button"
                    disabled={skillSyncing}
                    onClick={() => void runSkillSync()}
                    title="从远端技能源检查更新"
                    className="p-1 rounded hover:bg-brand-soft-hover disabled:opacity-50 cursor-pointer"
                  >
                    <CloudDownload
                      className={clsx('w-3.5 h-3.5 text-brand', skillSyncing && 'animate-pulse')}
                    />
                  </button>
                </div>
              </div>
              {skillSync && (
                <div className="text-xs text-brand-deep/80 leading-relaxed">
                  {skillSync.status === 'disabled' && '未配置远端技能源（可选），本地技能已直接生效。'}
                  {skillSync.status === 'idle' && '尚未检查过远端更新。'}
                  {skillSync.status === 'syncing' && '正在检查更新…'}
                  {skillSync.status === 'up-to-date' &&
                    `已是最新${skillSync.lastCheckedAt ? ` · ${new Date(skillSync.lastCheckedAt).toLocaleString()}` : ''}`}
                  {skillSync.status === 'updated' &&
                    `已更新 ${skillSync.updatedFiles.length} 个文件${
                      skillSync.updatedSkills.length > 0 ? `（${skillSync.updatedSkills.join('、')}）` : ''
                    }`}
                  {skillSync.status === 'error' && `同步失败：${skillSync.error ?? '未知错误'}`}
                </div>
              )}
            </div>
            {skills.map((sk) => (
              <div
                key={sk.path}
                className={clsx(
                  'rounded-xl border bg-surface p-3 space-y-1.5 transition-colors',
                  sk.contractBroken
                    ? 'border-amber-300 bg-amber-50/40'
                    : 'border-line hover:border-brand-border'
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Sparkles
                      className={clsx(
                        'w-3.5 h-3.5 shrink-0',
                        sk.contractBroken ? 'text-amber-600' : 'text-brand'
                      )}
                    />
                    <span className="text-xs font-semibold text-ink truncate">{sk.name}</span>
                    {sk.contractBroken && (
                      <span className="shrink-0 text-[11px] px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">
                        契约不完整
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectPreview(sk.path, `${sk.name}/SKILL.md`)}
                    className="inline-flex items-center gap-1 text-xs text-brand hover:underline cursor-pointer shrink-0"
                  >
                    <BookOpen className="w-3 h-3" />
                    <span>查看规则</span>
                  </button>
                </div>
                <p className="text-xs text-muted-ink leading-relaxed">{sk.description}</p>
                {sk.contractBroken && (
                  <div className="text-[11px] text-amber-800 leading-relaxed">
                    缺少工具：{sk.contractBroken.missingTools.join('、') || '（未声明）'}
                    ；该技能本轮不会被加载，请补装对应连接器/工具或联系技能作者更新。
                  </div>
                )}
              </div>
            ))}
            {skills.length === 0 && (
              <EmptyState
                compact
                icon={<Sparkles className="w-4 h-4" />}
                title="尚未发现本地技能"
                description="确认技能目录存在后点右上角刷新；模型用 save_skill 自建的技能无需重启即可显示。"
              />
            )}
          </div>
)
