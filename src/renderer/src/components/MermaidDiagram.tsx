import React, { useEffect, useId, useState } from 'react'
import mermaid from 'mermaid'

let mermaidInited = false
function ensureMermaid(): void {
  if (!mermaidInited) {
    mermaid.initialize({
      startOnLoad: false,
      theme: 'neutral',
      securityLevel: 'strict'
    })
    mermaidInited = true
  }
}

/** Mermaid 渲染单独成文件并按需加载：避免 mermaid 打包进首屏 */
export const MermaidDiagram: React.FC<{ chart: string }> = ({ chart }) => {
  const uid = useId().replace(/[:]/g, '_')
  const [svg, setSvg] = useState<string>('')
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    ensureMermaid()
    mermaid
      .render(`mmd_${uid}_${Date.now()}`, chart)
      .then((res) => {
        if (!cancelled) {
          setSvg(res.svg)
          setErr(null)
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e))
      })
    return () => {
      cancelled = true
    }
  }, [chart, uid])

  if (err) {
    return (
      <pre className="p-3 rounded-xl bg-zinc-900 text-zinc-100 text-xs overflow-x-auto">{chart}</pre>
    )
  }

  return (
    <div
      className="my-2 p-3 rounded-card border border-line bg-surface overflow-x-auto flex justify-center"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}
