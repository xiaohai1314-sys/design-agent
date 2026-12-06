import React, { useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { Check, Copy } from 'lucide-react'
import { ErrorBoundary } from './ErrorBoundary'

// mermaid 单独成 chunk，只有出现 mermaid 代码块时才加载
const MermaidDiagram = React.lazy(() =>
  import('./MermaidDiagram').then((m) => ({ default: m.MermaidDiagram }))
)

const CodeBlockWithCopy: React.FC<{ className?: string; children: React.ReactNode }> = ({
  className,
  children
}) => {
  const [copied, setCopied] = useState(false)
  const rawText = String(children ?? '').replace(/\n$/, '')
  const langMatch = /language-([a-z0-9_-]+)/i.exec(className ?? '')
  const lang = langMatch?.[1]?.toLowerCase() ?? ''

  if (lang === 'mermaid') {
    return (
      <ErrorBoundary name="Mermaid 图表">
        <React.Suspense
          fallback={
            <pre className="p-3 rounded-xl bg-zinc-900 text-zinc-100 text-xs overflow-x-auto">{rawText}</pre>
          }
        >
          <MermaidDiagram chart={rawText} />
        </React.Suspense>
      </ErrorBoundary>
    )
  }

  const isInline = !className && !rawText.includes('\n')
  if (isInline) {
    return (
      <code className="px-1.5 py-0.5 rounded-chip bg-surface-hover text-secondary-ink font-mono text-[0.9em]">
        {children}
      </code>
    )
  }

  return (
    <div className="relative group my-2 rounded-xl overflow-hidden border border-zinc-800 bg-zinc-950">
      <div className="flex items-center justify-between px-3 py-1.5 bg-zinc-900 border-b border-zinc-800 text-xs text-zinc-400">
        <span className="font-mono">{lang || 'text'}</span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(rawText)
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          }}
          className="inline-flex items-center gap-1 hover:text-white cursor-pointer"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="p-3 text-xs font-mono text-zinc-100 overflow-x-auto leading-relaxed m-0">
        <code>{rawText}</code>
      </pre>
    </div>
  )
}

export const MarkdownRenderer: React.FC<{ content: string }> = ({ content }) => {
  return (
    <ErrorBoundary name="Markdown 渲染">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          code: ({ className, children }) => (
            <CodeBlockWithCopy className={className}>{children}</CodeBlockWithCopy>
          )
        }}
      >
        {content}
      </ReactMarkdown>
    </ErrorBoundary>
  )
}
