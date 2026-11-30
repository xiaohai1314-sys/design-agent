---
name: indesign
description: 通过内置 InDesign 连接器操作用户本机正在运行的 Adobe InDesign（CC 2022+）：新建与打开文档、页面与边距、文本框、矩形与椭圆、置入图片、导出 PDF 与图片，以及执行 ExtendScript。适合画册、宣传册、作品集等正式排版；只解释排版概念、不动文档时不使用。
---

# InDesign 排版

## 先判断连接状态

1. **`<mcp-servers>` 里没有 `indesign`**：用户尚未在输入框的连接器配置里打开 InDesign。立刻停下，请用户打开后重发消息。
2. **`<mcp-status>` 中 `indesign` 报错**：常见是版本低于 CC 2022、InDesign 未启动，或 COM 被模态对话框占用。把原始原因如实转达。
3. **工具调用失败或超时**：只试一次 `connect`；仍失败就停，让用户确认 InDesign 已正常启动、没有未保存的弹窗。不要反复重试。

## 工具面

| 工具 | 用途 |
|---|---|
| `connect` | 连接并返回版本、文档数量、当前文档名 |
| `document_info` | 当前文档的路径、页面、尺寸、图层 |
| `create_document` | 新建文档，尺寸按毫米（默认 A4 210×297） |
| `open_document` / `save_document` / `close_document` | 打开、保存/另存、关闭 |
| `list_pages` / `add_page` | 页面查询与新增 |
| `create_text_frame` | 文本框：页码、bounds、内容、字号、字体、颜色 |
| `create_rectangle` / `create_ellipse` | 矩形/椭圆，可选色板名 |
| `place_image` | 把图片置入指定矩形框 |
| `export_pdf` / `export_images` | 导出 PDF / 全部页面为 JPG 或 PNG |
| `run_script` | 执行任意 ExtendScript（高级用法） |

- 坐标与尺寸一律毫米；`bounds` 顺序是 `[上, 左, 下, 右]`。
- 页码从 0 开始（`doc.pages[0]` 是第一页）。
- 色板名、字体名必须是文档里已有的；不确定就先 `document_info` 看图层，或让用户给准确名称。

## 工作流

1. **确认现状**：`connect` → `document_info`，看清当前文档、页面尺寸和图层。
2. **新建或打开**：新建时明确开本、页数、边距；改用户原稿前先 `save_document` 另存为新文件。
3. **排版**：先建页面与边距，再放文字、图形、图片；同类内容用一致的 bounds 和字号。
4. **导出**：`export_pdf` 到工作区；需要逐页检查时 `export_images` 导出 JPG/PNG。
5. **视觉验收**：用 `read_file` 实际查看导出的 PDF/图片，核对文字溢出、图片裁切、页边距、页码；有问题改完重导。

## 边界

- **不覆盖用户原稿**：修改既有文档前先另存；导出路径落在当前工作区，不写桌面或系统目录。
- `run_script` 能执行任意脚本，只在工具覆盖不到且用户明确同意时使用；不要把整段排版逻辑塞进一个脚本。
- 需要快速做演示稿而不是正式印刷排版时，用 `ppt-master`；本技能面向可交付印刷/画册文件。
