import { useState, type ClipboardEvent, type DragEvent } from 'react'
import type { AgentAttachment } from '@shared/protocol'

const PICK_PREVIEWABLE =
  /\.(dwg|dxf|skp|3dm|glb|gltf|obj|fbx|stl|ply|dae|3ds|blend|max|pdf|xlsx|xls|docx|pptx)$/i
const ATTACH_PREVIEWABLE =
  /\.(dwg|dxf|skp|3dm|glb|gltf|obj|fbx|stl|ply|dae|3ds|blend|max|pdf|xlsx|xls|docx|pptx|png|jpg|jpeg|webp)$/i
const IMAGE_EXTS = /\.(png|jpg|jpeg|webp|gif|bmp|svg)$/i

/**
 * 附件状态与四个入口（选文件 / 拖拽 / 粘贴 / 程序追加）。
 * 从 App.tsx 抽出，控制其 900 行预算（ADR #13）。
 */
export function useAttachmentHandlers(params: {
  rootDir?: string
  openFilePreview: (path: string, name: string) => void
  setDragOver?: (v: boolean) => void
}) {
  const { rootDir, openFilePreview, setDragOver } = params
  const [attachments, setAttachments] = useState<AgentAttachment[]>([])

  const appendAttachedFiles = (items: AgentAttachment[], autoPreview = true): void => {
    if (items.length === 0) return
    setAttachments((prev) => {
      const existing = new Set(prev.map((p) => p.path))
      return [...prev, ...items.filter((p) => !existing.has(p.path))]
    })
    if (!autoPreview) return
    const firstPreviewable = items.find((p) => ATTACH_PREVIEWABLE.test(p.name))
    if (firstPreviewable) {
      openFilePreview(firstPreviewable.path, firstPreviewable.name)
    }
  }

  const handlePickFiles = async (role?: 'project_material' | 'ppt_template'): Promise<void> => {
    const picked = await window.designAgent.agent.pickFiles()
    if (picked.length > 0) {
      const withRole = role ? picked.map((p) => ({ ...p, role })) : picked
      setAttachments((prev) => {
        const existing = new Set(prev.map((p) => p.path))
        return [...prev, ...withRole.filter((p) => !existing.has(p.path))]
      })
      const firstPreviewable = withRole.find((p) => PICK_PREVIEWABLE.test(p.name))
      if (firstPreviewable) {
        openFilePreview(firstPreviewable.path, firstPreviewable.name)
      }
    }
  }

  const handleDropFiles = async (e: DragEvent): Promise<void> => {
    e.preventDefault()
    setDragOver?.(false)
    const files = Array.from(e.dataTransfer.files)
    if (files.length === 0) return
    const mapped: AgentAttachment[] = []
    for (const file of files) {
      const filePath = (await window.designAgent.app?.getPathForFile(file)) || ''
      if (!filePath) continue
      mapped.push({
        path: filePath,
        name: file.name,
        kind: IMAGE_EXTS.test(file.name) ? 'image' : 'file',
        size: file.size
      })
    }
    appendAttachedFiles(mapped)
  }

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const items = Array.from(e.clipboardData?.items ?? [])
    const imgItem = items.find((it) => it.type.startsWith('image/'))
    if (!imgItem) return
    const blob = imgItem.getAsFile()
    if (!blob) return
    e.preventDefault()
    const reader = new FileReader()
    reader.onload = async () => {
      const dataUrl = String(reader.result ?? '')
      const b64 = dataUrl.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '')
      if (!b64) return
      const att = await window.designAgent.agent.writeTempImage({
        base64: b64,
        name: `clipboard_${Date.now()}.png`,
        rootDir
      })
      appendAttachedFiles([att])
    }
    reader.readAsDataURL(blob)
  }

  return {
    attachments,
    setAttachments,
    appendAttachedFiles,
    handlePickFiles,
    handleDropFiles,
    handlePaste
  }
}
