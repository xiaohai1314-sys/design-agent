import React from 'react'
import { BrainCircuit, RefreshCw } from 'lucide-react'
import { MarkdownRenderer } from '../MarkdownRenderer'
import { EmptyState } from '../ui/EmptyState'

interface MemoryTabProps {
  projectId?: string | null
  memoryState: { memory: string; decisions: string }
  setMemoryState: React.Dispatch<React.SetStateAction<{ memory: string; decisions: string }>>
}

export const MemoryTab: React.FC<MemoryTabProps> = ({
  projectId,
  memoryState,
  setMemoryState
}) => {
  return projectId ? (
          <div className="p-3 space-y-3">
            <div className="flex items-center justify-between px-2.5 py-2 rounded-xl bg-indigo-50/70 border border-indigo-100 text-xs text-indigo-900">
              <span className="flex items-center gap-1.5">
                <BrainCircuit className="w-3.5 h-3.5 text-indigo-600" />
                <span>项目记忆由自动蒸馏器在每轮结束后沉淀，跨会话自动生效</span>
              </span>
              <button
                type="button"
                onClick={() => void window.designAgent.projects.readMemory(projectId).then(setMemoryState)}
                className="p-1 rounded hover:bg-indigo-100 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="rounded-xl border border-line bg-surface p-3 space-y-2">
              <div className="text-xs font-semibold text-ink">关键决策记录 (project_decisions.md)</div>
              {memoryState.decisions ? (
                <div className="design-agent-markdown text-xs">
                  <MarkdownRenderer content={memoryState.decisions} />
                </div>
              ) : (
                <div className="text-xs text-subtle-ink">暂无自动蒸馏的项目决策记录</div>
              )}
            </div>

            {memoryState.memory && (
              <div className="rounded-xl border border-line bg-surface p-3 space-y-2">
                <div className="text-xs font-semibold text-ink">长期记忆索引 (memory.md)</div>
                <div className="design-agent-markdown text-xs">
                  <MarkdownRenderer content={memoryState.memory} />
                </div>
              </div>
            )}
          </div>
  ) : (
          <div className="p-3">
            <EmptyState
              compact
              icon={<BrainCircuit className="w-4 h-4" />}
              title="当前对话未关联项目空间"
              description="项目记忆与决策记录按项目归档；把对话归入某个项目后即可在这里查看，也可以切回「文件」页签浏览工作区。"
            />
          </div>
  )
}
