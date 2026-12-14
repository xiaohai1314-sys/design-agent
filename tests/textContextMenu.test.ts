import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, ContextMenuParams } from 'electron'

const { buildFromTemplate, popup } = vi.hoisted(() => ({
  buildFromTemplate: vi.fn(),
  popup: vi.fn()
}))
vi.mock('electron', () => ({ Menu: { buildFromTemplate } }))
import { installTextContextMenu } from '../src/main/textContextMenu'

describe('文本输入右键菜单', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    buildFromTemplate.mockReturnValue({ popup })
  })

  function setup() {
    const on = vi.fn()
    const window = { webContents: { on } } as unknown as BrowserWindow
    installTextContextMenu(window)
    expect(on.mock.calls[0][0]).toBe('context-menu')
    return { window, show: on.mock.calls[0][1] as (event: unknown, params: Partial<ContextMenuParams>) => void }
  }

  it('原生编辑命令跟随当前选区和撤销状态，并在所属窗口弹出', () => {
    const { window, show } = setup()
    const editFlags = { canUndo: true, canRedo: false, canCut: true, canCopy: true, canPaste: true, canSelectAll: true, canDelete: true, canEditRichly: false }
    show({}, { isEditable: true, editFlags })
    const template = buildFromTemplate.mock.calls[0][0]
    expect(template.filter((item: { role?: string }) => item.role).map((item: { role: string; enabled: boolean }) => [item.role, item.enabled])).toEqual([
      ['undo', true], ['redo', false], ['cut', true], ['copy', true], ['paste', true], ['selectAll', true]
    ])
    expect(popup).toHaveBeenCalledWith({ window })
  })

  it('空输入框仍有粘贴入口，选区命令置灰', () => {
    const { show } = setup()
    show({}, { isEditable: true, editFlags: { canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: true, canSelectAll: false, canDelete: false, canEditRichly: false } })
    const template = buildFromTemplate.mock.calls[0][0]
    expect(template.find((item: { role?: string }) => item.role === 'paste').enabled).toBe(true)
    expect(template.find((item: { role?: string }) => item.role === 'cut').enabled).toBe(false)
  })

  it('不介入画布等非文本区域的右键操作', () => {
    const { show } = setup()
    show({}, { isEditable: false })
    expect(buildFromTemplate).not.toHaveBeenCalled()
  })
})
