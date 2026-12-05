/**
 * 画布「视口截取」（第 6 项）的纯逻辑：宿主清单与任务文本组装。
 *
 * 勘察结论（2026-12-05，逐个宿主核过工具定义与技能文档）：
 * - Blender：有。bundled 的 Blender MCP（blender_mcp）上游工具含
 *   get_viewport_screenshot；另有 execute_blender_code 可做 OpenGL 视口渲染。
 * - SketchUp：有。sketchup MCP 只有 eval_ruby 通道，官方视觉验收路径就是
 *   SketchUp Ruby 的 view.write_image（当前视图直接写图）。
 * - multicad（AutoCAD 2018+/中望/浩辰/BricsCAD）：有。内置 MCP 的
 *   manage_session 提供 screenshot / export_view 动作，专为视口截图验收。
 * 三家都有真实视口取图能力，故全部接上。渲染层没有 MCP 直连，取图统一走
 * 既有画布 AI 任务通道：任务文本只允许用对应宿主自己的视口工具，
 * 明确禁止桌面/全屏截图冒充，取到的图经 deliver 交付后由交付物监听落板。
 */

export type ViewportCaptureHostId = 'blender' | 'sketchup' | 'multicad'

export interface ViewportCaptureHost {
  id: ViewportCaptureHostId
  label: string
  /** UI 上的前置条件提示（连接器/宿主程序状态，缺一不可达） */
  requirement: string
  /** 对应 MCP 连接器名（启用/宿主运行检查） */
  connectorName: string
}

export const VIEWPORT_CAPTURE_HOSTS: ViewportCaptureHost[] = [
  {
    id: 'blender',
    label: 'Blender',
    requirement: '需 Blender 已打开且「blender」连接器已启用',
    connectorName: 'blender'
  },
  {
    id: 'sketchup',
    label: 'SketchUp',
    requirement: '需 SketchUp 已打开且「sketchup」连接器已启用',
    connectorName: 'sketchup'
  },
  {
    id: 'multicad',
    label: 'CAD',
    requirement: '需 CAD 已启动（AutoCAD 2018+ 或中望/浩辰/BricsCAD）且「multicad」连接器已启用',
    connectorName: 'multicad'
  }
]

const COMMON_TAIL =
  '禁止使用桌面截图、全屏截图或任何其它图片冒充宿主视口。若宿主未打开、连接器未启用或取图失败，请直接说明失败原因，不要交付替代图片。'

/** 组装某个宿主的视口截取任务文本（交给智能体执行，成果经 deliver 落板） */
export function buildViewportCaptureTaskText(hostId: ViewportCaptureHostId): string {
  switch (hostId) {
    case 'blender':
      return [
        '请截取 Blender 当前 3D 视口画面，并交付为图片：',
        '1. 使用 Blender MCP 的 get_viewport_screenshot 工具获取当前视口截图；若该工具不可用，可用 execute_blender_code 执行视口 OpenGL 渲染（bpy.ops.render.opengl）写出 PNG。',
        '2. 调用 deliver 工具交付该 PNG 文件。',
        COMMON_TAIL
      ].join('\n')
    case 'sketchup':
      return [
        '请截取 SketchUp 当前视图，并交付为图片：',
        '1. 通过 sketchup__eval_ruby 执行 Ruby：取 SketchUp.active_model.active_view，用 view.write_image(path) 把当前视图写出为 PNG（宽度不小于 1280）。',
        '2. 调用 deliver 工具交付该 PNG 文件。',
        COMMON_TAIL
      ].join('\n')
    case 'multicad':
      return [
        '请截取 CAD 软件当前视口，并交付为图片：',
        '1. 使用 multicad 的 manage_session 工具，action 用 screenshot（或 export_view）截取当前视口画面。',
        '2. 调用 deliver 工具交付截取到的图片文件。',
        COMMON_TAIL
      ].join('\n')
  }
}
