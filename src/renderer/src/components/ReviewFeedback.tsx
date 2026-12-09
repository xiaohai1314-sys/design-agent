import { useState } from 'react'

/**
 * 审图「未通过」判定的用户反馈：确认问题 / 标记误杀。
 * 记录落在用户数据目录，用于统计闸门误杀率（工作包二）。
 */
export function ReviewFeedback({
  imagePath,
  issues,
  taskId,
  callId
}: {
  imagePath: string
  issues: string[]
  taskId?: string
  callId?: string
}): React.JSX.Element {
  const [sent, setSent] = useState<'false-positive' | 'confirmed' | null>(null)

  const submit = async (verdict: 'false-positive' | 'confirmed'): Promise<void> => {
    if (sent) return
    const res = await window.designAgent.reviews.submitFeedback({
      imagePath,
      verdict,
      issues,
      ...(taskId ? { taskId } : {}),
      ...(callId ? { callId } : {})
    })
    if (res.ok) setSent(verdict)
  }

  return (
    <div className="flex items-center gap-2 flex-wrap pt-1.5 border-t border-line/60">
      <span className="text-muted-ink">这条判定：</span>
      {sent ? (
        <span className="text-emerald-700">已记录（{sent === 'false-positive' ? '误杀' : '确认问题'}）</span>
      ) : (
        <>
          <button
            type="button"
            onClick={() => void submit('false-positive')}
            className="cursor-pointer rounded-md border border-line bg-surface px-2 py-0.5 text-secondary-ink hover:text-rose-600 hover:border-rose-200"
          >
            标记误杀
          </button>
          <button
            type="button"
            onClick={() => void submit('confirmed')}
            className="cursor-pointer rounded-md border border-line bg-surface px-2 py-0.5 text-secondary-ink hover:text-emerald-700 hover:border-emerald-200"
          >
            确认问题
          </button>
        </>
      )}
    </div>
  )
}
