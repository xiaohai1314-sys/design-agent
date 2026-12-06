import { useCallback, useRef } from 'react'
import type { CanvasEdge, CanvasNode, CanvasView } from './canvasModel'
import { saveCanvasViewLocal, serializeCanvas } from './canvasModel'

export interface CanvasPersistenceTarget {
  key: string
  scope: 'task' | 'global'
  rootDir?: string
}

export interface CanvasPersistenceOptions {
  getTarget: () => CanvasPersistenceTarget
  getNodes: () => CanvasNode[]
  getEdges: () => CanvasEdge[]
  getView: () => CanvasView
  onResult: (ok: boolean, error?: string) => void
  onSaved: () => void
}

/** 串行化画布保存：旧保存不覆盖新状态，generation 切换后旧结果不再回写 UI。 */
export function useCanvasPersistence(opts: CanvasPersistenceOptions): {
  flush: () => void
  markDirty: () => void
  isDirty: () => boolean
  nextGeneration: () => number
  nextVersion: () => number
  isCurrentVersion: (version: number) => boolean
  markLoadedVersion: (version: number) => void
  generationRef: React.MutableRefObject<number>
} {
  const chainRef = useRef<Promise<void>>(Promise.resolve())
  const generationRef = useRef(0)
  const versionRef = useRef(0)
  const loadedVersionRef = useRef(0)
  const dirtyRef = useRef(false)
  // opts 每次渲染都是新对象；用 ref 承接，保证 flush 引用稳定，避免卸载清理在每帧都触发落盘
  const optsRef = useRef(opts)
  optsRef.current = opts

  const flush = useCallback(() => {
    const o = optsRef.current
    const target = o.getTarget()
    if (!target.key) return
    const generation = generationRef.current
    const version = ++versionRef.current
    const payload = {
      version: 2 as const,
      nodes: o.getNodes(),
      edges: o.getEdges(),
      view: o.getView(),
      updatedAt: Date.now()
    }
    saveCanvasViewLocal(target.key, payload.view)
    const raw = serializeCanvas(payload)
    chainRef.current = chainRef.current
      .then(async () => {
        const res = await window.designAgent.canvas.save({
          scope: target.scope,
          rootDir: target.rootDir,
          raw
        })
        if (generation !== generationRef.current || version < loadedVersionRef.current) return
        loadedVersionRef.current = version
        o.onResult(Boolean(res.ok), res.ok ? undefined : res.error)
        if (res.ok) {
          dirtyRef.current = false
          o.onSaved()
        }
      })
      .catch((err) => {
        if (generation !== generationRef.current) return
        o.onResult(false, err instanceof Error ? err.message : String(err))
      })
  }, [])

  return {
    flush,
    markDirty: () => { dirtyRef.current = true },
    isDirty: () => dirtyRef.current,
    nextGeneration: () => ++generationRef.current,
    nextVersion: () => ++versionRef.current,
    isCurrentVersion: (version: number) => versionRef.current === version,
    markLoadedVersion: (version: number) => { loadedVersionRef.current = version },
    generationRef
  }
}
