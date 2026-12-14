import React from 'react'
import { AppWindow, Box, DoorOpen, MousePointer2, PenLine, Type } from 'lucide-react'
import type { Tool } from './planReviewShared'

export const TOOLS: Array<{
  id: Tool
  label: string
  key: string
  icon: React.ComponentType<{ className?: string }>
}> = [
  { id: 'select', label: '选择 / 拖动', key: 'V', icon: MousePointer2 },
  { id: 'wall', label: '画墙', key: 'W', icon: PenLine },
  { id: 'door', label: '加门', key: 'D', icon: DoorOpen },
  { id: 'window', label: '加窗', key: 'N', icon: AppWindow },
  { id: 'column', label: '加柱', key: 'C', icon: Box },
  { id: 'room', label: '房间名', key: 'R', icon: Type }
]
