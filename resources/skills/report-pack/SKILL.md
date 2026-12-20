---
name: report-pack
description: 一键方案汇报包：把读图、平面数据、项目档案、规范初查、工程量、情绪板、效果图串成一套带检查点的流程，最后组装成汇报 PPT（报价为可选步骤）。用户要“出一套方案汇报”“做方案汇报包 / 提案 PPT”“从图纸到汇报全流程”时使用；只做其中单项（只出图、只算量）时直接用对应技能，不走本流程。
---

# 方案汇报包

一套从图纸到汇报的固定流程。每个阶段结束都有**检查点**：把本阶段结果简要告诉用户，用 `ask_user` 确认或修正后再进入下一阶段。所有中间产物放在工作区的 `.design-agent/report/` 下，最终 PPT 用 `deliver` 交付。

开工先用 `write_todos` 列出下面七个阶段，逐个推进；中途中断后可以从断点继续，已完成的阶段不要重做。

## 阶段与检查点

| # | 阶段 | 做什么 | 检查点（问用户） |
|---|---|---|---|
| 1 | 资料与档案 | 读 `project_profile(action="get")`；缺少类型、面积、风格方向、预算、硬约束时用 `ask_user` 一次问齐，确认后 `update` 写回 | 档案内容是否正确 |
| 2 | 平面数据 | 有 DWG / DXF 时用 cad 技能的 `plan_extract.py` 生成 plan.json，把墙、门窗、房间面积和“需确认”的默认值告诉用户；确认后 `project_profile(action="import_plan")` | 识别结果与层高、门高等默认值 |
| 3 | 规范初查 | `plan_codecheck.py --plan …`，得到问题清单和标注图；几何 / 尺寸 / 多层联合用 `plan_audit.py`。对“不满足”的条目，用 `retrieve_regulation_chunks` 检索现行条文核对后再下结论 | 问题是否要调整平面，或在汇报中标注为待解决 |
| 4 | 工程量（报价可选） | **默认出工程量**：`plan_quantity.py --plan … --out .design-agent/report/quantity.json`。用户明确要报价时再加 `--prices <单价表>` 并输出 `.xlsx`；没有单价表先问用户，只能用示例单价表时必须在汇报里注明“示例单价” | 工程量与净高是否合理；要报价时再确认单价表 |
| 5 | 风格意向 | 按 image-prompt-rewrite 技能出一张情绪板（moodboard），风格、主材、否决项以项目档案为准；用 `review_image` 审查 | 风格方向 |
| 6 | 效果图 | 选 3–5 个关键空间（默认客厅、餐厅、主卧，按用户要求增减）。有 SketchUp 白模时用模型视图作底图 `edit_image_with_ref`，否则用平面与档案写提示词 `generate_image`。每张都 `review_image`，不通过按 `prompt_fix` 重出一次 | 是否满意、哪张要重出 |
| 7 | 组装汇报 | 写 `.design-agent/report/deck.json`，按用户需求运行 `build_deck.py`（PPTX）和/或 `build_web_report.py`（单文件离线交互 HTML，含网页滚动/PPT 翻页双模式与离线 3D 体块漫游）并执行 `validate_web_report.py` 校验，最后 `deliver` 交付 | — |

用户说“直接出，不用每步问我”时，可以跳过检查点连续执行，但第 2 步的“需确认”默认值和第 3 步的“不满足”条目仍要在最终回复里列出来。

## 全套交付（一句话跑完整条）

用户要的是「给一个项目，直接出能交甲方的成套东西」时（入口卡片「全套方案交付」），按下面的方式编排，不要只做单项：

1. **先查断点**，不要凭记忆判断哪些做完了：

   ```bash
   python <技能目录>/scripts/pipeline_status.py --dir .design-agent/report --plan <plan.json> --profile <project.json>
   ```

   输出里的 `nextStage` 就是起点；已完成的阶段不要重做。中途重启后同样先跑这一步。默认出工程量、不出报价；用户要报价时在命令里加 `--with-quote`。

2. **按 `nextStage` 顺序推进**，每个阶段的产物用固定文件名，检查脚本才认得出：

   | 阶段 | 产物 |
   |---|---|
   | 1 资料与档案 | `project.json`（`project_profile` 维护） |
   | 2 平面数据 | `plan.json` |
   | 3 规范初查 | `*codecheck*.json` + 同名 `.png` |
   | 4 工程量（报价可选） | `quantity.json`（要报价时另出 `quote*.xlsx`） |
   | 5 风格意向 | `moodboard.png` |
   | 6 效果图 | `renders/` 下的图片 |
   | 7 组装汇报 | `deck.json` + `.pptx` / `.html` |

   中间产物统一放在 `.design-agent/report/` 下。需要报价时，用相同的单价表和参数生成 `quote.json` 和 `quote.xlsx`，将 `deck.json` 的 `quantity_json` 指向该报价 JSON。多份报价内容不同时必须明确引用本次版本。工程量先保留两位小数，明细和各项费用分别四舍五入到分后再汇总。

3. **交付物按用户要求裁剪**：默认出平面/分析图、工程量、3–5 张效果图和 PPT（或单文件网页）；用户明确要报价时才加 `--with-quote` 并向用户要单价表。没有规范核对需求时用 `--skip 3` 跳过第 3 阶段。跳过的阶段要在最终回复里说明。

4. **检查点**：默认每阶段用 `ask_user` 确认；用户说「直接出」时连续执行，但第 2 阶段的默认值和第 3 阶段的不满足项必须写进最终回复。

5. **交付前自检**：`pipeline_status.py --require-all`（默认含工程量、不含报价；要报价时加 `--with-quote`，跳了规范再加 `--skip 3`）退出码为 0 才 `deliver`；把交付物清单、规范初查的边界一并告诉用户。第 2 阶段确认后必须调用 `project_profile(action="import_plan")` 写入平面验收记录；层高为默认值或与档案冲突未解决时先确认层高，否则算量/初查/汇报会标记待核并被阶段检查拦下。`deck.json` 必须写 `project_profile` 指向当前项目档案，引用的 `codecheck_json` / `quantity_json` / `plan_image` 必须是当前版本的产物。

## 组装 PPT：build_deck.py

```bash
python <技能目录>/scripts/build_deck.py --manifest .design-agent/report/deck.json
```

deck.json 里的路径可以写绝对路径，或相对 deck.json 所在目录；缺少的部分会自动跳过并在输出里提示：

```json
{
  "title": "××住宅室内设计方案",
  "subtitle": "方案汇报 · 第一版",
  "date": "2026-11-27",
  "project_profile": "<项目档案 project.json 的路径>",
  "plan_image": "<plan_codecheck.py 输出的 .png>",
  "codecheck_json": "<plan_codecheck.py 输出的 .json；几何 / 多层审查可用 plan_audit.py 的 *.audit.json，结构相同>",
  "quantity_json": "quote.json",
  "analysis": [
    { "title": "功能与动线", "bullets": ["要点一", "要点二"], "image": "<可选，分析图>" }
  ],
  "moodboard": "<情绪板图片>",
  "renders": [{ "path": "<效果图>", "caption": "客厅 · 现代极简" }],
  "next_steps": ["确认主材样板", "确认户门加宽方案"],
  "out": "方案汇报.pptx"
}
```

生成的页面依次是：封面（用第一张效果图）、项目概况、空间清单、平面布置、分析页、风格意向、效果图、规范初查、工程量与造价估算、下一步。

## 组装单文件离线交互汇报网页：build_web_report.py

先按 [汇报交付形式](templates/汇报交付形式.md) 判断这一轮出 PPT、网页还是两者都要。

当用户需要「发给甲方微信/浏览器双击即看」「网页式汇报」「PPT 式交互 HTML」「带 3D 体块漫游的离线汇报」时，复用同一份 `deck.json`（可选补 `"plan_json"` 或 `"building_json"` 与 `"mode": "scroll"|"slides"`）直接生成并校验：

```bash
python <技能目录>/scripts/build_web_report.py --manifest .design-agent/report/deck.json --out 方案汇报.html
python <技能目录>/scripts/validate_web_report.py --manifest .design-agent/report/deck.json --html 方案汇报.html
```

- 生成的是**单文件完全离线 HTML**（零 CDN、所有图片 base64 内联），右上角可随时切换「网页连续滚动」与「PPT 翻页」模式；给了 `plan_json` / `building_json` 时自动嵌入可拖拽旋转、楼层剖切的 3D 体块视口。
- **未通过 `validate_web_report.py`（退出码非 0）前不得 `deliver` 交付。**

## 项目自动交付中心：project_delivery.py

七阶段齐全后，用 `project_delivery.py`（或运行时工具 `project_delivery`）检查缺件、版本错配与过期旧成果，按约定自动命名归档并生成交付目录：

```bash
python <技能目录>/scripts/project_delivery.py --root <项目根目录> --with-quote --dry-run
python <技能目录>/scripts/project_delivery.py --root <项目根目录> --with-quote
```

- 缺件：复用 `pipeline_status.inspect` 的七阶段检查，列出未完成阶段与下一步。
- 错配：检查报价单/工程量 JSON/`deck.json` 引用是否仍绑定当前平面（或已校验的整楼 `building.json` 及其对应楼层平面）版本与层高；多层项目支持整楼与各楼层工程量/报价共存验收，任一楼层层高未确认（pending）或逐层层高/公式链不一致均会拦截；用旧版报价替换当前 `quote*.xlsx` 后会指出错配文件、原因和重建步骤（重新运行 `plan_quantity.py`、更新 `deck.json` 引用、重新生成汇报）。
- 过期：读取 `.design-agent/versions/*/manifest.json` 的 `stale` / `stale_details`，按仍未撤销的活动版本与成果内容哈希判断；仅改文件时间不会清除过期，已回滚版本不再阻断，其他未撤销版本的影响保留；应用与回滚写入失败会恢复业务文件与版本清单原状，回滚按字段归属撤销并保留变更后人工编辑（含人工修改的楼层标高与独立/错层来源），无人工编辑时恢复备份原始字节以保持原哈希，重算过期状态；成果需按当前活动平面重算并绑定其哈希后才不再过期。整楼未提供层高/立面依据时各层保持待确认，只可预览；相邻楼层（含地下室与首层交界）墙顶与楼面重叠/断开、人工来源洞口顶超出层高等标高/尺寸冲突会阻止自动建模正式交付，楼梯中间踏步缺失或异常同样不得交付，须先解决冲突。校准诊断按实时楼层标高显示连续性冲突，冲突解除后历史动态告警同步移除；默认层高提示仅在仍有待确认/默认来源楼层时显示，部分楼层待确认时提示具体层号而非全部楼层。
- 归档：全部通过后按 `<项目名>_<日期>_<版本>/` 归档，文件按 `<项目名>_<类别>_<序号>.<扩展名>` 命名，写出 `delivery-manifest.json`（schema `design-agent/delivery-manifest@1`）与 `交付目录.md`；默认归档根目录为工作区下的 `交付归档/`，可用 `--out-dir` / `--version` 指定。存在阻断项时不写归档目录。

## 注意

- 需要写海报、公众号、短视频口播等营销文案时，读 [营销文案](references/marketing-copy.md)。
- 汇报里的面积、层高、房间名、风格、主材一律取自 project.json 和 plan.json，不要在分析文字里另写数字。
- 规范初查是初查：汇报中引用时写明“依据 ×× 初查，正式结论以现行规范为准”。
- 报价用的是示例单价表时，汇报和回复里都要写明“示例单价，非市场价”。
- 需要高度定制化的精美 PPTX 版式时，可转用 `ppt-master` 技能深度设计；仅需对已有 `.pptx` 做轻量 XML 修补或校验时用 `pptx` 技能。
