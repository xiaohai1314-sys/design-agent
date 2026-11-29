import clsx, { type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/** 合并 class：clsx 处理条件，tailwind-merge 让调用方的 className 能覆盖组件变体里的同类工具类。 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
