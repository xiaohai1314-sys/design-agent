import { X } from 'lucide-react'
import { Button } from '../ui/Button'

export interface CharterModalProps {
  draft: string
  onChange: (text: string) => void
  onClose: () => void
  onSave: () => void | Promise<void>
}

/** 项目宪章（DESIGN-AGENT.md）编辑弹窗 */
export function CharterModal({
  draft,
  onChange,
  onClose,
  onSave
}: CharterModalProps): React.JSX.Element {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4">
      <div className="da-modal-enter w-full max-w-xl rounded-modal bg-surface border border-line shadow-modal overflow-hidden flex flex-col">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-line bg-surface-muted/60">
          <div className="text-[15px] font-semibold text-ink">
            项目宪章 (DESIGN-AGENT.md) · 自动注入到本工作区所有智能体对话
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4">
          <textarea
            rows={10}
            value={draft}
            onChange={(e) => onChange(e.target.value)}
            placeholder="可填写项目硬约束、品牌调性、面积指标、出图规范等（Markdown 格式）…"
            className="w-full p-3 rounded-xl border border-line bg-surface-muted/50 text-[13px] font-mono text-ink outline-none focus:bg-surface focus:border-brand resize-y transition-colors"
          />
        </div>
        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-line bg-surface-muted/60">
          <Button variant="secondary" size="sm" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" size="sm" onClick={() => void onSave()}>
            保存 DESIGN-AGENT.md
          </Button>
        </div>
      </div>
    </div>
  )
}
