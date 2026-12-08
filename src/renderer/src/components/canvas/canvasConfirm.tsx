import React from 'react'
import { createRoot } from 'react-dom/client'

/**
 * 应用内确认弹窗（替代 window.confirm：不阻塞渲染线程、样式与应用一致）。
 * 返回 Promise<boolean>；Esc / 点遮罩 = 取消，Enter = 确认。
 */
export function confirmInApp(opts: {
  title: string
  message: string
  confirmText?: string
  cancelText?: string
}): Promise<boolean> {
  return new Promise((resolve) => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    let settled = false
    const done = (v: boolean): void => {
      if (settled) return
      settled = true
      window.removeEventListener('keydown', onKey, true)
      root.unmount()
      host.remove()
      resolve(v)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        done(false)
      } else if (e.key === 'Enter') {
        e.stopPropagation()
        done(true)
      }
    }
    window.addEventListener('keydown', onKey, true)
    root.render(
      <div
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) done(false)
        }}
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 10000,
          background: 'rgba(0,0,0,0.35)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center'
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          style={{
            width: 420,
            maxWidth: 'calc(100vw - 48px)',
            background: 'var(--bg-elevated, var(--bg, #fff))',
            color: 'var(--text, inherit)',
            border: '1px solid var(--border, rgba(0,0,0,0.12))',
            borderRadius: 12,
            boxShadow: '0 12px 40px rgba(0,0,0,0.25)',
            padding: '18px 20px 16px',
            fontSize: 13
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 10 }}>{opts.title}</div>
          <div
            style={{
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              maxHeight: 220,
              overflow: 'auto',
              opacity: 0.85,
              lineHeight: 1.6,
              marginBottom: 16
            }}
          >
            {opts.message}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button
              type="button"
              className="px-4 py-2 rounded-control text-sm text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer"
              onClick={() => done(false)}
            >
              {opts.cancelText ?? '取消'}
            </button>
            <button
              type="button"
              className="px-4 py-2 rounded-control bg-brand text-white text-sm font-medium hover:bg-brand-hover cursor-pointer"
              autoFocus
              onClick={() => done(true)}
            >
              {opts.confirmText ?? '确认'}
            </button>
          </div>
        </div>
      </div>
    )
  })
}
