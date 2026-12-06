import { describe, expect, it } from 'vitest'
import { assertRequestedFoldersApproved } from '../src/main/ipc/settingsFolderGuard'

const approved = new Set(['C:\\picked\\docs'])
const isApproved = (folder: string): boolean => approved.has(folder)

describe('设置目录校验（models:saveSettings）', () => {
  it('已保存目录被清空后，本次经选择器批准仍可保存（德摩根修复）', () => {
    expect(() =>
      assertRequestedFoldersApproved([['C:\\picked\\docs', '']], isApproved)
    ).not.toThrow()
  })

  it('已保存目录被清空且本次未批准时拒绝', () => {
    expect(() =>
      assertRequestedFoldersApproved([['C:\\evil', '']], isApproved)
    ).toThrow(/必须通过系统文件夹选择器/)
  })

  it('目录与已保存值相同则放行（无需再次批准）', () => {
    expect(() =>
      assertRequestedFoldersApproved([['C:\\saved', 'C:\\saved']], () => false)
    ).not.toThrow()
  })

  it('目录变更且未批准时拒绝', () => {
    expect(() =>
      assertRequestedFoldersApproved([['C:\\other', 'C:\\saved']], () => false)
    ).toThrow(/必须通过系统文件夹选择器/)
  })

  it('目录变更但本次已批准则放行', () => {
    expect(() =>
      assertRequestedFoldersApproved([['C:\\picked\\docs', 'C:\\saved']], isApproved)
    ).not.toThrow()
  })

  it('空目录跳过，不触发校验', () => {
    expect(() => assertRequestedFoldersApproved([['', '']], () => false)).not.toThrow()
    expect(() => assertRequestedFoldersApproved([[undefined, undefined]], () => false)).not.toThrow()
  })

  it('documents 目录同样受校验（防越权读根）', () => {
    expect(() => assertRequestedFoldersApproved([['C:\\', '']], () => false)).toThrow(
      /必须通过系统文件夹选择器/
    )
  })
})
