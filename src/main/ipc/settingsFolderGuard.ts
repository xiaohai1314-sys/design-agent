import { samePath } from '@shared/workspacePaths'

export type RequestedFolder = readonly [
  folder: string | undefined,
  configuredPath: string | undefined
]

/**
 * 校验设置页提交的目录：与已保存目录相同，或本次经系统文件夹选择器批准，二者满足其一即可。
 * 注意是「或」——configuredPath 为空（曾被清空）时，只要本次已批准仍必须放行。
 */
export function assertRequestedFoldersApproved(
  requested: readonly RequestedFolder[],
  isApproved: (folder: string) => boolean
): void {
  for (const [folder, configuredPath] of requested) {
    if (!folder?.trim()) continue
    if (!(configuredPath?.trim() && samePath(configuredPath, folder)) && !isApproved(folder)) {
      throw new Error(`模型设置目录必须通过系统文件夹选择器选中：${folder}`)
    }
  }
}
