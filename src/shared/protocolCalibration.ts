/**
 * 透视标定中断的协议类型（从 protocol.ts 拆出，守住其 800 行冻结线）。
 * 只描述「用户标出来的线 + 已知长度 + 图尺寸」，换算逻辑一律在运行时。
 */

export interface CalibLinePoint {
  x: number
  y: number
}

/** 一条标定线（图像像素坐标，原图坐标系） */
export interface CalibLine {
  a: CalibLinePoint
  b: CalibLinePoint
}

/** 4 线透视标定结果：X/Y 方向各两条 + 一条已知长度线段 + 可选竖线 */
export interface PerspectiveCalibrationPayload {
  lines: {
    x1: CalibLine
    x2: CalibLine
    y1: CalibLine
    y2: CalibLine
    known: CalibLine
    verticalSegments?: CalibLine[]
  }
  /** 已知长度线段的真实毫米数（用户输入） */
  knownMm: number
  imageWidth: number
  imageHeight: number
}

export type PerspectiveCalibrationAnswer =
  | ({ action: 'confirm' } & PerspectiveCalibrationPayload)
  | { action: 'cancel' }
