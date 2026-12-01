---
name: revit
description: 通过内置 Revit MCP Server 操作本机正在运行的 Autodesk Revit（2023–2027），覆盖标高、轴网、墙梁板门窗房间创建、构件修改、视图图纸、参数、明细表、材料、链接、模型审计清理与脚本。用户要在 Revit 里建模、改构件、出视图/明细表或排查 Revit 连接问题时使用。
---

# Revit BIM 建模

## 先判断连接状态

1. **`<mcp-servers>` 里没有 `revit`**：请用户在输入框的连接器配置中打开 **Revit** 后重发消息。不要让用户手动配置其他 MCP 客户端，不要替用户执行 `npm`/`npx`。
2. **`<mcp-status>` 中 `revit` 报错或调用连不上**：
   - 支持 Revit **2023–2027**（需安装对应年份 Revit MCP Add-In 到 `%APPDATA%\Autodesk\Revit\Addins\<year>\`）。
   - 确认目标年份 Revit 已启动、**已打开一个项目文档**，且功能区 **Revit MCP Plugin → Revit MCP Switch** 已开启 TCP 服务（端口 `27183–27192`）。
   - 连接失败时可用内置 Python 运行 `scripts/verify_runtime.py` 做只读排查；只试一次，连接异常立刻停下如实回报。

> **验收看画面，不看返回值。** `success: true`、构件数量、警告为 0 或 PNG 已生成，都不代表位置、尺寸和比例正确。导出视图与检查清单见 [visual-acceptance.md](references/visual-acceptance.md)（验收时再读）；工具参数参考见 [commands.md](references/commands.md)（用到对应工具再读）。

## 单位与执行原则

- **坐标、长度、标高、偏移一律毫米**（Revit 内部为英尺，工具自动换算 `1 ft = 304.8 mm`）。用户未说明单位时按毫米并在回复中声明。
- 有专用工具就不要用 `send_code_to_revit` 绕过；脚本仅用于无专用工具的边角操作及视图导出。
- **先读后写**：动手前先读项目信息、当前视图、标高与可用族类型（`get_project_info`、`get_current_view_info`、`ai_element_filter`、`get_available_family_types`）。
- 线式构件（墙、梁、管线）用 `create_line_based_element`；点式构件（门窗家具）先取 `typeId` 再用 `create_point_based_element`；面式/楼板用 `create_surface_based_element` / `create_floor`。
- 删除、purge、改类型、改复合构造前先 `dryRun: true`，用户确认后再执行。用户未要求时不导出 PDF/DWG/IFC、不改工作集、不 purge、不删链接（验收 PNG 除外）。

## 从图纸建白模（plan.json / building.json）

已有解析好的 `plan.json` 或 `building.json` 时，不要从零手写坐标：

1. 用内置 Python 运行 `scripts/plan_to_revit.py --input <plan> --out <工作区>/revit-plan.json`。输出是毫米单位的指令清单：标高、墙（中心线、厚度、高度）、洞口（中心点、宽高、窗台）、柱、楼板边界、房间点。
2. 按清单顺序执行：`create_level` 先建全部标高 → `create_line_based_element` 建墙（`category: "OST_Walls"`，`baseLevel` 用清单里的 `elevation`）→ `get_available_family_types` 取门窗/柱类型，按清单里的宽高挑最接近的 `typeId` → `create_point_based_element` 放洞口（`locationPoint` 用 `center`，`z` 为标高 + `sill`）→ `create_floor` 用 `boundaryPoints` → `create_room` 用 `location`。
3. 楼板边界是平面外包矩形，L 形和异形要手动改轮廓；清单里的 `assumptions` 要如实转述给用户。
4. 建完按下面的视觉验收逐张看图，不要只信返回的构件数量。

## 视觉验收

Revit MCP 无 `capture_viewport`，需通过视图导出 PNG 并用 `read_file` 实际看图验收：

1. 缺视图则补建：`create_view` 的 3D 建轴测；透视用 `send_code_to_revit` 调 `View3D.CreatePerspective`；立面 `Elevation`、剖面 `Section`、平面 `FloorPlan`。
2. 导出前先 `navigate_view`（激活 + `zoom_to_fit` / `zoom_to_elements`）让主体充满画面。
3. 通过 `send_code_to_revit`（`transactionMode: "none"`）按视图角色 `ExportImage` 输出 PNG，着色视图使用 `ShadingWithEdges`（白底线框视为截图失败）。
4. 用 `read_file` 逐张查看导出 PNG，按实际画面核对轮廓、门窗落墙、楼板交圈、悬浮/穿插和裁切问题；未通过则修正后同视角重导复检。

阶段验收至少看着色轴测 + 作业平面；最终交付需具备着色轴测、着色透视、着色立面、平面/立面/剖面工程图，并报告视觉证据路径、实际所见、修正记录与结论。
