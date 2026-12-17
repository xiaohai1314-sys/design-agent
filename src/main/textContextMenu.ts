import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'

/** 文本输入使用原生编辑命令，保留 Chromium 的选区、撤销栈及 paste 事件。 */
export function installTextContextMenu(window: BrowserWindow): void {
  window.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable) return
    const flags = params.editFlags
    const template: MenuItemConstructorOptions[] = [
      { label: '撤销', role: 'undo', enabled: flags.canUndo },
      { label: '重做', role: 'redo', enabled: flags.canRedo },
      { type: 'separator' },
      { label: '剪切', role: 'cut', enabled: flags.canCut },
      { label: '复制', role: 'copy', enabled: flags.canCopy },
      { label: '粘贴', role: 'paste', enabled: flags.canPaste },
      { type: 'separator' },
      { label: '全选', role: 'selectAll', enabled: flags.canSelectAll }
    ]
    Menu.buildFromTemplate(template).popup({ window })
  })
}
