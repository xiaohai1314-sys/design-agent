---
name: 3dsmax
description: 操作用户本机正在运行的 Autodesk 3ds Max（2023–2027）——场景查询、建模、多边形编辑、修改器、材质节点、灯光相机、动画关键帧、程序化图/tyFlow/RailClone 插件、视口截图、渲染及 MAXScript 兜底。用户要在 3ds Max 里建模、改场景、调材质渲染或排查连接问题时使用。
---

# 3ds Max 建模与渲染

## 先判断连接状态

1. **`<mcp-servers>` 里没有 `3dsmax`**：请用户在输入框的连接器配置中打开 **3dsMax** 后重发消息。不要自行 `pip`/`uv` 安装包或修改 `mcp.json`。
2. **`<mcp-status>` 中 `3dsmax` 报错或调用失败**：
   - 支持 3ds Max **2023–2027**（连接器启用时会自动铺设桥接插件；安装/更新后需完全重启 3ds Max）。
   - 多开 Max 实例时，请用户在目标窗口中执行 **MCP Claim This Max**。
   - 只试一次，失败即停下如实汇报，不反复重试。

> **验收看画面，不看返回值。** `ok: true`、对象数量正确或截图已生成，都不代表位置、比例和接触关系正确。验收细则见 [visual-acceptance.md](references/visual-acceptance.md)（验收时再读）。

> **几何体检**：建模数值核对通过后，用 Blender/SketchUp 的 `geometry_lint` 同判据核对穿插与悬空（楼梯穿墙、家具入墙、构件悬空 >5mm、上下层柱偏移 >20mm）；Max 端暂无脚本时，至少在验收清单里逐条人工核对这几类关系，发现冲突必须定点修复后再交付。

## 核心执行规则

- **有专用工具就不用 `execute_maxscript`**；脚本仅用于无专用工具的关键帧、渲染/环境配置或一次性操作，且遵守 safe mode。
- **修改类工具必须串行调用**：交错的 `theHold` 事务会导致崩溃、无效句柄或假成功。
- 破坏性操作前确认目标与回滚。用户未明确要求时不调 `render_scene`；几何建模验收用 `capture_viewport` 和 `capture_multi_view`，不以渲染替代几何验收。
- 成功看 `ok`/`result`，失败看 `error`/`code`，优先遵循返回中的 `hint.suggested_tools`。

## 常见易错点

- `create_object` 默认 `pos_mode="ground"`：`pos` 为底部接触点而非包围盒中心；Box 尺寸为 `width=X`、`length=Y`、`height=Z`，务必核对返回的 `bbox` 与 `groundContact`。
- `boolean_operation` 的非 live 操作数会被消耗；仍需保留时传 `live=true`，优先用内联 cutter。
- `edit_vertices` 仅作用于 Editable Poly，非 Poly 需 `convert=true` 或先 `collapse_modifier_stack`。
- `set_modifier_property` 单改用 `name` + 1-based `modifier_index`，批改用 `modifier_class` + `names`。
- MAXScript 经 JSON 传参时：Windows 路径用正斜杠，避免多余反斜杠转义；写 `Box width:10` 而非 `Box() width:10`；`Noise` 是贴图，`Noisemodifier` 才是修改器。
- 材质类名传完整 `material_class`（不要传 `Physical` 等缩写），按 `hint.renderers` 选择当前渲染器支持的类型。

## 视觉验收

创建或修改几何、布局、相机或材质时：
1. 按主体 → 附属 → 细节分批推进，每批形态变化后先看图再继续。
2. 同时输出活动透视 `capture_viewport` 和 front/right/back/top 的 `capture_multi_view`，并用 `read_file` 查看所有截图。
3. 如实核对轮廓、尺度、对齐、接触/悬浮、穿插和裁切；发现问题立即修正并同视角重截复检。未看图确认前不得宣称完成。

## 按需参考文档（用到再读，不要开工全读）

| 场景 | 参考文档 |
|---|---|
| 视觉验收细则 | [visual-acceptance.md](references/visual-acceptance.md) |
| MAXScript 避坑清单（写脚本必读） | [maxscript-pitfalls.md](references/maxscript-pitfalls.md) |
| MAXScript 语法与常用模式 | [maxscript-core-syntax.md](references/maxscript-core-syntax.md)、[maxscript-common-patterns.md](references/maxscript-common-patterns.md) |
| 节点/多边形/样条/材质/渲染/动画 | [maxscript-3dsmax-objects.md](references/maxscript-3dsmax-objects.md)、[maxscript-mesh-poly-ops.md](references/maxscript-mesh-poly-ops.md)、[maxscript-splines-shapes.md](references/maxscript-splines-shapes.md)、[maxscript-materials-textures.md](references/maxscript-materials-textures.md)、[maxscript-rendering-cameras.md](references/maxscript-rendering-cameras.md)、[maxscript-animation-controllers.md](references/maxscript-animation-controllers.md) |
| 程序化图 / tyFlow / 脚本插件 / UI | [procedural-graphs.md](references/procedural-graphs.md)、[tyflow-graphs.md](references/tyflow-graphs.md)、[maxscript-scripted-plugins.md](references/maxscript-scripted-plugins.md)、[maxscript-ui-rollouts.md](references/maxscript-ui-rollouts.md) |

## 续跑交接契约：model_state.json

多轮建模/改场景任务每次收尾，在 `<工作区>/<项目>/` 落 `model_state.json`（格式 `design-agent/model-state@1`），
作为唯一交接契约——每轮调用相互独立，**磁盘文件比主智能体的转述可信**：

```json
{
  "schema": "design-agent/model-state@1",
  "project": "项目名",
  "max_file": "<max 绝对路径，未保存写 null>",
  "preview": "<验收截图绝对路径>",
  "objects": [ {"id": "W01", "name": "墙体_南侧_01", "node": "Max 节点名或 handle", "status": "built"} ],
  "params": { "关键参数名": 值 },
  "warnings": ["失败/跳过项"],
  "how_to_modify": "改哪里重跑；勿手工挪动已验收对象"
}
```

- `objects[].id` 用稳定编号（`构件类型_功能_编号`），跨轮次不变；Max 侧同时给对象设同名节点名，靠名字定位。
- 续跑（用户说「继续」「再调整」）先读本文件，在既有对象上改；出新版本用 v2 文件名，创建后不再写旧文件。
- 破坏性清理只删本文件 `objects` 里登记的对象，绝不按通配符猜范围。


### 确定性精度工具（单图反推必用）

- `calibrate_perspective`：给图像宽高 + X/Y 方向各两条平行线 + 已知长度线段的像素端点，闭式解焦距、姿态、机位并写回 evidence_pack.json，产出 Blender/SketchUp 验收相机脚本；前提不满足时如实标注退化原因。禁止只凭截图心算焦距和机位。
- `plan_dimension_correction`：尺寸断言 fail 后按映射表生成修正计划（含防震荡判定），写回 dimension_source.json 后重建复测，最多 2 轮。
