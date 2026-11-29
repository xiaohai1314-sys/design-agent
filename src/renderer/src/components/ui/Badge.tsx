import React from 'react'
import { cn } from '../../lib/cn'

export type BadgeTone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger'

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-surface-hover text-muted-ink border-line',
  brand: 'bg-brand-soft text-brand border-brand-border',
  success: 'bg-emerald-50 text-emerald-700 border-emerald-200/80',
  warning: 'bg-amber-50 text-amber-800 border-amber-200/80',
  danger: 'bg-rose-50 text-rose-700 border-rose-200/80'
}

export const Badge: React.FC<{
  tone?: BadgeTone
  className?: string
  children: React.ReactNode
}> = ({ tone = 'neutral', className, children }) => (
  <span
    className={cn(
      'inline-flex items-center gap-1 px-2 py-0.5 rounded-chip border text-[11px] font-medium leading-tight',
      TONE_CLASSES[tone],
      className
    )}
  >
    {children}
  </span>
)
