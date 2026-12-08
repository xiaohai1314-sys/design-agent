import { useCallback, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { CalibrationLayerPreviewResult } from '@shared/ipc'

export type FullLayerVectorsMap = Record<
  string,
  { segments: Array<[number, number, number, number]>; total: number }
>

/**
 * Step 2 按需拉取图层全量矢量：与图层预览共用请求序号（previewReqRef），
 * 快速切换图幅后旧图幅的矢量结果不再写进新图幅。
 */
export function useLayerVectors(params: {
  layerPreview: CalibrationLayerPreviewResult | null
  rootDir?: string
  previewReqRef: MutableRefObject<number>
  setError: Dispatch<SetStateAction<string | null>>
}): {
  fullLayerVectors: FullLayerVectorsMap
  setFullLayerVectors: Dispatch<SetStateAction<FullLayerVectorsMap>>
  loadingFullLayer: string | null
  setLoadingFullLayer: Dispatch<SetStateAction<string | null>>
  fetchFullLayerVectors: (layerName: string) => Promise<void>
} {
  const { layerPreview, rootDir, previewReqRef, setError } = params
  const [fullLayerVectors, setFullLayerVectors] = useState<FullLayerVectorsMap>({})
  const [loadingFullLayer, setLoadingFullLayer] = useState<string | null>(null)

  const fetchFullLayerVectors = useCallback(
    async (layerName: string) => {
      if (!layerPreview || fullLayerVectors[layerName] || loadingFullLayer === layerName) return
      const seq = previewReqRef.current
      setLoadingFullLayer(layerName)
      try {
        const res = await window.designAgent.calibration.layerVectors({
          filePath: layerPreview.file,
          frame: layerPreview.frame,
          layer: layerName,
          rootDir
        })
        if (seq !== previewReqRef.current) return
        setFullLayerVectors((prev) => ({
          ...prev,
          [layerName]: { segments: res.segments, total: res.total }
        }))
      } catch (err) {
        if (seq !== previewReqRef.current) return
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (seq === previewReqRef.current) {
          setLoadingFullLayer((cur) => (cur === layerName ? null : cur))
        }
      }
    },
    [layerPreview, fullLayerVectors, loadingFullLayer, rootDir, previewReqRef, setError]
  )

  return {
    fullLayerVectors,
    setFullLayerVectors,
    loadingFullLayer,
    setLoadingFullLayer,
    fetchFullLayerVectors
  }
}
