import clsx, { type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      radius: ['chip', 'control', 'card', 'modal'],
      shadow: ['modal']
    }
  }
})

/** 合并 class：clsx 处理条件，tailwind-merge 让调用方的 className 能覆盖组件变体里的同类工具类（含自定义圆角与阴影 token）。 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
