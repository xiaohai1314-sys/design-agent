import { useEffect, useState } from 'react'

/**
 * 交付图卡「局部修改」直开标注弹窗：监听全局事件，返回待编辑的图片路径。
 * 与智能体发起的 ask_image_edit 互斥（同一弹窗，先到先占）。
 * 从 App.tsx 抽出，控制其 900 行预算（ADR #13）。
 */
export function useDirectImageEditPath(): [string | null, (p: string | null) => void] {
  const [path, setPath] = useState<string | null>(null)
  useEffect(() => {
    const onOpen = (e: Event): void => {
      const p = (e as CustomEvent<{ imagePath?: string }>).detail?.imagePath
      if (p) setPath(p)
    }
    window.addEventListener('design-agent:open-image-edit', onOpen)
    return () => window.removeEventListener('design-agent:open-image-edit', onOpen)
  }, [])
  return [path, setPath]
}
