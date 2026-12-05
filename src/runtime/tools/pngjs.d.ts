/** pngjs 无自带类型声明，这里只声明本项目用到的最小表面（PNG 读写）。 */
declare module 'pngjs' {
  export class PNG {
    constructor(options?: { width?: number; height?: number })
    width: number
    height: number
    data: Buffer
    static sync: {
      read: (buf: Buffer | Uint8Array) => PNG
      write: (png: PNG) => Buffer
    }
  }
}
