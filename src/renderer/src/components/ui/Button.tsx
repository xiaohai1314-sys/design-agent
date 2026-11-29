import React from 'react'
import { cn } from '../../lib/cn'

export type ButtonVariant = 'primary' | 'dark' | 'secondary' | 'ghost' | 'danger'
export type ButtonSize = 'xs' | 'sm' | 'md'

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: 'bg-brand text-white border border-brand hover:bg-brand-hover shadow-2xs',
  dark: 'bg-shade-strong text-white border border-shade-strong hover:bg-shade-raised shadow-2xs',
  secondary: 'bg-surface text-secondary-ink border border-line hover:bg-surface-hover hover:border-line-strong',
  ghost: 'bg-transparent text-muted-ink border border-transparent hover:bg-surface-hover hover:text-ink',
  danger: 'bg-surface text-rose-600 border border-rose-200 hover:bg-rose-50 hover:border-rose-300'
}

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'px-2 py-1 text-[11px] rounded-chip gap-1',
  sm: 'px-2.5 py-1.5 text-xs rounded-control gap-1.5',
  md: 'px-3.5 py-2 text-[13px] rounded-control gap-1.5'
}

export const Button: React.FC<ButtonProps> = ({
  variant = 'secondary',
  size = 'sm',
  type = 'button',
  className,
  ...rest
}) => (
  <button
    type={type}
    className={cn(
      'inline-flex items-center justify-center font-medium transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30',
      VARIANT_CLASSES[variant],
      SIZE_CLASSES[size],
      className
    )}
    {...rest}
  />
)
