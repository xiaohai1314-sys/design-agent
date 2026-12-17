---
name: cad
description: CAD 读图解析与算量工具箱：解析 DWG/DXF 图幅、文字、尺寸、几何，提取结构化 plan.json/building.json，做立面校准、算量报价与规范初查。读图纸、按图建模、算量或规范初查时使用；要在实时 CAD 里画图、改图时用 multicad 技能。
---

# CAD 读图解析与算量工具箱

## 能力分流（先选对路径）

- **读图解析 / 建模提取 / 算量 / 规范初查（离线，不改原图）**：使用下方 `cad.py`、`plan_extract.py`、`plan_building.py`、`plan_codecheck.py`、`plan_audit.py`、`plan_quantity.py`、`plan_furnish.py` 系列工具。
- **新建 CAD 图纸 / 在实时 CAD 里画图、改图、加标注、插块**：用 **`multicad` 技能**（对应 `multicad` MCP，连接本机 AutoCAD 2018+ / 中望CAD / 浩辰CAD / BricsCAD）。先读该技能的 `SKILL.md`，按其中的任务模式、落图前闸门、分批落图与截图验收流程执行。
- `cad.py export` 输出的 DXF 仅用于把已有几何平移到原点供 SU/Rhino 建模或叠合校核，不替代 `multicad` 正式制图。

## 制图、算量与报价参考

- 出材料清单：读 [材料清单](references/material-list.md)。
- 按单价库估算造价：读 [造价估算](references/cost-estimate.md)。
- 对比多份报价：读 [报价对比](references/quote-compare.md)。

```bash
python <技能目录>/scripts/cad.py <命令> <图纸.dwg|.dxf> [参数]
```

DWG 首次使用时自动转换并缓存。遍历整张图的结果（文字、尺寸、图框，以及顶层实体的包围盒）也按原件内容缓存：大图第一次 `info`、第一次带 `--frame`/`--bbox` 的命令各要把整张图遍历一遍，可能要几十秒；之后同一张图的命令直接读缓存，不再重复遍历。

## 推荐流程

1. **先 `info`**：拿到单位、各 Layout、图幅列表（`frame-N`、范围、图名）、图层与块统计，并看清输出里的「警告」。后面的命令都用 `--frame N` 指定图幅，不用自己估坐标。
2. **按需查**：文字用 `texts`，尺寸用 `dims`，墙线、轮廓、标高线用 `geom`，门、家具、图签属性用 `blocks`。
3. **需要看图时用 `render`**：输出 `design-agent-cad-*.png` 后用 read_file 读取，原像素传入。
4. **建模要底图时用 `export`**：导出平移到原点、按 1:1 比例的 DXF，用于导入 SU/Rhino 或做叠合校核。

## 平面转模型：plan_extract.py

用户要**按自己的户型平面图建三维模型**时，不要手工读线再现写建模脚本，先把平面图转成结构化的 plan.json：

> 优先用 `plan_extract` / `plan_building` / `plan_catalog` / `plan_check` / `plan_quantity` / `plan_furnish` 六个工具（参数类型化、路径限定在工作区内、直接返回 JSON 摘要），下面命令行里写的参数与工具一一对应。只有工具没覆盖的用法才退回 `execute` 跑脚本。

```bash
python <技能目录>/scripts/plan_extract.py 平面图.dwg [--frame N | --bbox x0,y0,x1,y1] [--height 2800] [--building-type residential] [--ground-layer 图层] [--canopy-layer 图层] [--trim-layer 图层]
```

- **施工图先列图框**：一张图里常并排画着各层平面、剖面、立面。先跑 `--list-plans`，输出每个图框的编号、图名、图种（平面 / 立面剖面 / 目录说明 / 未知）、楼层、修订号、图号、比例、日期、尺寸和框内主要图层，以及自动选择理由；再用 `--frame N` 只提取一个。检测到多个图框又没指定时脚本会拒绝提取并列出清单——整张一起提会把几个平面混成一个，墙、门窗、房间全串。
- **多文件项目先建图纸目录**：用 `plan_catalog.py` 递归扫描项目目录下的 DWG/DXF，按文件内容 sha256 去重（重复文件保留记录但不再列图框），逐图列出图框元数据与选择理由；单张图纸读取失败只记入目录错误，不中断整批扫描。

```bash
python <技能目录>/scripts/plan_catalog.py 项目图纸目录 [--out catalog.json] [--with-entities]
```

- **门窗表核对**：图纸里带门窗表时，`plan_extract.py` 会自动解析门窗表图框并与平面洞口逐项核对，把证据与冲突写入 `plan.json` 的 `opening_evidence`（漏项、数量不符、尺寸不符、表外洞口），错误同时进入 `warnings`。也可单独运行 `plan_schedule.py <图纸> --plan <plan.json>`；立面校准后的窗台/窗高会带 `sill_source=height_source=elevation` 标记，随证据一并保留。
- 天正常把几十个图幅平铺在同一张图纸边框里。这种图按「带图名的闭合矩形」分幅（图名如「一层平面图」「南立面图」），不是按包含关系——它们全被外面那张图纸边框包着，按嵌套图框的规则会被当成内边框丢掉。所以一份施工图能列出几十个图幅，选平面图那个再提取。
- 没有图框的图纸按整张处理，行为和以前一样。
- 输出 `<当前目录>/.design-agent/plans/<图名>.plan.json`：墙体中心线与厚度、挂在墙上的门窗洞口（偏移、宽、窗台、高、平开 / 推拉）、柱（中心、截面、高）、房间轮廓与面积，坐标单位统一为毫米、以外包框左下角为原点。柱是单独输出的——不给的话模型里就没有柱。
- **楼梯间 / 电梯井与挑空区**：楼梯间 / 电梯井房间 `type` 是 `stair`（上层楼板留洞、不做顶棚）；标注「上空 / 挑空」（如客厅上空、门厅挑空）的房间 `type` 是 `void`（`area_m2` 记为 `0`、轮廓面积记在 `void_area_m2`，本层楼板开洞、无墙临空边自动补玻璃护栏，算量不重计地面、规范初查不误判面积与采光）。
- **精细门窗与栏杆样式**：除普通门窗编号（M0921、C1515）外，自动识别 `PC` 飘窗（或按凸出外墙外皮的窗台轮廓量取 `bay_depth` / `bay_side`）、`LC` 落地窗、`GC` 高窗、`BC` 百叶窗、`MQ` 幕墙、`TLM` / `PM` 推拉门、`JM` 卷帘门，并按门宽或双门弧识别单 / 双开门（`leaves`）；栏杆支持 `picket`（立杆）、`solid`（实心栏板）、`glass`（玻璃夹栏）、`louver`（百叶护栏）四种样式。门窗块实测宽度与编号相差 5% 以内时改用编号名义值、洞口中心不动；差 5%–10% 按实测值算并提示核对编号。
- **首层室外场地与平面外附装饰构件（`site`）**：当建筑外墙外皮轮廓以外存在室外负标高、台阶（`GROUND` / `STAIR` 图层上的单向直跑台阶 + 平台 + 垂带矮墙、或回字形三面踏步 `wrap3`；室外 `STAIR` 图元自动与室内楼梯分离，不再误报「两侧没墙」）、无障碍坡道（直跑 / L 形折返 + 挡坎 + 扶手）、散水（`apron`）、入口雨篷（`KX` 看线框 `canopies`）或附墙装饰壁柱 / 竖向遮阳翼墙（`立面墙线` 等图层 `trims`）时，`plan_site.py` 按就近实测负标高自适应生成局部勒脚与场地数据（支持平缓入户与坡地南北不同高差，不写死固定高差）。**纯室内家装平面无室外证据时不输出 `site` 字段，保持零污染**。
- **房间带面积置信度**（`confidence`）：`high` = 有闭合轮廓线、或泛洪出的房间被墙围住（轮廓贴合墙体，面积可靠）、或与图上标注面积一致；`low` = 泛洪没围住退回了矩形、或与图上标注差 10% 以上。**`low` 的房间算量和报价前要人工核对轮廓**，规范初查遇到 `low` 也不判「不满足」，只标「需注意」。
- **房间合计占外包面积明显偏低时直接报警**：正常平面里房间要占掉大半外包面积；低于一半说明房间没识别全或墙体识别不完整，这时的房间数据不要用于算量。遇到这种警告，先看图上有没有房间轮廓线（用 `--room-layer` 指定），再检查 `--wall-layer` 是不是选错了图层——选错墙层时泛洪出来的都是碎块。
- 墙体从成对的平行墙线识别（厚 50–600），门按门弧定位，窗与推拉门取墙厚范围内的图元；房间优先用闭合的房间轮廓线，没有时从房间名出发**泛洪**，取被墙围住的那一片作为轮廓——L 形空间、走廊、异形房间都能算对，墙线在门窗洞口处是连续的，不会从门口漏过去。泛洪没围住的（敞开的大厅、隔断没画）退回「向四周找最近墙内皮」的矩形，并标成低置信度。
- 图层按名称自动识别（墙 / WALL、门 / DOOR、窗 / WIND、房间 / ROOM）；识别不到墙体时脚本会列出图层清单，用 `--wall-layer` 等参数指定。中文施工图常用缩写图层（QT 墙体、MC 门窗），自动识别不一定命中，列完图层后按实际指定更稳。
- stdout 的「需确认」记录默认值和推断结果（层高、门高、窗台、推断的过道和房间）。用户已要求自动完成或先出方案白模时，将普通默认值保留在 assumptions 后继续；不能把估算称为实测。若缺少首要硬尺寸、图纸事实冲突或无法判定核心构件，先读原图和关联平立剖诊断，仍无法解决才询问。自检中轮廓与图上面积文字冲突不能靠改文字消除。
- **人工审核：`review_plan` 工具**。用户要求人工审核，或存在自动诊断无法解决的关键歧义时再调用，避免把每个自动建模任务都卡在确认框。界面中可删 / 加 / 拖墙、改墙厚，门窗互改、改尺寸挪位置，加删柱，改房间名、拖房间轮廓，改楼梯单双跑和方向，或改图层用途后重新识别。确认后 `plan_revise.py` 合入并重算派生数据，之后使用这份 plan.json。
  - 审核框里有「屋顶」与「场地」页签：
    - 「屋顶」页签：坡屋顶的形式是项目事实，AI 读不出来，**必须让用户在这里定**——点「加屋顶」按建筑外轮廓起头，再画屋脊（两点），选四坡 / 双坡 / 单坡和坡度、挑檐。坡面、斜脊、天沟、山墙由 `plan_roof.py` 按轮廓和屋脊算，确认后写进 plan.json 的 `roofs`。一栋房子可以有多块屋顶。L / T / U 形轮廓用四坡可以整块画；**双坡 / 单坡只适用于没有凹角的轮廓**，凹轮廓要按翼分成几块屋顶、每块各画一条屋脊（工具会报警）。屋面高度以外墙线处的层顶为 0，有挑檐时檐口外沿比层顶低 挑檐×tan(坡度)。
    - 「场地」页签与构件精细属性：可增删改室外直跑 / 三面台阶、直跑 / L 形折返无障碍坡道、入口雨篷、壁柱 / 遮阳翼墙及室外地坪标高，也可在右侧属性栏调整本层层高、门窗样式（含飘窗挑深、分格列数）、栏杆样式与房间类型（普通 / 楼梯间 / 挑空上空），确认后 `plan_revise.py` 自动重算派生三维几何。
  - 审核过的 plan.json 带 `review.status = confirmed`，人改过的构件带 `manual: true`。`plan_extract` 再往同一路径写会拒绝（防止冲掉人工修改），确实要重来才加 `--force`（工具参数 `force`）；自动识别的原始结果备份在 `<图名>.auto.plan.json`。
  - 修改墙和门窗必须用 `plan_revise` 同步重算房间、柱区段和楼梯洞。自动模式调用该工具继续推进；需要用户裁决时才用 `review_plan`，不要因修正数据无条件弹审核框。
  - 多层：逐层 `plan_extract --frame` 到 `<图名>.<图幅>.plan.json`，按上述条件决定是否人工审核，`plan_building` 可用 `--use-plan 层号=路径` 指定已有平面，避免重复识别。

### 自动图纸结构白模

- 用户没有指定原生宿主格式、只需三维结构白模时，提取后调用 `auto_model_plan(plan_path)`：工具执行派生数据修复、GLB 导出、真实顶点回读、墙体位置/尺寸/体积、洞口空腔与柱/地面核对。源图纸不改，修复后的源快照、实测和报告随任务包保存。
- **原图独立核对**：自动建模前会用原始 DWG/DXF 重新提取基线，与当前平面逐项比对，拦截从提取结果删掉/改动洞口、重叠洞口、无效房间轮廓和漏图层；人工审核确认（`review.status=confirmed`）或构件 `manual=true` 的改动记为提示，不当作错误。也可单独运行 `plan_original_check.py --plan <plan.json>`；核对结果写入 `acceptance/original-check.json`。
- `readyToDeliver=true` 后立即 `deliver` 交付返回的 `modelPath`；交付工具会再次实测并检查源数据与模型是否变化。不要停在“脚本已写好”或询问是否继续。
- **预览与正式交付**：层高仍为默认值或待确认时，自动建模仍会生成可查看的预览模型（`previewReady=true`、`previewOnly=true`），但 `readyToDeliver=false` 且 `deliver` 会拦截；确认层高后重跑 `auto_model_plan` 才能正式交付。
- `readyToDeliver=false` 时按 blockers 修正提取结果后重调；不能改用户硬尺寸来消除偏差。水平或竖直墙扣柱、正交地面扣柱可直接建模并复验。若返回 `review_tangent_source`，先核对图框、图层映射和已有 T3 副本，不能直接忽略未核实图层。斜墙或弧墙扣柱、多层楼梯穿板等未覆盖能力需切换相应宿主，原生模型通过 `check_modeling_gate(job_dir, refresh=true, model_paths=[模型路径])` 登记，再在 deliver 模型项传 `modeling_job_dir`。
- 这条路径验收的是图纸结构网格，不等于照片还原、施工深化或视觉验收。来源中的默认值与推断项随 assumptions 如实说明。
- 天正图纸先按下文「注意」里的方法导出 T3 再提取。
- **整栋楼建多层与立面/剖面校准**：各层平面分别提取后合并成 `building.json`，支持逐层独立层高及从 CAD 立面 / 剖面图自动校准真实竖向尺寸：

```bash
python <技能目录>/scripts/plan_building.py 施工图.dwg --auto [--storey 3000] [--heights 1=4200,2..5=3600]
python <技能目录>/scripts/plan_building.py 施工图.dwg --level 1=frame-5 --level 2=frame-9 --elev-frame frame-6
python <技能目录>/scripts/plan_building.py 一层.dwg --level 1=. --elev-file 南立面.dwg --elev-file 1-1剖面图.dwg
```

`--auto` 按图名里的层数挑平面（一层 / 二层 / 负一层 / 十一层；屋顶层排到最高层之上；标准层需用 `--level` 指定），同时自动扫描同图中的立面图 / 剖面图图幅（也可用 `--elev-frame` 或跨文件的 `--elev-file` 指定，`--no-auto-elev` 关闭自动扫描）。`plan_elevation.py` 通过标高符号链（`Y → Z`）和轴号配准（`X → 平面轴网`）校准各层真实标高与层高（同步重排各层墙高、柱高与楼梯踏步）、屋面女儿墙真实高度、外窗真实窗台高、楼梯间半层跨层窗（`spanning: lower/upper` 上下两层连贯开洞），并提取室外地坪勒脚、水平挑出腰线 / 檐口线脚（`cornices`）及首层石材基座分色饰面（写入 `building.json` 的 `facade`）。各层优先按轴网交点对齐，无公共轴网时退回外包框左下角对齐。
- 建模用 sketchup 技能的 `plan_builder.rb`（`plan.json` 和 `building.json` 都能读）；建完把模型实测结果交给 `plan_verify.py` 核对：

```bash
python <技能目录>/scripts/plan_verify.py --plan xxx.plan.json --model measure.json
python <技能目录>/scripts/plan_verify.py --plan xxx.building.json --model measure.json
```

`measure.json` 是 `DesignAgentPlanBuilder.measure` 返回的 JSON 原样保存的文件；多层时它按层输出，核对也按层号逐层比。退出码 0 表示全部一致；有差异时逐条修正（改 plan.json 重建，或在模型里补改）后再核对一次，**核对通过之前不要交付**。

### 图层覆盖率闸门：数值核对发现不了「漏图层」

`plan_extract.py` 会把每个非空图层的去向记进 `plan.json` 的 `layer_coverage`：

- `coverage_gaps` —— 图层已映射成某个角色，但实际产出 0 个对象（例如映射成 `wall` 却一段墙都没提到）；
- `unmapped_suspect` —— 图层没映射，但图元数 ≥ 8 或名字像构件层（`WALL` / `墙` / `门` / `窗` / `楼梯` / `屋面` / `柱` / `栏杆` …）；
- `ignored_expected` —— `DIM` / `TEXT` / `HATCH` / `图框` 这类辅助层，属于正常忽略，不用管。

提取完先看 `layer_coverage`，再用严格模式跑一次核对：

```bash
python <技能目录>/scripts/plan_verify.py --plan xxx.plan.json --model measure.json --strict-coverage
```

带 `--strict-coverage` 时，未排除的 `COVERAGE_GAP` 与 `UNMAPPED_SUSPECT` 都算失败；墙体缺口在任何模式下都是失败。

**这是最容易翻车、而数值核对完全发现不了的一类错误**：施工图里同时有 `0-100承重墙`、`0-112加建墙体`、`0-112拆改墙体` 三张墙层，只映射了第一张，模型就少一半墙——`plan_verify` 拿剩下的墙去比，尺寸分毫不差，照样退出码 0。

处理方式：先在 `--list-plans` 的图层清单里确认漏的那层是什么，补进 `plan_extract.py` 的对应 `--*-layer` 参数重新提取。确认某个图层确实不该用（例如纯标注层被名字误判），把它写进 `plan.json` 的 `layer_exclusions` 数组再跑一次。**不要把 `UNMAPPED_SUSPECT` 当噪音跳过**——先看清它到底是什么层，说不清就报给用户。


## 基于 plan.json 的规范初查与工程量

同一份 plan.json 还能直接用于：

```bash
python <技能目录>/scripts/plan_codecheck.py --plan xxx.plan.json [--building-type residential] [--ceiling-height 2600] [--rules 规则.json]
python <技能目录>/scripts/plan_quantity.py --plan xxx.plan.json [--prices 单价表.json] [--ceiling-height 2600] [--out 报价.xlsx]
```

- **`plan_codecheck.py`**：检查房间面积、门洞宽度（自动区分户门、卧室门、厨房门、卫生间门）、层高与净高、外窗窗台防护、直接采光。输出问题清单（.md / .json）和标注图（.png，问题位置画红圈编号）。默认规则 `plan_rules.residential.json` 按 GB 55038-2025《住宅项目规范》整理，**只作初查**：对“不满足”的条目，下结论前用 `retrieve_regulation_chunks` 检索现行条文核对；项目所在地有更严的地方标准时，复制规则文件修改后用 `--rules` 指定。
- **建筑类型是项目级设置**：优先用项目档案 `project.json` 里的 `building_type`，提取时用 `--building-type` 写进 plan.json（`plan_building` 会写进每一层），初查时按它选规则库。**不要每层各猜各的**——按房间名逐层猜会出现「三层有会议室就判成办公」，同一栋楼各层结论不一致。只有项目里没定、plan.json 里也没有时才按房间名识别，并在报告里注明来源。
- **规则库只对声明过的建筑类型生效**：规则文件用 `building_types` 声明适用范围（住宅库是 `["residential"]`）。建筑类型按上面的顺序取（`--building-type` → plan.json → 按房间名猜），识别不出时是 unknown。**类型不在范围内时不判定**，只写一份说明为什么没判的报告、退出码 2 —— 拿住宅限值去判教室和病房，报出来的「不满足」全是误报，比不判更糟。这时要如实告诉用户「这份规则库不适用于这类建筑」，并说明可以复制规则文件改 `building_types` 后按对应规范填限值，**不要自己编规范条文**。
- **房间没识别全时也不判定**：识别到的房间合计不到外包面积一半时同样退出码 2，报告里说明原因。房间漏了一半，面积、门洞、采光都是拿错数在判。
- **`plan_quantity.py`**：按房间计算地面、墙面（扣门窗洞口）、顶棚、踢脚线、防水面积，统计门窗表和墙体体积；给了 `--prices` 时生成报价单。输出 `.xlsx` 时包含「报价单 / 房间明细 / 工程量汇总」三张表，房间明细带面积置信度，金额是公式，用户改单价会自动重算；输出 `.json` 时供汇报包使用。单价表格式见 `resources/presets/price-table.sample.json`，**其中的数值只是示例，不是市场价**，用户没有提供单价表时要明确告诉他。
- 两个脚本都需要吊顶后的净高时用 `--ceiling-height`，不给则按层高计算并在结果里注明。

### 平面综合审查：plan_audit.py

```bash
python <技能目录>/scripts/plan_audit.py --plan xxx.plan.json
python <技能目录>/scripts/plan_audit.py --building xxx.building.json
```

- 单层查几何自相矛盾（门窗重叠、洞口超出墙长、柱压洞口、墙端头没接上）、走道净宽、楼梯踏步、坡道坡度；`--building` 再加多层联合：上下层柱/墙对位、楼梯洞口衔接、管井对位。
- **几何类是图纸自相矛盾**，直接判不满足或需注意；**尺寸类按设计常规给需注意**，`clause` 留空——这些限值随建筑类型和地方标准不同，正式结论前必须用 `retrieve_regulation_chunks` 检索现行条文核对，**不要把常规值当规范条文**。
- 输出 `<图名>.audit.json`（与 codecheck 同一套 findings 结构，网页 / PPT / 审图面板都能直接读）和同名 `.md`；退出码 1 表示有「不满足」。
- 多层检查先按轴网对齐；各层都没有轴网时按外包框对齐并给「多层对齐」提示，这时结论仅供参考。若两层外包框尺寸相差超过 `multi_floor.bounds_outline_tol`（默认 5%），说明按外包框对齐必然错位，只报一条对齐告警、跳过这一对楼层的逐项对位检查，不要拿错位的坐标报一堆「柱不对位」。
- 消防疏散距离、安全出口数量、无障碍通行宽度、门开启方向冲突仍未覆盖，报告里要如实说明这些没查。

## 家具布置校验与出图：plan_furnish.py

用户要在户型里摆家具、或者拿来一版布置要核的时候：

```bash
python <技能目录>/scripts/plan_furnish.py --plan xxx.plan.json --furniture 家具.json [--out 布置.dxf] [--min-passage 500]
```

家具清单（`schema: design-agent/furniture@1`）每件给 `id` / `name` / `room` / `category`，几何二选一：`rect`（中心点 `cx`、`cy`，`width`、`depth`，`rotation` 逆时针角度）或异形家具的 `polygon`。`room` 写房间 id 或房间名，不写就按家具中心落在哪个房间判断。

- **校验的是几何关系，不是看图比对**：家具是已知坐标，墙、洞口、房间轮廓也在 plan.json 里，所以能直接算出来。查五项：穿墙（压进墙体超过 `--tol-area`，默认 2000mm²）、出房间、家具重叠、挡门、无效缝隙（离墙在 `--min-passage` 以内又贴不上，既卡不进也走不过去）。
- **挡门查的是通行区不是开启弧**：门洞两侧各取 洞口宽 × 门宽 的范围，门扇往哪边开都覆盖得到；plan.json 里没有铰接侧，画不出真实开启弧。要按实际铰接方向核，只能人工看图。
- 输出：`.dxf`（`A-WALL` / `A-ROOM` / `A-FURN` / `A-CHECK` 四个图层，问题处画圈编号）、同名 `.json` 清单、同名 `.png` 标注图（`--no-png` 关掉）。退出码 0 = 没有不满足项，1 = 有。
- **本工具只校验和出图，不生成布置方案**。方案要先有——用户给的、或者按需求排出来再交给它核。它不判断家具尺寸是否合理、功能分区对不对，这些仍要人工看。
- `plan.json` 里的房间轮廓是墙内皮；家具贴墙时按 `--tol`（默认 5mm）容差算作贴上了，不会误报成出房间。

## 公共参数

| 参数 | 作用 |
|---|---|
| `--layout ID` | `model`（默认）或 `layout-01` 等，也接受 Layout 名 |
| `--frame N` / `--bbox x0,y0,x1,y1` | 查询范围（图纸坐标）；二者只给一个 |
| `--inside` | 必须完全落在范围内才算（默认与范围相交即算） |
| `--layer 模式` | 图层过滤：逗号分隔，含 `*?` 时按通配，否则按子串，不区分大小写。例如 `--layer 墙,WALL` |
| `--origin x,y` / `--origin bbox` | 输出坐标减去原点；`bbox` 取查询范围的左下角，得到本地坐标 |
| `--out 路径` | 写入文件（`.json` 为 JSON，其余为文本），stdout 只回执；不给则直接打印 |
| `--format text\|json` / `--limit N` | 输出格式；stdout 默认最多 200 条，`0` 为不限，写文件时默认不限 |

## 命令

- **`info`**：概览。图名取自图签里各图不同的字段（如"平面布置图 PL-04"），另附框内最大字号文字作线索；两者都识别不出时留空。
- **`texts`**：文字，包括块属性和块内文字，按阅读顺序排列。
  - `--match 正则`：过滤。
  - `--query 问题`：按相关度排序。
  - `--with-dims`：把尺寸的显示文字也列进来。
  - `--sort size`、`--unique`、`--min-height`：按字号排序、去重、限最小字高。
- **`dims`**：尺寸标注，给出测量值、图上显示文字、方向（水平/竖直）和两端测量点。
  - `--orient h|v`：只要水平或竖直标注。
  - `--range 最小,最大`：按测量值过滤。
- **`geom`**：块炸开、曲线离散后的线与轮廓。块内画在 0 层的实体随块引用的图层。
  - `--type LINE,LWPOLYLINE`、`--closed` / `--open`、`--orient h|v`、`--min-length`、`--min-size 宽,高`、`--max-size`：按类型、闭合、方向、长度、尺寸过滤。
  - `--top-level`：不炸块，比如在立面图里排除嵌入的索引平面图。
  - `--include-dims`：包含尺寸线本身。
  - `--points`：列出全部顶点。
- **`blocks`**：块引用的名称、插入点、旋转、缩放、包围盒和属性。`--name 模式` 按块名过滤，`--nested` 同时列出嵌套块。
- **`render`**：出图。
  - 不带范围参数时出总览；`--frame`、`--bbox` 可重复，每个出一张图；`--panels` 出总览外加各图幅。
  - `--layer` 只画指定图层；`--highlight 墙,WALL` 把匹配的图层标红、其余变浅灰；`--monochrome` 全黑出图，用于看清浅色标注；`--all-layers` 忽略图层的关闭和冻结状态。
  - 图片默认写到 `<当前目录>/.design-agent/cad/<图纸名>/`；stdout 列出每张图的模型范围、比例和字高（像素）。
- **`export`**：几何导出为 DXF（默认）或 `.json`。过滤参数同 `geom`；`--with-text` 同时导出文字；保留原图层和单位。

## 示例

下面省略了 `<技能目录>/scripts/` 前缀。

```bash
python cad.py info 施工图.dwg
python cad.py geom 施工图.dwg --frame 5 --layer 墙,WALL --origin bbox            # 平面墙线，转为本地坐标
python cad.py dims 施工图.dwg --frame 5 --orient v --range 1000,20000            # 竖向大尺寸
python cad.py geom 施工图.dwg --frame 14 --top-level --orient h --min-length 3000 --origin 129250,-243492   # 立面标高线
python cad.py texts 施工图.dwg --match "^\+?\d+\.\d{3}$"                        # 标高文字
python cad.py render 施工图.dwg --frame 5 --highlight 墙,WALL
python cad.py export 施工图.dwg --frame 5 --layer 墙,WALL --origin bbox --out 平面底图.dxf
```

## 注意

- 坐标一律是图纸单位（`info` 给出单位）。同一实体在各条命令里的 id 相同：顶层实体用 handle，块内实体用"handle.序号"。
- 文字框是按锚点、字高和字数估算的，锚点坐标是精确的；尺寸以测量值为准，显示文字可能被改写过。
- 图名来自规则识别，不是图纸声明；下结论前，用 `texts --frame N` 或出图核对一下。
- **警告「图中含天正（Tangent）自定义对象」**：天正的墙、门窗、标高、文字、尺寸是私有对象，转换时会丢掉或只剩线条。此时墙体缺失、没有标高文字、没有房间名都是读取的缺失，不是图纸没有；不要据此下结论或开始建模。把警告里的做法告诉用户：在天正里用「图形导出」另存为 T3 版本（普通 DWG，不是仅另存为低版本），换这份副本再解析。
- 按图层或类型查几何时尽量带上 `--layer`、`--type`：它们在离散曲线之前就过滤，范围里不要的图元不会被白白展开。
- `render` 出现"字高偏小"时，要缩小范围（`--frame`/`--bbox`），不要加大像素；出图空白且 `info` 提示多数实体在关闭的图层上时，加 `--all-layers`。
- 出现 `CAD_RENDER_DEGRADED` 说明有较多实体没画出来，不能单凭图片判断某样东西"不存在"。

## 设计变更联动：project_change.py

修改层高或材料并保留原方案时，用 `project_change.py`（或运行时工具 `project_change`）先预览再应用：

```bash
python <技能目录>/scripts/project_change.py --root <项目根目录> --action preview --change '{"storey_height_mm":3900,"level":3}'
python <技能目录>/scripts/project_change.py --root <项目根目录> --action apply --change '{"material_change":{"from":"石材","to":"铝板"}}'
python <技能目录>/scripts/project_change.py --root <项目根目录> --action rollback --version-id <版本号>
```

- 影响范围覆盖项目档案、平面/整楼、工程量、报价、汇报与效果图；应用时在 `.design-agent/versions/<version_id>/` 备份被修改的源文件并写入变更清单。
- 被影响但尚未重算的旧成果列入 `stale`，不能当作最新版交付；层高变更只调整与旧层高一致的墙高，保留人工矮墙等非统一层高墙体。
- 回滚会恢复该版本修改过的档案与平面文件，并保留回滚记录。


## 多方案自动生成与评估：plan_schemes.py

同一任务书生成多套候选方案，先检查硬约束（面积上下限、房间数、必需功能、层高、预算上限），再按指标权重排序并输出取舍与淘汰原因：

```bash
python <技能目录>/scripts/plan_schemes.py --brief 任务书.json --base-plan 基准.plan.json --out .design-agent/report/scheme-evaluation.json
```

- 任务书 schema 为 `design-agent/scheme-brief@1`；`variants` 会基于 `base-plan` 复制并应用 `overrides`（`room_names` / `room_functions` / `drop_rooms` / `add_rooms` / `storey_height_mm`）自动生成候选平面，输出到 `--out-dir`（默认 `.design-agent/plans/schemes`）；也可在 `candidates` 直接引用已有 `plan.json`。
- 报价不完整（缺项/待补单价）时，若任务书要求预算上限，该候选按硬约束淘汰，不得宣称满足预算。
- 运行时工具 `plan_schemes` 与脚本一一对应。

## 限额设计：plan_budget.py

按工程量与单价表核对预算；超预算时给出材料/工艺替代项、节省金额与影响：

```bash
python <技能目录>/scripts/plan_budget.py --plan plan.json --prices 单价表.json --budget 180000 --alternatives 替代项.json
```

- 替代项可来自替代项文件（`design-agent/budget-alternatives@1`）或单价表的 `alternatives` 字段；每项写 `code` / `applies_to`、`price`、`waste`、`impact`。
- 报价缺项、无单价或零价时状态为 `incomplete`，`satisfied=false`，必须如实说明不能判定满足预算；只有报价完整且总价不超过预算才是 `satisfied`。
- 运行时工具 `plan_budget`。

## 跨专业碰撞检查：clash_check.py

检查梁与风管、管线与洞口等跨专业构件的空间冲突：

```bash
python <技能目录>/scripts/clash_check.py --model 构件模型.json --previous 上次检查.json --out .design-agent/report/clash-check.json
```

- 输入 schema 为 `design-agent/clash-model@1`：`components` 支持 `box` 或管线 `start`/`end`/`diameter`；默认配对 `beam:duct` 与 `pipe:opening`，可用 `--rules` 调整。
- 每条冲突带构件编号、楼层、重叠坐标中心/包围盒与视图（`view.level/center/bounds/label`）；复检传 `--previous`，输出 `diff.new / existing / resolved`。
- 宿主接入：Blender / SketchUp 的 `geometry_lint` 已支持 `da_kind` 为 `beam` / `duct` / `pipe` / `opening` 的构件（`da_discipline` 可覆盖专业），报告含这些构件时自动附带 `components`，可直接作为 `clash_check.py --model` 的输入复检。
- 三维回查：`--glb`（或 `clash_export_glb.py`）把 MEP 构件导出为 GLB 白模，每个构件带 `kind=mep`、类别/专业/楼层与 `clashes`（含复检 `diff_status`）；报告记录 `glb` 路径，在预览页打开 `clash-check.json` 可点「3D 查看碰撞」，再点击梁/风管/管线/洞口即显示碰撞卡。
- 运行时工具 `plan_clash`（默认同时导出 `.design-agent/report/clash-model.glb`）。

## 客户意见自动整改：client_feedback.py

把聊天截图/纪要/PDF 批注中提取的意见转成可定位修改项：

```bash
python <技能目录>/scripts/client_feedback.py --input 意见.json --plan plan.json --out .design-agent/report/client-feedback.json --report .design-agent/report/客户意见整改对照表.md
```

- 输入支持 JSON（`design-agent/client-feedback-input@1`）或纯文本（每行一条）；`--pdf 批注.pdf` 直接用 pypdf 读取 PDF 批注（FreeText / 高亮 / 便签等），保留页码、矩形、批注类型与作者；位置按 `plan.json` 房间名匹配到房间编号与中心坐标。
- 自动合并重复意见；同一位置同一对象的互斥要求（保留/删除、放大/缩小、增加/取消、不同替换要求）单列并标记 `conflict_ids`，未确认前不得同时执行；输出整改前后对照表。
- 运行时工具 `client_feedback`。

## 项目长期记忆规则库（运行时工具 project_rules）

已确认的图层映射、材料、建模与排版规则用 `project_rules` 沉淀：支持项目 / 客户 / 个人三种作用域，先用 `action=preview` 预览是否生效、是否重复及风险，再 `add`；客户规则必须带 `client_id`，只在客户 id 匹配的项目加载，不跨项目误用；`disable` 停用、`enable` 启用、`revoke` 撤销。生效规则自动注入系统提示词。


## 构件证据台账：plan_evidence.py

为每个门窗洞口汇总平面、门窗表、立面校准的来源、定位与冲突，可回查模型里的窗来自哪份资料：

```bash
python <技能目录>/scripts/plan_evidence.py --plan plan.json [--source 图纸.dxf --frame 门窗表] --out .design-agent/report/component-evidence.json
```

- 输出 schema 为 `design-agent/component-evidence@1`：每个构件带 `component_id`（楼层/洞口编号）、楼层、所在墙、沿墙偏移与范围、宽/高/窗台取值、`sources`（plan / schedule / elevation）与 `conflicts`；立面校准过的洞口额外记录 `elevation_source` / `elevation_frame` / `elevation_frame_label` / `elevation_title`，证据台账据此回查具体立面文件与图幅。
- `plan.json` 已内嵌 `opening_evidence` 时可直接使用；传 `--source` 会重新解析门窗表并与当前平面比对。
- 校准台 `diagnose-building` 报告同步携带 `evidence`，第 4 步精修中选中门窗（或点选本层构件证据列表）即在侧栏显示定位、宽/高/窗台取值来源、立面来源文件与冲突。
- GLB 白模导出为门窗单独写入 `kind=opening` 构件记录（`component_id`、楼层、所在墙、宽/高/窗台与材质三角面范围）；校准台 3D 预览点击门窗时按命中三角面回查并弹出同一张构件证据卡。
- 运行时工具 `plan_evidence`。
