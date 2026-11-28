# CAD 实时绘图与编辑指南（multicad MCP）

当用户需要在本机正在运行（或可拉起）的 **AutoCAD 2018+ / 中望CAD / 浩辰CAD / BricsCAD** 中**新建图纸、绘制图元、修改图元、管理图层/块或导出数据**时，使用 `multicad` MCP 服务，而非只读脚本 `cad.py`。

---

## 1. 先判断连接状态

1. **`<mcp-servers>` 里没有 `multicad`**：用户尚未在连接器配置里开启 **AutoCAD / multicad**。立刻停下，请用户打开连接器后重发消息。
2. **`<mcp-status>` 中 `multicad` 报错**（例如版本低于 AutoCAD 2018 或未检测到受支持的 CAD）：将原始原因如实转达用户。
3. **调用工具连不上或超时**：只试一次，先调 `manage_session(action="status")` 或 `check_running`；若仍失败立刻停下告知用户确认 CAD 已正常启动且无模态弹窗阻塞，禁止反复重试。

---

## 2. 7 大核心工具速查

| 工具 | 常用动作（`action` / 参数） | 用途 |
|---|---|---|
| `manage_session` | `connect` / `status` / `check_running` / `zoom_extents` / `undo` / `redo` / `screenshot` / `export_view` | 会话连接、全图缩放、撤销重做、视口截图验收 |
| `manage_files` | `new` / `open` / `save` / `close` / `list` / `switch` | 新建/打开/保存/切换图纸文档 |
| `manage_layers` | `create` / `rename` / `delete` / `turn_on` / `turn_off` / `set_color` / `list` / `info` | 图层创建、改色、开关与查询 |
| `draw_entities` | `line` / `circle` / `arc` / `rectangle` / `polyline` / `text` / `spline` / `dimension` / `leader` / `table` | **核心批量绘图工具**：单次可提交多条图元（JSON 列表或简写） |
| `manage_entities` | `select` / `move` / `rotate` / `scale` / `set_color` / `set_layer` / `set_color_bylayer` / `copy` / `paste` / `delete` | 选择集查询与几何变换/图层调整/删除 |
| `manage_blocks` | `create` / `insert` / `list` / `info` / `get_attrs` / `set_attrs` | 块定义、插块（门/窗/家具/图签）与属性读写 |
| `export_data` | 按图层/范围导出图元属性与明细表（支持 Excel） | 明细统计与数据导出 |

> 用 `tool_search("select:multicad__draw_entities")` 等按需拉取精确 schema；大批量图元尽量合并进单次 `draw_entities` 调用，减少 COM 往返开销。

---

## 3. 落图前闸门（画第一条线前必检）

1. **绝不覆盖用户原图**：修改用户已有 DWG 时，先确认是否另存为新文件名再改；新建图纸先明确保存路径（落在当前工作区目录，不写桌面或临时目录）。
2. **统一单位为毫米（mm）**：建筑平面/详图默认 `1 绘图单位 = 1 mm`，用户未指定时按毫米绘制并在回复中声明。
3. **先建图层再画图**：禁止把所有图元堆在 `0` 层。颜色与线型统一设为 `ByLayer`。
4. **先读后改**：在既有图纸上加改内容前，先查 `manage_layers(action="list")` 和 `manage_entities(action="select")` 看清当前图层命名与坐标范围，延续原图坐标系与图层体系。

---

## 4. 建筑制图标准图层约定（新建图纸默认）

> 完整的建筑与室内二维制图细则（新建/既有墙分层、门窗/推拉门画法、缺省尺寸、摆放净空与交付前自查清单）见 [professional-drawing-rules.md](professional-drawing-rules.md)。

| 图层名 | 用途 | 推荐 ACI 颜色 |
|---|---|---|
| `A-AXIS` | 轴线、轴号圆与轴号文字 | `red` (1) |
| `A-WALL` | 承重墙、隔墙双线轮廓 | `white` (7) |
| `A-COLS` | 结构柱 | `white` (7) |
| `A-DOOR` | 门扇、门开启弧与门编号 | `yellow` (2) |
| `A-WIND` | 窗框、窗台线与窗编号 | `cyan` (4) |
| `A-STAIR` | 楼梯踏步、扶手、折断线与上下箭头 | `green` (3) |
| `A-FURN` | 家具、洁具、橱柜 | `8` (灰) |
| `A-DIM` | 外部三道尺寸线与内部净距标注 | `green` (3) |
| `A-TEXT` | 房间名、面积、标高、说明文字与引线 | `white` (7) |
| `A-TITLE` | 图框与标题栏 | `white` (7) |

---

## 5. 推荐分批落图顺序

复杂图纸不要一次塞进几百个未校验实体，按以下 4 批推进，每批结束可按需 `zoom_extents` + `screenshot` 检查：

1. **定位层**：建立全部图层 → 绘制 `A-AXIS` 轴网与轴号；
2. **结构围护层**：绘制 `A-COLS` 柱、`A-WALL` 墙体双线（开出门窗洞口，不让墙线穿过门洞）；
3. **洞口与交通层**：绘制 `A-DOOR` 门扇与开启弧、`A-WIND` 窗线、`A-STAIR` 楼梯、`A-FURN` 家具；
4. **标注与出图层**：绘制 `A-DIM` 尺寸标注、`A-TEXT` 房间名/面积/引线/表格、`A-TITLE` 图框 → `manage_files(action="save")` 保存。

---

## 6. 视觉验收闸门（完成前必做）

**严禁仅凭 `draw_entities` 返回成功就宣称画图完成。** 落图保存后必须执行：

1. 调用 `manage_session(action="zoom_extents")` 让整张图充满视口；
2. 调用 `manage_session(action="screenshot")` 或 `export_view` 输出当前视图图片；
3. 用 `read_file` 实际查看截图，逐项核对：
   - 墙体是否闭合、门窗洞口是否断开且无穿插；
   - 门弧方向与开间比例是否合理；
   - 文字、尺寸标注是否重叠、倒置、过小或压线；
   - 图框是否完整包住主体。
4. 发现错位或重叠立即用 `manage_entities` / `draw_entities` 修正，重截复检通过后再向用户交付保存路径。
