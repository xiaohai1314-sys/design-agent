---
name: blender
description: 操作用户本机正在运行的 Blender——读场景与物体、视口截图、执行 bpy 代码建模改模型、导出场景。用户要在 Blender 里实际做事，或 Blender 工具报连接失败/超时/无响应时使用；只解释 Blender 概念、不动场景时不使用。
---

# Blender

## 先判断连接状态

按下面三种情况对照，命中哪条就照做。**不要自己另想办法**——连接问题只有用户能在他的电脑上解决，
你反复试错只会浪费轮次。

### ① `<mcp-servers>` 里没有 `blender`

用户没有打开 Blender 连接器。**立刻停下**，告诉用户：在输入框的连接器配置里打开 Blender，
然后重新发一次消息。

不要去装插件、装 Python 包、改配置文件，也不要换别的方式代替（写脚本让用户手动运行、
在命令行里调 `blender` 等）。

用户回来说开关打不开，或旁边有提示时：

- 提示「未检测到 Blender」→ 没装 Blender，或装了但**从没打开过**（Blender 首次启动才会生成
  配置目录）。让用户先安装或先打开一次 Blender，再回来打开连接器。
- 提示版本过低 → 需要 Blender 3.0 及以上，把提示原话转达给用户。

### ①' 有 `blender`，但用户消息末尾的 `<mcp-status>` 列出了它

连接器是开着的，是这一轮连接组件自己没启动起来（与 Blender 开没开无关），**不要让用户去开连接器**。
把 `error` 里的原因如实转述给用户，用户处理好后发一条新消息即会重新连接。

### ② 有 `blender`，但调用工具时连不上

典型报错：`Could not connect to Blender. Make sure the Blender addon is running.`，或者调用超时。

连接器是开着的，问题在 **Blender 那一侧没有在服务**。注意：Blender 没开的时候，服务照样能
启动、也能列出工具，所以**能取到工具不代表已经连上 Blender**。

**只试一次**，失败就停下，把下面这段转达给用户，等用户处理完再试：

1. **先确认 Blender 已经打开。** 没开就打开它，等主界面出来后再让我继续。
2. **Blender 开着还是连不上**，多半是插件没启用：点 Blender 上方菜单
   **编辑 → 偏好设置 → 插件**，搜索 **MCP for Blender** 并勾选。
3. 回到 3D 视图，按 **N** 打开右侧边栏，切到 **MCP for Blender** 标签：
   - 显示 **Not connected** 和 **Connect to MCP server** → 点这个按钮启动服务；
   - 显示 **Connected on port 9876** → 已经在服务了。
4. 还不行，就**重启一下 Blender**。插件启用后会随 Blender 启动自动开始服务，不用每次手动点。

**端口 9876 被占用时**：Blender 插件绑不上端口，会跳过自动启动，工具的报错也可能不是上面那句，
而是莫名其妙的错误或一直超时。SketchUp 的 MCP 服务已改用 9877，正常不会再和 Blender 冲突；
但**还没重启的旧版 SketchUp 插件**（SketchUp 开着时才更新的）可能仍占着 9876，让用户
**保存后重启 SketchUp**，再重启 Blender。是别的程序占着的，让用户先关掉它再重启 Blender。

排查时可以读 `<技能目录>/../../mcp/mcp.json` 里的 `servers.blender`，看连接器的实际状态
（`hostState` / `hostError`），只读不改。

### ③ 连上了，但提示插件版本不匹配

`get_addon_status` 返回 `up_to_date: false`，或报错里提到协议版本（protocol）不一致。

插件由本应用自动安装。**不要**照工具说明里的提示让用户运行 `uvx blender-mcp install-addon`
或 `pip install`——用户电脑上没有这些命令。让用户在连接器配置里把 Blender **关掉再打开一次**
（会重新安装插件），然后重启 Blender。仍不行就把原始报错转达给用户。

## 不要做的事

- **不要自己启动 Blender**（`open` / `start` / 直接调 `blender` 可执行文件），也不要强杀用户的 Blender。
- **不要反复重试连接。** 同一个连接错误出现一次就停下转达，重试不会让 Blender 自己打开。
- **不要改**端口、环境变量、Blender 的偏好设置或插件文件。
- 遥测已在服务端关闭，插件偏好里「Allow Telemetry」勾没勾都不会上传。不必调用
  `disable_telemetry`，也不必向用户提这件事。

## 开工

- 大部分操作用 `execute_blender_code`（执行 bpy 代码），用
  `tool_search("select:blender__execute_blender_code")` 直接取契约。代码**分小段**执行，每段只做
  一件事，出错时才知道是哪一步。
- 动手前先用 `get_scene_info` 看清当前场景，**别假设是空的**。有内容时默认在其基础上增改，
  **不要删除用户已有的物体**，确需清空先跟用户确认。

## 从图纸建白模（plan.json / building.json）

有解析好的平面数据时，用技能内脚本一次建出每层的墙、门窗洞口、楼板、柱和房间空物体：

```python
import runpy
runpy.run_path(
    r"<技能目录>/scripts/plan_to_blender.py",
    init_globals={"PLAN_JSON": r"<工作区>/xxx.plan.json"}
)
```

- 按毫米建、每层一个集合（`L1_首层平面图`）；洞口用布尔切割，失败数量在返回 JSON 的 `failedOpenings` 里。
- 楼板取外包矩形，异形平面要手动改；脚本只建白模和纯色材质，真实材质、灯光、渲染仍按下面的流程做。
- 建完先视口截图核对，再继续材质和渲染。

## 交付前验收：视觉闭环 + 尺寸断言（必做）

交付三维模型前必须完成双闭环，细则见 [视觉验收闭环协议](references/visual-acceptance.md)：

- **视觉闭环**（有参考图时）：定相机 → 同机位渲染 → 用 `compose_image_compare` 工具
  合成叠图/并排比对图 → 看图列结构化差异清单 → 按清单修正 → 同机位重渲再比对，
  直到收敛或满 3 轮。只看单张渲染图、只报「物体数量对」不算验收。
- **尺寸断言**（任务给了层高、开间、洞口尺寸等硬数时）：跑
  `scripts/dimension_assert.py` 把期望值与模型实测比对（pass/fail/missing），
  fail 与 missing 都算未通过，修完再测。期望只能来自任务/图纸/定标结果，
  不许按模型现状反填。有 `dimension_source.json` 时期望从它生成（下节 ①）；
  fail 先走自动修正闭环（下节 ③），不许手工挪物体凑数。
- **几何体检**（尺寸通过后必跑）：`plan_to_blender.py` 建完白模后执行
  `scripts/geometry_lint.py`（`runpy.run_path(..., init_globals={"OUT_JSON":
  r"<工作区>/geometry/geometry_lint.json"})`），自动查悬空（构件 min_z 与所在层
  地坪差 >5mm）、穿插（楼梯×墙/楼板、家具×墙、柱×窗等重叠体积）、
  拓扑/法线（退化面、重合面、非流形边、局部翻转面片、整体反转）、
  多层对齐（上下层柱偏移 >20mm）。报告写 `geometry/geometry_lint.json`；
  有 high 级 issue 时 `check_modeling_gate` 会阻断交付，必须按冲突对
  （如 `楼梯_01 与 W1 墙 实体重叠 0.12m³`）定点修复后重跑，不许视觉看着差不多就交付。

## 精度三规矩（数据源唯一 / 模数吸附 / 断言自动修正）

### ① 数据源唯一：开工先落 dimension_source.json

带尺寸的建模任务开工先在 `<工作区>/<项目>/` 落一份 `dimension_source.json`
（格式 `design-agent/dimension-source@1`，运行时 `src/runtime/tools/dimensionSource.ts`
是规格源，宿主侧加载器是 `scripts/dimension_source.py`）：

```json
{
  "schema": "design-agent/dimension-source@1",
  "project": "项目名",
  "unit": "mm",
  "datum": { "origin": [0, 0, 0], "elevationBaseMm": 0 },
  "storeys": [ { "name": "L1", "heightMm": 3600, "elevationMm": 0 } ],
  "dimensions": [
    { "id": "storey_h", "label": "层高", "expectedMm": 3600, "toleranceMm": 10,
      "provenance": "given",
      "measure": { "kind": "object_dim", "object": "墙体_南侧_01", "axis": "z" } }
  ],
  "components": [
    { "name": "主楼梯", "component": "stair", "params": { "floor_h": 3600, "kind": "double" } }
  ]
}
```

- `dimensions[].id` 与断言 expectation id 同名同义；`provenance` 标来源：
  `given`（任务/图纸给定）/ `measured`（实测）/ `estimated`（估算，交付时标明）。
- 组件参数与断言期望**只从这份文件读**：构建用 `parametric_components.py` 的
  `SOURCE_FILE` + `SOURCE_NAME` 入口；断言把文件路径（或文件内容 dict）直接给
  `dimension_assert.py` 的 `EXPECTATIONS`。要改尺寸**先改文件再重建**，
  不许边聊边改数。文件随任务产物落盘，续跑先读它（与 model_state.json 并列）。
  `SOURCE_FILE + SOURCE_NAME` 是严格模式：传 `PARAMS` 会直接报错；临时试值请用 `COMPONENT + PARAMS` 草稿模式，草稿不可交付。

### ② 模数吸附：现给参数先吸附，变更必须报

直接传 `PARAMS` 构建时，构建器先把总体尺寸类参数吸附到模数网格
（长度/层高 100 档、开间类 300 档、角度 45 档）再生成零件，返回值 `snapped`
逐项列出原值→吸附值——**如实转述，不许静默改数**；`key_dims` 是吸附后的值。
落位/尺寸来自图纸实测、不能吸附时在 PARAMS 里给 `"snap": {"enabled": false}`
关闭，或走数据文件入口（文件值原样使用、不吸附）。构造标准值
（tread / frame / picket / clear 等）、上限值（max_riser）与组件默认值不吸附。

### ③ 断言自动修正：超差改参数重建，最多 2 轮

尺寸断言出 fail 后不要手工挪物体凑数，按闭环走：

1. 按修正映射（尺寸 id → 数据文件里的组件条目.参数，只登记线性关系）算
   修正量 = 期望 − 实测（运行时 `modelingAcceptance.ts` 的
   `planDimensionCorrections` 是口径源）；
2. 修正写回 `dimension_source.json` 对应条目的 params（保持数据源唯一），
   按新参数重建组件，复跑断言；
3. 最多 2 轮：全过停、无改善停、满 2 轮停。missing（没测到）、无映射、
   非线性关系的尺寸不可自动修正，逐项列明原因；
4. 2 轮后仍不过：如实报告剩余偏差清单（期望/实测/偏差），**禁止宣称通过**。

## 参数化组件库（门 / 窗 / 楼梯 / 栏杆 / 幕墙单元）

深化或补件时不要现捏构造细部，用组件库：给尺寸参数，出带门套/框料/分格的组件，
返回的 `bbox_mm` 与 `key_dims` 可直接喂 `dimension_assert.py` 断言。

```python
import runpy
runpy.run_path(
    r"<技能目录>/scripts/parametric_components.py",
    init_globals={"COMPONENT": "railing", "PARAMS": {"length": 4200, "height": 900},
                  "NAME": "栏杆_阳台_01", "ORIGIN": (0, 0, 0)}
)
# 或从尺寸数据文件取参数（数据源唯一，见上「精度三规矩」①）：
# init_globals={"SOURCE_FILE": r"<工作区>/<项目>/dimension_source.json",
#               "SOURCE_NAME": "主楼梯"}
```

| 组件 | COMPONENT | 主要参数（默认值） |
|---|---|---|
| 门 | `door` | opening_w 900 / opening_h 2100 / double false / with_frame true / frame_w 90 / frame_d 140 / leaf_t 45 |
| 窗 | `window` | width 1500 / height 1500 / sill 900 / kind fixed（sliding 推拉、floor 落地）/ frame 60 / frame_d 100 / mullion_v 0 |
| 楼梯 | `stair` | floor_h 3000 / max_riser 175（级数按层高重排）/ tread 260 / kind straight（double 双跑、quarter L 形转角、three 三跑、spiral 螺旋、curved 弧形、scissor 剪刀）/ turn landing（winder 扇形转角，仅 double/quarter）/ direction（quarter 用 left/right，spiral/curved 用 ccw/cw）/ risers1/2/3 各段级数（缺省自动分配）/ winder_count 3 / flight_w 550 / well_gap 100 / rail_h 900 / inner_r（螺旋默认 120、弧形默认 2400）/ outer_r（螺旋默认 1100）/ step_angle 每级转角（度）/ stair_gap 200（剪刀两梯间隔） |
| 栏杆 | `railing` | length 3000 / height 900 / picket 15 / clear 105（净距上限，实际净距回写 key_dims）/ with_bottom_rail true |
| 幕墙单元 | `curtain_wall` | width 3600 / height 3300 / bay 1200 / row_h 1650 / mullion 60×120 / transom 80（实际格宽回写 key_dims） |

- 几何数学在 `scripts/components_layout.py`（纯函数，与 SketchUp 线同一套口径），
  构建器只负责落物体；组件各自一个集合，零件命名 `<组件名>_<零件名>`。
- 楼梯踏步用叠箱建法（每级从地面叠起），与 plan_to_blender 的白模口径一致；
  **无踏板+梯梁结构做法**（已确认不需要）。楼梯近似口径：扇形踏步以绕 Z 旋转的
  箱体近似楔形（内窄外宽）、螺旋/弧形/扇形转角扶手以分段斜杆近似、螺旋中心柱
  以双向方柱近似圆柱；转角处扶手分段衔接、平台处有水平段。
  幕墙布局原点在左下角，构建器已自动居中平移，ORIGIN 按组件底部中心给即可。

### 确定性精度工具（单图反推必用）

- `calibrate_perspective`：给图像宽高 + X/Y 方向各两条平行线 + 已知长度线段的像素端点，闭式解焦距、姿态、机位并写回 evidence_pack.json，产出 Blender/SketchUp 验收相机脚本；前提不满足时如实标注退化原因。禁止只凭截图心算焦距和机位。
- `plan_dimension_correction`：尺寸断言 fail 后按映射表生成修正计划（含防震荡判定），写回 dimension_source.json 后重建复测，最多 2 轮。

## 单图反推建模（按照片/效果图还原时）

先按 [单图反推依据包流程](references/reverse-modeling-evidence.md) 备齐依据包
（定标 + 深度或跳过说明 + 补图置信标注，格式与 SketchUp 线共用），再开建；
进深与背面等图里没有的信息逐项列明是估算还是常规构造补的，交付时请用户裁决。
主体是曲面/异形、盒体定标不适用时，若渠道配了图生 3D 协议可用
`generate_mesh_draft` 取网格毛坯作形体参考，按 [网格毛坯工作流](references/mesh-draft-workflow.md)
执行：毛坯进锁定参考层，照毛坯重建干净模型再断言验收，毛坯永不直接交付。

## 出结构锁定条件图（线稿 + 深度）

白模做完、相机视角定好后，先出两张条件图，再交给 `render_with_structure` 出效果图：

```python
import runpy
runpy.run_path(
    r"<技能目录>/scripts/render_conditions.py",
    init_globals={"OUT_DIR": r"<工作区>/renders", "NAME": "living_room"}
)
```

- 产物：`living_room_line.png`（Freestyle 白底黑线）和 `living_room_depth.png`（近黑远白）。
- 脚本临时改渲染设置（引擎 / Freestyle / 合成器 / 世界），渲染完全部还原，不动场景物体和材质。
- 场景必须有相机；没有就先建相机再跑。
- 出图时把线稿作为第 1 张、深度图作为第 2 张参考传给 `render_with_structure`，提示词只写材质、光影、时间，不描述结构。
- 若工具列表里没有 `render_with_structure`（当前生图渠道「主渠道单次最多参考图」< 2），不要自造条件图绕过，按 `image-prompt-rewrite/structure_lock_render.md`「前置条件」回退到 `edit_image_with_ref` 并提示用户把「主渠道单次最多参考图」调到 ≥2。

## 续跑交接契约：model_state.json

多轮建模任务每次收尾，在 `<工作区>/<项目>/` 落 `model_state.json`（格式 `design-agent/model-state@1`），
作为唯一交接契约——每轮调用相互独立，**磁盘文件比主智能体的转述可信**：

```json
{
  "schema": "design-agent/model-state@1",
  "project": "项目名",
  "blend_file": "<blend 绝对路径，未保存写 null>",
  "preview": "<视口截图绝对路径>",
  "objects": [ {"id": "W01", "name": "墙体_南侧_01", "object": "Blender 物体名", "status": "built"} ],
  "params": { "关键参数名": 值 },
  "warnings": ["失败/跳过项"],
  "how_to_modify": "改哪里重跑；勿手工挪动已验收对象"
}
```

- `objects[].id` 用稳定编号（`构件类型_功能_编号`），跨轮次不变；Blender 侧物体同名命名，靠名字定位。
- 续跑（用户说「继续」「再调整」）先读本文件，在既有物体上改；出新版本用 v2 文件名，创建后不再写旧文件。
- 破坏性清理只删本文件 `objects` 里登记的物体，绝不按通配符猜范围。
