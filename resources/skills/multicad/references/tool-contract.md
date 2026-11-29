# multicad 工具契约

本文件是 `multicad` MCP 的工具速查。写简写或 `manage_*` 参数前先读对应小节；启用延迟加载或不确定 schema 时先用 `mcp_tools` 检索，再用 `tool_search({ names: ["multicad__<工具名>"] })` 激活并拉取精确定义，不要凭记忆编参数。

## 通用约定

- 坐标与长度一律毫米，与 `plan.json` 同坐标系；角度逆时针为正。
- 颜色、线型优先 `ByLayer`；确需覆盖时用 ACI 颜色号或 `red` / `yellow` / `cyan` / `green` 这类名称。
- 一次调用尽量批量：`draw_entities` 接受图元列表，单次提交几十到几百条，减少 COM 往返。
- 所有写操作都会返回成功数量与失败明细；**失败项必须处理，不得忽略**。
- 工具返回成功只代表调用成功，不代表图纸正确；正确性以截图验收为准。

## manage_session

| action | 关键参数 | 说明 |
|---|---|---|
| `status` | — | 查询连接状态与当前文档；落图前必须确认已连接 |
| `connect` | — | 连接本机正在运行的 CAD；未启动时按宿主能力尝试拉起 |
| `check_running` | — | 只看宿主进程是否存在，比 `status` 轻 |
| `zoom_extents` | — | 全图充满视口，截图验收前必做 |
| `screenshot` | 可选范围 | 输出当前视口截图，用 `read_file` 查看 |
| `export_view` | `path` | 导出当前视图为图片文件 |
| `undo` / `redo` | `count` | 撤销/重做；一批失败后先 `undo` 回退到上一保存点 |

## manage_files

| action | 关键参数 | 说明 |
|---|---|---|
| `new` | 模板、单位 | 新建图纸；单位默认毫米 |
| `open` | `path` | 打开既有图纸；后续修改前先确认另存策略 |
| `save` | `path` | 保存到绝对路径；首次保存必须给路径 |
| `close` | 是否保存 | 关闭当前文档 |
| `list` / `switch` | — / 文档标识 | 列出与切换已打开文档 |

## manage_layers

| action | 关键参数 | 说明 |
|---|---|---|
| `create` | `name`、`color`、`linetype` | 建图层；先建图层再画图 |
| `rename` / `delete` | 旧名 / 新名、`name` | 重命名与删除；删除前确认层内无图元 |
| `turn_on` / `turn_off` | `name` | 开关图层；出图前确认该开的层都开着 |
| `set_color` | `name`、`color` | 改层色 |
| `list` / `info` | — / `name` | 列出全部图层或查单层详情；增量绘制前必做 |

## draw_entities

- 动作：`line` / `circle` / `arc` / `rectangle` / `polyline` / `text` / `spline` / `dimension` / `leader` / `table`。
- 支持传图元列表批量提交；每条图元必须带 `layer`，未给时落在当前层（危险，尽量显式给）。
- 闭合轮廓用 `polyline` 的闭合标志，不要用首尾重合的 `line` 假装闭合。
- 文字给 `height`（字高）与插入点；尺寸标注给两端测量点，显示文字可覆盖。
- **简写语法以 `tool-contract` 的 schema 为准**：`tool_search` 拉到的定义是唯一事实来源，不同版本可能增减字段。

## manage_entities

| action | 关键参数 | 说明 |
|---|---|---|
| `select` | 图层、类型、范围 | 返回选择集与句柄；改图前先看清现状 |
| `move` / `rotate` / `scale` | 选择集、基点、位移/角度/比例 | 几何变换 |
| `set_layer` / `set_color` / `set_color_bylayer` | 选择集、目标值 | 批量改层或改色 |
| `copy` / `paste` / `delete` | 选择集、基点 | 复制粘贴与删除 |

## manage_blocks

| action | 关键参数 | 说明 |
|---|---|---|
| `create` | `name`、基点、图元 | 定义块（门、窗、家具、图签） |
| `insert` | `name`、插入点、旋转、缩放 | 插块 |
| `list` / `info` | — / `name` | 查块定义 |
| `get_attrs` / `set_attrs` | 块引用、属性表 | 读写块属性（编号、规格、图签字段） |

## export_data

- 按图层或范围导出图元属性、数量与明细表，`format` 支持 `json` / Excel。
- 交付前用它核对实体数、图层清单与类型分布是否和 `plan.json` 展开行数一致。

## 常见错误

- 把图元堆在 `0` 层、颜色随层或随图元乱设 → 图纸不可编辑、后续统计失败。
- 单位按米或按像素画 → 整张图比例错误；默认毫米，用户另行指定才改。
- 门窗洞口处墙线连续跨过 → 看似有洞、实际没开；必须真实断开。
- 窗只画一条线、门只画矩形 → 不满足正式图纸表达，按制图规范补框线与开启弧。
- 修改用户既有图纸直接 `save` 覆盖 → 破坏原图；先另存新文件。
- 拿到 `created == total` 就交付 → 位置、比例、重叠都可能错；必须截图验收。
