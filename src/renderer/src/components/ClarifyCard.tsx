import React, { useRef, useState } from 'react'
import { ArrowRight, Check, ChevronLeft, ChevronRight, Pencil } from 'lucide-react'
import clsx from 'clsx'
import type { AskAnswer, AskQuestion } from '@shared/protocol'
import { Button } from './ui/Button'
import { Badge } from './ui/Badge'

interface ClarifyCardProps {
  questions: AskQuestion[]
  interaction?: 'host-readiness'
  onSubmit: (answers: AskAnswer[]) => void
}

function setAt<T>(arr: T[], i: number, val: T): T[] {
  return arr.map((x, j) => (j === i ? val : x))
}

/** 100% 对齐原版 TaskDetail/ClarifyCard/index.tsx 多题翻页、单选直通、多选勾选、自由补充与跳过逻辑 */
export const ClarifyCard: React.FC<ClarifyCardProps> = ({
  questions,
  interaction,
  onSubmit
}) => {
  const total = questions.length
  const [pageIndex, setPageIndex] = useState(0)
  const [single, setSingle] = useState<(string | null)[]>(() => questions.map(() => null))
  const [multi, setMulti] = useState<string[][]>(() => questions.map(() => []))
  const [custom, setCustom] = useState<string[]>(() => questions.map(() => ''))
  const answersRef = useRef<AskAnswer[]>(
    questions.map((q) => ({ question: q.question, selected: [] }))
  )
  const finishedRef = useRef(false)

  const waitingForHost = interaction === 'host-readiness'
  const q = questions[pageIndex]
  if (!q) return null

  const isLast = pageIndex === total - 1
  const hasCustom = custom[pageIndex].trim().length > 0
  const canSubmit = hasCustom || (q.type === 'multi_select' && multi[pageIndex].length > 0)

  const buildAnswer = (i: number): AskAnswer => {
    const question = questions[i].question
    const text = custom[i].trim()
    if (text) {
      return { question, selected: [], text }
    }
    if (questions[i].type === 'single_select') {
      const s = single[i]
      return { question, selected: s ? [s] : [] }
    }
    return { question, selected: multi[i] }
  }

  const complete = (answer: AskAnswer): void => {
    if (finishedRef.current) return
    answersRef.current[pageIndex] = answer
    if (isLast) {
      finishedRef.current = true
      onSubmit([...answersRef.current])
    } else {
      setPageIndex(pageIndex + 1)
    }
  }

  /** 翻页/离开本题时把当前题的实时状态落盘到 answersRef，否则多题提交丢前题答案 */
  const persistCurrentPage = (): void => {
    answersRef.current[pageIndex] = buildAnswer(pageIndex)
  }

  const skip = (): void => {
    setCustom((c) => setAt(c, pageIndex, ''))
    setSingle((s) => setAt(s, pageIndex, null))
    setMulti((m) => setAt(m, pageIndex, []))
    complete({ question: q.question, selected: [] })
  }

  const pickSingle = (opt: string): void => {
    if (hasCustom) return
    setSingle((s) => setAt(s, pageIndex, opt))
    complete({ question: q.question, selected: [opt] })
  }

  const toggleMulti = (opt: string): void => {
    if (hasCustom) return
    setMulti((m) => {
      const cur = m[pageIndex]
      return setAt(
        m,
        pageIndex,
        cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt]
      )
    })
  }

  return (
    <div className="px-4 pb-2.5">
      <div className="rounded-2xl border border-brand-border bg-surface shadow-md p-4">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <Badge tone="brand">
              {q.type === 'multi_select' ? '多选澄清' : '需求澄清'}
            </Badge>
            <h4 className="text-[14px] font-semibold text-ink">{q.question}</h4>
          </div>

          {total > 1 && (
            <div className="flex items-center gap-1 text-xs text-subtle-ink shrink-0">
              <button
                type="button"
                disabled={pageIndex === 0}
                onClick={() => {
                  persistCurrentPage()
                  setPageIndex((p) => Math.max(0, p - 1))
                }}
                className="p-1 rounded hover:bg-surface-hover disabled:opacity-30 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="tabular-nums">
                {pageIndex + 1}/{total}
              </span>
              <button
                type="button"
                disabled={isLast}
                onClick={() => {
                  persistCurrentPage()
                  setPageIndex((p) => Math.min(total - 1, p + 1))
                }}
                className="p-1 rounded hover:bg-surface-hover disabled:opacity-30 cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        <div className="grid gap-2 mb-3">
          {q.options.map((opt, idx) => {
            const isSelected =
              q.type === 'single_select'
                ? single[pageIndex] === opt
                : multi[pageIndex].includes(opt)

            return (
              <button
                key={idx}
                type="button"
                disabled={hasCustom}
                onClick={() => (q.type === 'single_select' ? pickSingle(opt) : toggleMulti(opt))}
                className={clsx(
                  'flex items-center gap-3 px-3.5 py-2.5 rounded-xl border text-left text-xs transition-all cursor-pointer',
                  hasCustom && 'opacity-45 cursor-not-allowed',
                  isSelected
                    ? 'border-brand bg-brand-soft text-brand-deep font-medium'
                    : 'border-line bg-surface-muted/60 hover:bg-surface-hover/80 text-secondary-ink'
                )}
              >
                {q.type === 'multi_select' ? (
                  <span
                    className={clsx(
                      'w-4 h-4 rounded flex items-center justify-center border shrink-0',
                      isSelected ? 'bg-brand border-brand text-white' : 'border-line-strong bg-surface'
                    )}
                  >
                    {isSelected && <Check className="w-3 h-3" />}
                  </span>
                ) : (
                  <span className="w-5 h-5 rounded-md bg-surface border border-line text-xs text-subtle-ink flex items-center justify-center font-mono shrink-0">
                    {idx + 1}
                  </span>
                )}
                <span className="flex-1">{opt}</span>
                {q.type === 'single_select' && (
                  <ArrowRight className="w-3.5 h-3.5 text-subtle-ink" />
                )}
              </button>
            )
          })}
        </div>

        {!waitingForHost && (
          <div className="flex items-center gap-2 pt-2 border-t border-line">
            <div className="flex-1 flex items-center gap-2 px-3 py-1.5 rounded-lg border border-line bg-surface-muted focus-within:bg-surface focus-within:border-brand">
              <Pencil className="w-3.5 h-3.5 text-subtle-ink shrink-0" />
              <input
                type="text"
                value={custom[pageIndex]}
                onChange={(e) => setCustom((c) => setAt(c, pageIndex, e.target.value))}
                onKeyDown={(e) => {
                  // IME 组合中（拼音输入回车选词）不当作提交
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Enter' && canSubmit) {
                    e.preventDefault()
                    complete(buildAnswer(pageIndex))
                  }
                }}
                placeholder="或直接输入其他具体要求…"
                className="w-full bg-transparent text-xs text-secondary-ink outline-none"
              />
            </div>

            <Button variant="ghost" size="sm" onClick={skip}>
              跳过
            </Button>

            {(q.type === 'multi_select' || hasCustom) && (
              <Button
                variant="primary"
                size="sm"
                disabled={!canSubmit}
                onClick={() => complete(buildAnswer(pageIndex))}
              >
                {isLast ? '确认提交' : '下一题'}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
