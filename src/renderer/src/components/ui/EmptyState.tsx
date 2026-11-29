import React from 'react'
import { cn } from '../../lib/cn'

export const EmptyState: React.FC<{
  icon: React.ReactNode
  title: string
  description?: string
  action?: React.ReactNode
  compact?: boolean
  className?: string
}> = ({ icon, title, description, action, compact = false, className }) => (
  <div
    className={cn(
      'flex flex-col items-center justify-center text-center rounded-card border border-dashed border-line-strong bg-surface-muted/70',
      compact ? 'px-4 py-6 gap-2' : 'px-6 py-12 gap-2.5',
      className
    )}
  >
    <div
      className={cn(
        'rounded-xl bg-brand-soft text-brand flex items-center justify-center border border-brand-border/70',
        compact ? 'w-9 h-9' : 'w-11 h-11'
      )}
    >
      {icon}
    </div>
    <div className={cn('font-semibold text-ink', compact ? 'text-xs' : 'text-[13px]')}>{title}</div>
    {description && (
      <p className="text-xs text-muted-ink max-w-sm leading-relaxed">{description}</p>
    )}
    {action && <div className="pt-1">{action}</div>}
  </div>
)

export const SkeletonLines: React.FC<{ rows?: number; className?: string }> = ({
  rows = 4,
  className
}) => (
  <div className={cn('space-y-2.5 animate-pulse', className)}>
    {Array.from({ length: rows }).map((_, idx) => (
      <div
        key={idx}
        className={cn(
          'h-3.5 rounded-md bg-line/70',
          idx === 0 ? 'w-1/2' : idx === rows - 1 ? 'w-2/3' : 'w-full'
        )}
      />
    ))}
  </div>
)
