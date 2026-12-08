import React, { useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'

/** 带明文/密文切换的 Key 输入框 */
export function SecretInput(props: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  className?: string
}): React.JSX.Element {
  const [show, setShow] = useState(false)
  return (
    <div className="relative">
      <input
        type={show ? 'text' : 'password'}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        placeholder={props.placeholder}
        className={`${props.className ?? ''} pr-9`}
      />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        aria-label={show ? '隐藏 Key' : '显示 Key'}
        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-subtle-ink hover:text-secondary-ink cursor-pointer"
      >
        {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
      </button>
    </div>
  )
}
