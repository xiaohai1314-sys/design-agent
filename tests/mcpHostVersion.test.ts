import { describe, expect, it } from 'vitest'
import { parseHostVersion } from '../src/main/mcpManager'

describe('parseHostVersion（Revit 版本识别）', () => {
  it('从标准安装路径解析 Revit 年份', () => {
    expect(parseHostVersion('revit', 'C:\\Program Files\\Autodesk\\Revit 2024\\Revit.exe')).toEqual({
      value: 2024,
      label: '2024'
    })
  })

  it('低于 2023 的 Revit 也能解析出年份，供最低版本提示', () => {
    expect(parseHostVersion('revit', 'C:\\Program Files\\Autodesk\\Revit 2022\\Revit.exe')).toEqual({
      value: 2022,
      label: '2022'
    })
  })

  it('路径不含年份时返回 null（按支持处理）', () => {
    expect(parseHostVersion('revit', 'C:\\Program Files\\Autodesk\\Revit\\Revit.exe')).toBeNull()
  })
})
