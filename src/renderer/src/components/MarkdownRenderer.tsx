import React, { useState } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { BookOpen, Check, Copy } from 'lucide-react'
import { ErrorBoundary } from './ErrorBoundary'

/** 规范引用 → 链接：代码块/行内代码里的 <source> 保持原样，不转链接 */
export function prepareCitationLinks(content: string, verifiedCites?: ReadonlySet<string>): string {
  const parts = content.split(/(```[\s\S]*?```|`[^`\n]*`)/g)
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part // 代码片段原样保留
      return part.replace(/<source>([^<]+)<\/source>/g, (_m, cite: string) => {
        const text = cite.trim()
        // encodeURIComponent 不转义括号，而 markdown 链接目标里的裸括号会截断 URL
        const encoded = encodeURIComponent(text).replace(/\(/g, '%28').replace(/\)/g, '%29')
        // 后置门禁：本轮检索没返回过的条号单独标出来，别让它伪装成已核实引用
        const unknown = verifiedCites ? !verifiedCites.has(text) : false
        return `[${text}](regulation://${unknown ? 'unverified' : 'cite'}/${encoded})`
      })
    })
    .join('')
}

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

const MarkdownRendererImpl: React.FC<{
  content: string
  /** 点击正文中的规范引用芯片（<source>cite</source>）时回调，打开 RegulationReaderModal */
  onOpenCitation?: (cite: string) => void
  /**
   * 本轮真正检索到过的条号集合（后置门禁）：不在集合里的 <source> 会标成「未核实」。
   * 不传则全部按已核实渲染（保持旧行为）。
   */
  verifiedCites?: ReadonlySet<string>
}> = ({ content, onOpenCitation, verifiedCites }) => {
  // 规范引用 <source>GB50763-2012-3.9.3</source>：后端要求句末标注，前端先转成
  // regulation://cite/ 链接，否则 react-markdown 把 HTML 原样当文本裸显；
  // 用链接而不是占位符能保留引用在段落内的原位。
  const prepared = onOpenCitation ? prepareCitationLinks(content, verifiedCites) : content

  return (
    <ErrorBoundary name="Markdown 渲染">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        // react-markdown 10 的 defaultUrlTransform 只放行 http/https/mailto 等，
        // 会把 regulation://cite/ 静默清成空串——引用芯片就永远点不开
        urlTransform={(url) =>
          url.startsWith('regulation://cite/') || url.startsWith('regulation://unverified/')
            ? url
            : defaultUrlTransform(url)
        }
        components={{
          code: ({ className, children }) => (
            <CodeBlockWithCopy className={className}>{children}</CodeBlockWithCopy>
          ),
          a: ({ href, children }) => {
            const isUnverified = Boolean(href?.startsWith('regulation://unverified/'))
            if ((href?.startsWith('regulation://cite/') || isUnverified) && onOpenCitation) {
              const prefix = isUnverified ? 'regulation://unverified/' : 'regulation://cite/'
              const raw = href!.slice(prefix.length)
              let cite = raw
              try {
                cite = decodeURIComponent(raw)
              } catch {
                // 编码异常时按原样展示，不能整个渲染崩掉
              }
              return (
                <button
                  type="button"
                  onClick={() => onOpenCitation(cite)}
                  title={
                    isUnverified
                      ? `本轮检索没有返回 ${cite}，该引用可能不准确——点击可查看规范原文核对`
                      : `查看规范原文 ${cite}`
                  }
                  className={
                    isUnverified
                      ? 'inline-flex items-center gap-1 mx-0.5 px-1.5 py-0.5 rounded-full bg-amber-50 border border-amber-300 text-amber-800 hover:bg-amber-100 text-xs font-mono align-middle cursor-pointer'
                      : 'inline-flex items-center gap-1 mx-0.5 px-1.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-100 text-xs font-mono align-middle cursor-pointer'
                  }
                >
                  <BookOpen className="w-3 h-3" />
                  <span>{cite}</span>
                  {isUnverified && <span className="not-italic">未核实</span>}
                </button>
              )
            }
            return <a href={href}>{children}</a>
          }
        }}
      >
        {prepared}
      </ReactMarkdown>
    </ErrorBoundary>
  )
}

/**
 * 输入框每次按键都会让上层重渲染：聊天记录里已完成的回答内容不变，
 * 这里按 props 浅比较跳过整段 Markdown 的重新解析，避免长对话里打字被拖慢。
 */
export const MarkdownRenderer = React.memo(MarkdownRendererImpl)
