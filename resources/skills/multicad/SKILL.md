---
name: multicad
description: 通过内置 multicad MCP 操作用户本机正在运行的 AutoCAD 2018+ / 中望CAD / 浩辰CAD / BricsCAD：新建与保存图纸、批量绘制和修改图元、图层与块、标注文字、选择集、导出数据与视口截图验收。用户要在实时 CAD 里画图、改图、整理图纸时使用；只做离线读图解析、算量或规范初查时用 cad 技能。
---

# CAD 实时绘图（multicad）

## 先判断连接状态

1. **`<mcp-servers>` 里没有 `multicad`**：用户尚未在输入框的连接器配置里打开 **AutoCAD / 多 CAD**。立刻停下，请用户打开后重发消息；不要用离线脚本冒充落图。
2. **`<mcp-status>` 中 `multicad` 报错**：常见原因是版本低于 AutoCAD 2018、没有检测到受支持的 CAD、或 CAD 正被模态弹窗占用。把原始原因如实转达用户。
3. **工具调用失败或超时**：只试一次 `manage_session(action="status")` 或 `check_running`；仍失败立刻停下，让用户确认 CAD 已正常启动。禁止反复重试，禁止绕过 MCP 直接写 COM 或改注册表。

## 先定任务模式

| 输入 | 模式 | 做法 |
|---|---|---|
| 只有功能与尺寸 | 自主设计 | 先写明单位、比例基准与关键假设，再出方案 |
| 图片、扫描件、截图、尺寸表 | 有源重建 | 原图定几何，标注定语义，推断逐项记账 |
| 已有 DWG/DXF 上继续画 | 增量绘制 | 不覆盖既有内容，只往本任务的新图层里加 |
| 只要简单几何 | 快速绘制 | 可省略完整语义分类，坐标仍要先算清 |

凡是会产生图元的任务，先写 `plan.json` 再过落图前闸门。证据和设计假设不要混在一起。

## plan.json 是唯一几何真源

- 单位毫米、笛卡尔坐标、正 Y 向上；写在当前工作区，UTF-8 无 BOM。
- 每个对象有稳定唯一 `id`、`layer`、`source`：`explicit` 资料直给，`inferred` 推导，`unresolved` 只留中性线、不加建筑语义。
- `meta` 里记图种、单位、比例基准、默认墙厚与 `assumptions`。
- **不覆盖用户原图**：改既有图纸先另存新文件名；新建图纸先定保存路径，落在当前工作区，不写桌面或临时目录。
- 图元全部由 `plan.json` 展开；不要一边画一边改计划，改完计划再重放。

## 7 大核心工具

| 工具 | 常用动作 | 用途 |
|---|---|---|
| `manage_session` | `connect` / `status` / `check_running` / `zoom_extents` / `undo` / `redo` / `screenshot` / `export_view` | 会话连接、全图缩放、撤销重做、视口截图验收 |
| `manage_files` | `new` / `open` / `save` / `close` / `list` / `switch` | 新建、打开、保存、切换图纸文档 |
| `manage_layers` | `create` / `rename` / `delete` / `turn_on` / `turn_off` / `set_color` / `list` / `info` | 图层创建、改色、开关与查询 |
| `draw_entities` | `line` / `circle` / `arc` / `rectangle` / `polyline` / `text` / `spline` / `dimension` / `leader` / `table` | 核心批量绘图：单次可提交多条图元 |
| `manage_entities` | `select` / `move` / `rotate` / `scale` / `set_color` / `set_layer` / `copy` / `paste` / `delete` | 选择集查询、几何变换、图层调整与删除 |
| `manage_blocks` | `create` / `insert` / `list` / `info` / `get_attrs` / `set_attrs` | 块定义、插块（门/窗/家具/图签）与属性读写 |
| `export_data` | 按图层或范围导出图元属性与明细表（支持 Excel） | 明细统计与数据导出 |

写简写或 `manage_*` 参数前先读 [tool-contract.md](references/tool-contract.md) 对应小节，不凭记忆编语法；启用延迟加载时先用 `mcp_tools` 检索，再用 `tool_search({ names: ["multicad__draw_entities"] })` 按需激活并获取精确 schema。大批量图元合并进单次 `draw_entities` 调用，减少 COM 往返。

## 落图前闸门（第一笔图元之前必须完成）

1. **单位与坐标**：默认 `1 绘图单位 = 1 mm`；用户未指定时按毫米绘制并在回复中声明。
2. **plan.json 校验与预览**（格式见 [plan-schema.md](references/plan-schema.md)）：

   ```bash
   python <技能目录>/scripts/validate_plan.py plan.json --output plan_validation.json
   python <技能目录>/scripts/render_plan_preview.py plan.json --output plan_preview.png
   ```

   `validate_plan.py` 必须返回 `status: "ok"`；有 error 先改计划再重跑。然后用 `read_file` 实际查看 `plan_preview.png`，核对墙线闭合、门窗洞口断开、文字与标注不重叠、比例自洽；有原图时与原图并排对照。
3. **连接确认**：`manage_session(action="status")` 已连接；没有就先 `connect`，仍失败就停。
4. **保存路径确认**：目标 `.dwg` 路径明确，且不覆盖用户原图。
5. **先读后改**：增量绘制前先 `manage_layers(action="list")`、`manage_entities(action="select")` 看清现有图层命名与坐标范围，延续原图坐标系与图层体系。

不得先画后补材料。后端没有硬闸门，这一节是流程约束。

## 图层与制图规范

新建通用建筑/平面图纸默认使用基础图层集：`A-AXIS` / `A-COLS` / `A-WALL` / `A-DOOR` / `A-WINDOW` / `A-STAIR` / `A-FURN` / `A-DIMS` / `A-TEXT` / `A-TITLE`，颜色与线型一律 `ByLayer`，禁止把图元堆在 `0` 层。室内或拆改深化需要区分既有/新建墙、门开启弧、固定/活动家具、洁具设备时，改用 [professional-drawing-rules.md](references/professional-drawing-rules.md) 第 2 节细分体系；**同一张图只采用一套体系，不混建重名层**。

完整的室内细分层、门窗与推拉门画法、缺省尺寸、摆放净空与交付自查清单见 [professional-drawing-rules.md](references/professional-drawing-rules.md)。

## 分批落图

复杂图纸不要一次塞进几百个未校验实体，按四批推进，每批结束可按需 `zoom_extents` + `screenshot` 检查：

1. **定位层**：建立全部图层 → `A-AXIS` 轴网与轴号；
2. **结构围护层**：`A-COLS` 柱、`A-WALL`（或 `A-WALL-EXIST` / `A-WALL-NEW`）墙体双线（门窗洞口断开，不让墙线穿过门洞）；
3. **洞口与交通层**：`A-DOOR` 门扇与开启弧、`A-WINDOW` 窗线、`A-STAIR` 楼梯、`A-FURN`（或固定/活动家具与洁具层）；
4. **标注与出图层**：`A-DIMS` 尺寸、`A-TEXT`（或 `A-ROOM-TEXT` / `A-NOTE`）房间名/面积/引线、`A-TITLE` 图框 → `manage_files(action="save")`。

一批失败就停下报告，不跳过继续。批次边界、阶段保存与失败恢复见 [execution-and-recovery.md](references/execution-and-recovery.md)。

## 视觉验收与交付

**严禁仅凭 `draw_entities` 返回成功或 `created == total` 就宣称画图完成。** 落图保存后必须：

1. `manage_session(action="zoom_extents")` 让整张图充满视口；
2. `manage_session(action="screenshot")` 或 `export_view` 输出当前视图；
3. 用 `read_file` 实际查看截图，逐项核对：墙体是否闭合、门窗洞口是否断开且无穿插、门弧方向与开间比例、文字与标注是否重叠/倒置/压线、图框是否完整；
4. 发现错位或重叠立即用 `manage_entities` / `draw_entities` 修正，重截复检通过后再交付。

交付：`.dwg` 绝对路径、`plan.json`、最终截图；`inferred` / `unresolved` 项和没有自动校验的专业要求要逐条说明。

## 与 cad 技能的分工

- **离线**：DWG/DXF 解析、`plan.json` 提取、算量、规范初查 → `cad` 技能。
- **实时**：画图、改图、加标注、插块、导出 → 本技能。
- `cad.py export` 导出的 DXF 只用于建模底图或叠合校核，不替代本技能的正式制图。
