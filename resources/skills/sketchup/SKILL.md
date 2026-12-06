---
name: sketchup
description: 操作用户本机的 SketchUp（草图大师）——建模、改模型、读当前选择、设材质、导出场景、跑 Ruby。开工前先用一条命令确保 SketchUp 已启动且 MCP 服务就绪，没启动就自动带一张空白页拉起。用户要在 SketchUp 里实际做事，或 SketchUp 工具报连接失败/超时/无响应时使用；只解释概念、不动模型时不使用。
---

# SketchUp

## 前置检查

`<mcp-servers>` 里没有 `sketchup` → 本机没装 SketchUp 连接器，或用户没在输入框的连接器配置里
打开它。**立刻停止任务，让用户去输入框的连接器配置里启用 SketchUp**，不要绕路、不要用别的方式代替。

`<mcp-servers>` 里有 `sketchup`，但用户消息末尾的 `<mcp-status>` 列出了它 → 连接器是开着的，
是这一轮连接组件自己没启动起来，**不要让用户去开连接器，也先不要让用户重启 SketchUp**（连接组件
启动不依赖 SketchUp）。把 `error` 里的原因如实转述给用户；报「连接 超时」且子进程仍在运行时，常见原因是
电脑上的安全软件拦截或扫描了本机连接，可建议用户在安全软件里信任本应用后发一条新消息重试。

列表里有 `sketchup` 但连不上 → 提示用户**手动打开 SketchUp 并选中一个空白页**，然后再试一次连接。

SketchUp 已经开着、模型也打开了，还是连不上 → 多半是插件在 SketchUp 打开之后才装上或更新：
SketchUp 只在启动时加载插件，开着时装上的要重启才生效。让用户**保存当前模型、完全退出 SketchUp
再重新打开**，然后重试。重启后仍连不上，再让用户到**「扩展程序 > 扩展程序管理器」确认
「ZMO MCP Server」已勾选启用**；列表里压根没有它，多半是扩展加载策略拦了未签名扩展，让用户在
扩展程序管理器的「设置」里放开加载策略后重启。

排查时可以读 `<技能目录>/../../mcp/mcp.json` 里的 `servers.sketchup`，看连接器的实际状态
（`hostState` / `hostError`），只读不改。

## 开工前一条命令

```bash
python <技能目录>/scripts/ensure_sketchup.py
```

- `READY …` → 直接干活，别再做额外检查。Windows 上 READY 后附有多实例事实时（「当前有 N 个
  SketchUp 进程，MCP 只连 9877 端口」+ 各进程窗口），说明用户多开了 SketchUp：9877 可能是空白页
  实例，用户模型在别的进程里。打开文件前先确认目标文件没有被另一个实例占用，避免 `open_file`
  触发「文件已被打开」弹框卡死。
- `FAILED …` → 后面是原始错误（连接报错、应答内容、进程退出等）；Windows 上还附 9877 的监听进程
  和各 SketchUp 进程的 PID、运行时长、屏幕窗口。脚本不做归因，据这些事实判断，不要自己另想办法拉起。

开着且服务就绪 = 零动作；没开 = 带一张空白页拉起（约 12–20 秒），SketchUp 会被推到前台。

## 三条纪律

**① 干活只用 `eval_ruby`。**
工具列表里有 `sketchup__eval_ruby` 就直接调用；只有 `mcp_tools` / `tool_search`（启用了延迟加载）时，
用 `tool_search({ names: ['sketchup__eval_ruby'] })` 激活。另外 9 个工具建筑场景用不上。`eval_ruby` 返回**最后一个表达式的 `to_s`**，要看什么就拼成字符串放最后一行。
**不要用 `puts`**——它返回 `nil`，你拿到的是空字符串。

**② 不要自己拼 `open` / `start` 启动 SketchUp**，脚本已经处理好。
进程在但服务不响应时，按 FAILED 提示处理。

**③ `Sketchup.open_file` 之后必须重新校验活动模型。**

```ruby
Sketchup.active_model&.path   # 必须等于你刚打开的那个路径，否则停下来
```

它跟随最前面的窗口，不跟随你刚打开的文档：后台时滞后指向旧文档，关掉一个文档后变 `nil`。
不校验就往下建模，会静默改到用户的另一个文档里。

## Ruby 脚本规范

**每个可能失败的步骤各自 `rescue`，把所有错误一次收集回来再返回**，不要让第一个异常中止整段——
否则 N 个错就要跑 N 轮，每轮还要用户点一次授权。批量设置类 API（`rendering_options`、材质、
图层）尤其要逐项包起来：它们的报错不说是哪一项坏了。

## 开工先探文档

别假设是空的：读 `Sketchup.active_model` 的 `path` / `entities.length` / `layers`。有内容时默认在
其基础上增改，**不要 `entities.clear!`**，确需清空先跟用户确认。

## 按平面图建户型白模：plan_builder.rb

用户给了户型平面图（DWG / DXF）要建模时，**不要现写墙体几何的 Ruby**，按下面的固定流程走：

1. 用 cad 技能的 `plan_extract.py` 把平面图转成 plan.json，把识别结果和「需确认」的默认值告诉用户，确认或修正后再继续。
2. 通过 `eval_ruby` 生成模型（路径用正斜杠）：

```ruby
load '<技能目录>/scripts/plan_builder.rb'
DesignAgentPlanBuilder.build('<工作区>/.design-agent/plans/xxx.plan.json', {
  style: 'modern_minimal',                       # 可选：new_chinese / wabi_wood / light_luxury
  preset_dir: '<技能目录>/../../presets/living-room-modeling-v1',   # 有它时沿用该包的风格贴图
  export_preview_path: '<工作区>/renders/plan_model.png',
  output_skp_path: '<工作区>/plan_model.skp'
})
```

   - 文件分工：`plan_builder.rb` 只是入口（常量、材质、`build` / `measure` / 核对），几何、竖向、屋面、楼面、家具、场地、立面分别在 `plan_builder_geom.rb`、`plan_builder_vertical.rb`、`plan_builder_roof.rb`、`plan_builder_floor.rb`、`plan_builder_furniture.rb`、`plan_builder_site.rb`、`plan_builder_facade.rb`。子文件由入口用 `load` 引入（不是 `require`，改了要能重载），**只 load 入口这一个文件**，不要单独 load 子文件。改了 Ruby 先跑 `npm run test:builder`（桩件 65 项，用假 SketchUp API 校验组层级、板厚、标高、材质），再去 SketchUp 里实测。
   - 墙按洞口拆成墙段、窗台、过梁，不依赖布尔运算；门窗与各房间地面、顶棚一并生成，分别放在 `DA_墙体`、`DA_门窗`、`DA_地面`、`DA_顶棚` 标记里，并建好 `DA_轴测`、`DA_俯视` 两个场景：
     - **精细门窗**：外窗自动按分格生成窗框、竖梃/横档、可开启扇框与双层玻璃，支持飘窗（`bay`，含外挑底板、顶板与三面转角窗）、落地窗、高窗、百叶窗（`louver`）、幕墙（`curtain`）及楼梯半层跨层窗（`spanning`）；门支持单/双开平开门（含门套与门扇）、双轨带框推拉门、卷帘门。
     - **栏杆与挑空区**：栏杆支持 `picket`（立杆）、`solid`（实心栏板）、`glass`（玻璃夹栏）、`louver`（百叶护栏）四种样式；房间 `type == 'void'`（客厅上空 / 挑空）不铺地面与顶棚，并在楼板上自动挖出挑空洞口。
   - 所有几何都在 `DesignAgentPlan_Root` 组里；重复执行只替换这个组，不动模型里其他内容。可选参数：`include_floors`、`include_ceilings`、`include_doors`、`include_windows`、`include_facade`、`include_site`（默认都为 true）、`replace_existing`。
   - 竖向构件：`include_stairs`（楼梯踏步、中间平台、梯井扶手）、`include_slabs`（底层以上的楼板，挖楼梯洞与挑空洞）、`include_roof`（屋面板 + 校准高度女儿墙；plan.json 里有 `roofs` 时改建坡屋顶）对 building.json 默认开、对单张 plan.json 默认关（单张 plan.json 里有用户画的 `roofs` 时 `include_roof` 默认开）；`include_railings`（梯井扶手、阳台与挑空栏杆）默认开。楼梯只建「通到上一层」的那几部（洞口落在上一层外轮廓里），单张平面要强制建楼梯传 `stairs_on_top: true`。分别放在 `DA_楼梯`、`DA_栏杆`、`DA_楼板`、`DA_屋面` 标记里。
   - **建筑外立面与首层室外场地**：当 `building.json` 含立面校准出的 `facade`（勒脚、水平挑出腰线、首层石材基座分色贴面，自动避让首层门窗洞口）或首层含 `site`（局部高差勒脚、散水、直跑/三面回字室外台阶 + 垂带矮墙、直跑/L 形楔形无障碍坡道 + 挡坎 + 扶手、入口雨篷、附墙装饰壁柱与竖向遮阳翼墙）时，分别建在 `DA_立面装饰` 与 `DA_室外场地` 标记里；纯室内平面无此类数据时零影响。
   - 楼梯踏步按各层实际层高重排（≤175 高，踏步宽取图上量到的），不是照抄图上的级数；坡屋顶按 plan.json 的 `roofs` 建（每块坡面 120 厚板、山墙用墙材质、檐口标高 = 楼层 + 层高），轮廓和屋脊由用户在审核框里定；没有梁。
   - 家具：`include_furniture` 默认关，只在出室内效果图时打开，同时传 `furniture_path`（`design-agent/furniture@1` 清单，和 `plan_furnish` 用同一份）。按 `category` 拼成两三个体块（床、沙发、桌、椅、衣柜、马桶、台盆、橱柜、冰箱、洗衣机等），认不出的类别退回一个方块，放在 `DA_家具` 标记里。building.json 要按层放家具时传 `{层号 => 路径}`，只传一个路径则放在底层。
   - 返回 JSON：`status`、墙和洞口数量、各房间地面实测面积、结构外包尺寸 `bounds_mm`（按墙柱外皮计算，与 `plan_verify.py` 严格对齐；另附含飘窗/雨篷/台阶的总外包 `full_bounds_mm`）、`warnings`。单个构件建失败只跳过它自己，错误连构件名写进 `warnings`（形如「墙 W3 建模失败：…」），其余照建、`status` 为 `partial_ok`。不要因为有一条警告就整体重来，按构件名定位后改 plan.json 重建。
3. **数值 + 视觉双闭环核对（交付前必做）**：
   - **数值核对**：执行 `DesignAgentPlanBuilder.measure`，把返回的 JSON 原样写成 `measure.json`，再运行 cad 技能的 `plan_verify.py --plan … --model measure.json`。有不一致时修正后重建、再核对。
   - **视觉验收闸门**：数值通过不等于画面无穿插/悬空。建完后调用 `DesignAgentPlanBuilder.export_acceptance_views('<工作区>/renders/qa')`（或在 `build` 参数传 `export_acceptance_dir`）导出轴测、俯视、南立面、西立面四张着色图，用 `read_file` 看图核对并按 [视觉验收规范](references/visual-acceptance.md) 写出【实际所见】与【验收结论】，通过后再导出和 `deliver`。任务带参考图时还要走规范 §3 的**闭环比对**（定相机同机位导出 → `compose_image_compare` 合成叠图/并排 → 结构化差异清单 → 逐项修正再比对，收敛或满 3 轮为止）；非 plan 流程（自由建模 / trace）给了硬数时，用 `scripts/dimension_assert.rb` 的 `DesignAgentDimensionAssert.check` 做尺寸断言（按组名实测包围盒，pass/fail/missing），补 plan_verify 覆盖不到的场景；数值断言通过后还要跑 `scripts/geometry_lint.rb` 的 `DesignAgentGeometryLint.run('out_json' => '<工作区>/geometry/geometry_lint.json')` 做几何体检（悬空/穿插/法线/多层对齐，判据与 Blender 一致），有 high 级 issue 时闸门阻断交付，须按冲突对定点修复；有 `dimension_source.json` 时改用 `check_source` 从文件生成期望，断言 fail 走「精度三规矩」的自动修正闭环（改数据文件 → 重建 → 复断言，最多 2 轮）。
4. 用户要改尺寸、开间、门窗位置时，改 plan.json 后重新 `build`，不要在模型里手工拉伸墙体（否则下次重建会覆盖，核对也会失效）。
5. **无 SketchUp / MCP 始终连不上时的 `.glb` 兜底路径**：当用户本机未安装 SketchUp 或连接器确实无法连通、且用户仍需要三维白模预览或交付时，不要卡死等待，直接调用 cad 技能的 `plan_export_glb.py --input <xxx.plan.json|xxx.building.json> --out <工作区>/model.glb` 生成标准 glTF 2.0 白模并通过 `deliver` 交付（桌面端右侧 3D 预览器可直接 360° 旋转查看，也可导入 Blender / Rhino / D5）。

家具、软装仍可沿用客厅预置包的模块，或在 `DesignAgentPlan_Root` 之外另建组。

## 参数化组件库（单独补件 / 深化时用）

plan.json 数据流之外的单独补件（加一樘门、一面幕墙、一段栏杆）不要现写几何，
用 `scripts/plan_components.rb`（与 Blender 线同一套布局数学与参数口径）：

```ruby
load '<技能目录>/scripts/plan_components.rb'
DesignAgentComponents.build_json('railing', { 'length' => 4200, 'height' => 900 },
                                 name: '栏杆_阳台_01', origin: [0, 0, 0])
# 返回 JSON：{component, name, parts, bbox_mm, key_dims}，可喂 dimension_assert 断言
```

| 组件 | kind | 主要参数（默认值） |
|---|---|---|
| 门 | `door` | opening_w 900 / opening_h 2100 / double false / with_frame true / frame_w 90 / frame_d 140 / leaf_t 45 |
| 窗 | `window` | width 1500 / height 1500 / sill 900 / kind fixed（sliding 推拉、floor 落地）/ frame 60 / frame_d 100 / mullion_v 0 |
| 楼梯 | `stair` | floor_h 3000 / max_riser 175（级数按层高重排）/ tread 260 / kind straight（double 双跑、quarter L 形转角、three 三跑、spiral 螺旋、curved 弧形、scissor 剪刀）/ turn landing（winder 扇形转角，仅 double/quarter）/ direction（quarter 用 left/right，spiral/curved 用 ccw/cw）/ risers1/2/3 各段级数（缺省自动分配）/ winder_count 3 / flight_w 550 / well_gap 100 / rail_h 900 / inner_r（螺旋默认 120、弧形默认 2400）/ outer_r（螺旋默认 1100）/ step_angle 每级转角（度）/ stair_gap 200（剪刀两梯间隔） |
| 栏杆 | `railing` | length 3000 / height 900 / picket 15 / clear 105（净距上限，实际净距回写 key_dims）/ with_bottom_rail true |
| 幕墙单元 | `curtain_wall` | width 3600 / height 3300 / bay 1200 / row_h 1650 / mullion 60×120 / transom 80（实际格宽回写 key_dims） |

组件落在 `DA_组件` 图层的一个组里，不进 `DesignAgentPlan_Root`（重建 plan 不会冲掉它）；
整户型/整栋仍走 plan_builder，不要用组件库拼整户。布局纯函数有桩件测试
（`npm run test:builder` 里的 test_builder_components.rb）。
楼梯踏步用叠箱建法（每级从地面叠起），**无踏板+梯梁结构做法**（已确认不需要）；
近似口径：扇形踏步以绕 Z 旋转的箱体近似楔形（内窄外宽）、螺旋/弧形/扇形转角
扶手以分段斜杆近似、螺旋中心柱以双向方柱近似圆柱；转角处扶手分段衔接、
平台处有水平段。

### 精度三规矩（与 Blender 线同口径）

- **数据源唯一**：带尺寸的任务开工先落 `<工作区>/<项目>/dimension_source.json`
  （格式 `design-agent/dimension-source@1`，规格源在运行时
  `src/runtime/tools/dimensionSource.ts`，宿主侧加载器是
  `scripts/dimension_source.rb`）。组件参数用
  `DesignAgentComponents.build_from_source('<路径>', '<条目名>')` 只从文件读；
  这是严格模式：不接受额外 `origin`，组件、参数、落位全部以文件为准；临时试值用 `build` 草稿模式，草稿不可交付。
  断言用 `DesignAgentDimensionAssert.check_source('<路径>')`，期望从文件生成。
  要改尺寸**先改文件再重建**，不许边聊边改数；文件随任务产物落盘。
- **模数吸附**：`build` 现给参数先吸附到模数网格（长度/层高 100 档、开间类
  300 档）再生成零件，变更逐项进返回的 `snapped`（原值→吸附值），**必须如实
  转述，不许静默改数**；`key_dims` 是吸附后的值。落位/尺寸来自图纸实测、
  不能吸附时参数里给 `'snap' => false` 关闭。数据文件入口不吸附（文件值
  原样使用——断言期望同出此文件，吸附会让断言永远不过）。构造标准值
  （tread / frame / picket / clear 等）与组件默认值不吸附。
- **断言自动修正**：尺寸断言出 fail 后不要手工拉伸凑数：按修正映射
  （尺寸 id → 数据文件里的组件条目.参数，只登记线性关系）算修正量
  = 期望 − 实测（运行时 `modelingAcceptance.ts` 的 `planDimensionCorrections`
  是口径源），写回 `dimension_source.json` 后重建、复断言，最多 2 轮
  （全过停、无改善停、满 2 轮停）；missing（没测到）、无映射、非线性关系的
  尺寸不可自动修正、逐项列明原因；仍不过如实报告剩余偏差清单，
  **禁止宣称通过**。

## 自由创意建模：trace_manifest 保真闸门（无 CAD 源时必走）

有 plan.json 数据流的建模靠 `plan_extract.py` → `plan_builder.rb` → `plan_verify.py` 保证保真；
**没有图纸/plan.json、只凭参考图或口述的创意建模没有这条数据流**，改走清单闸门：动手建几何之前，
先把"打算建什么"落成 trace_manifest.json 并跑校验，**所有 ERROR 修完才允许建几何**。

1. 在 `<工作区>/<项目>/` 写 `trace_manifest.json`，格式 `design-agent/trace-manifest@1`（字段：
   `source`（kind=reference-image 时必须给 path+sha256+description；creative 给 description）、
   `scope`（workspace 工作区根 + layers 本任务要建的图层名）、`items[]`（每构件 id/kind/name/
   placement 米制 x/y/z/size 米制 w/d/h/rotation_deg/source 依据来源/estimated）、
   `assumptions[]` 估算与假设、`forbidden[]` 禁区）。依据来源必须可追溯：标注/用户原话/AI 估算
   三选一口径，估算的标 `estimated: true`。
2. 跑校验（路径正斜杠）：

```bash
python <技能目录>/scripts/trace_validate.py <trace_manifest.json 绝对路径>
```

   退出码 0=通过；1=有 ERROR，全部修完再建模。WARN 要在交付回执里说明接受理由。
3. 建模完成后**对账**：把实建构件写进 `model_state.json`（见下一节），再跑一次：

```bash
python <技能目录>/scripts/trace_validate.py <trace_manifest.json> --model <model_state.json>
```

   清单内未建成（静默丢弃）或建成超出清单（越界）都会报 ERROR。
4. 用户追加修改时改 manifest 再跑，不要绕开清单直接在模型里"顺手补一个"。

## 续跑交接契约：model_state.json

多轮建模任务每次收尾在 `<工作区>/<项目>/` 落 `model_state.json`，作为唯一交接契约——
子任务每次调用相互独立，磁盘文件比主智能体的转述可信：

```json
{
  "schema": "design-agent/model-state@1",
  "project": "项目名",
  "manifest": "<trace_manifest.json 绝对路径>",
  "script": "<建模脚本或 plan.json 绝对路径>",
  "skp": "<skp 绝对路径>", "preview": "<预览图绝对路径>",
  "items": [ {"id": "W01", "name": "墙体_南侧_01", "layer": "DA_墙体", "status": "built"} ],
  "params": { "层高_m": 2.8 },
  "warnings": ["W3 建模失败：…"],
  "how_to_modify": "改 trace_manifest.json 对应 item 后重建；勿手工拉伸"
}
```

续跑时先读本文件与 manifest，在既有产物基础上改；出新版本用 v2 文件名，创建后不再写旧文件。

## 按需读取的二级文档

- 建模依据里有平面参考图（户型图、总平面、楼层平面、CAD 导出图或照片等）时，先读取 [平面参考图读取](references/floor-plan-reading.md)，按其中的方法提取布局、对象、尺寸与方向并交接，再回到本文件的主流程建模。该文档只管读图；本图没有依据的内容仍按用户授权在主流程里处理。
- 建模完成后执行交付前看图验收时，读取 [视觉验收规范](references/visual-acceptance.md) 并按其中的四视角检查清单和回执格式执行。
- 任务是按单张参考图反推建模（B3.5 参考还原、照片建模）时，先读取 [单图反推依据包流程](references/reverse-modeling-evidence.md)：透视定标（要用户给 1–2 个真实尺寸）→ 深度垫底（有通道才有，没配明示跳过）→ 多视图补图（校验后才可作硬依据），三步产物落成 evidence_pack.json 依据包再开建。曲面/异形主体可用图生 3D 毛坯作形体参考（渠道配了才有 `generate_mesh_draft`）：毛坯进 `REF_毛坯` 图层锁定，照毛坯重建干净模型，毛坯永不直接交付（纪律全文见 blender 技能 references/mesh-draft-workflow.md）。
- 涉及室内家具布置、墙挂电视/柜体朝向与精装布局验收时，读取 [语义验收清单](references/semantic-validation.md)，配合 `plan_verify.py --strict-coverage` 核对图层覆盖率与室内语义关系。

## 已知坑

- 阴影开关在 `model.shadow_info`，不在 `rendering_options`。


### 确定性精度工具（单图反推必用）

- `calibrate_perspective`：给图像宽高 + X/Y 方向各两条平行线 + 已知长度线段的像素端点，闭式解焦距、姿态、机位并写回 evidence_pack.json，产出 Blender/SketchUp 验收相机脚本；前提不满足时如实标注退化原因。禁止只凭截图心算焦距和机位。
- `plan_dimension_correction`：尺寸断言 fail 后按映射表生成修正计划（含防震荡判定），写回 dimension_source.json 后重建复测，最多 2 轮。
