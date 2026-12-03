declare module 'pngjs' {
  export interface PngData {
    width: number
    height: number
    data: Buffer
  }
  export interface PngOptions {
    width?: number
    height?: number
    fill?: boolean
    [key: string]: unknown
  }
  export class PNG implements PngData {
    width: number
    height: number
    data: Buffer
    constructor(options?: PngOptions)
    static sync: {
      read(buffer: Buffer, options?: Record<string, unknown>): PngData
      write(png: PngData, options?: Record<string, unknown>): Buffer
    }
  }
}
