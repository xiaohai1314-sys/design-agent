# SketchUp 实测清单

目的：验证 plan.json → SketchUp 建模 → 读回核对这条链在真机上能跑通。
测试图：五层教学楼（天正 T3 导出），先单层、再多层。每一步的结果（命令输出、截图、生成的 JSON）都留着，发给 Quick 分析。

以下命令在仓库根目录 `F:\design-agengt` 的 PowerShell 里执行。

```powershell
$py  = "resources\runtime\python\python.exe"
$cad = "resources\skills\cad\scripts"
$dwg = (Get-ChildItem -Recurse "测试图纸" -Filter "五层教学楼建筑_t3.dwg").FullName
New-Item -ItemType Directory -Force .design-agent\plans, .design-agent\test | Out-Null
```

## 第 1 步：提取首层（frame-1）

```powershell
& $py "$cad\plan_extract.py" $dwg --frame frame-1 --building-type education --out .design-agent\plans\school-f1.plan.json
```

预期：墙 21、门 20、窗 22、柱 44、轴线 15、楼梯 2、房间 10，合计约 858.9㎡；警告 1 条（入口外台阶两侧没墙，不生成楼梯，正常）。

## 第 2 步：在 SketchUp 里建首层

新建一个空白模型（单位：毫米），打开「窗口 → Ruby 控制台」，逐行粘贴：

```ruby
load 'F:/design-agengt/resources/skills/sketchup/scripts/plan_builder.rb'
puts DesignAgentPlanBuilder.build('F:/design-agengt/.design-agent/plans/school-f1.plan.json', { replace_existing: true })
File.write('F:/design-agengt/.design-agent/test/school-f1.measure.json', DesignAgentPlanBuilder.measure)
```

记录：
- `build` 打印的 JSON：`status` 应为 `ok`；如果是 `partial_ok`，`warnings` 里会列出哪个构件失败。整段复制下来。
- Ruby 控制台有没有红色报错（有就整段复制）。
- 截一张俯视图、一张透视图。

## 第 3 步：核对首层

```powershell
& $py "$cad\plan_verify.py" --plan .design-agent\plans\school-f1.plan.json --model .design-agent\test\school-f1.measure.json
```

预期退出码 0，「全部一致」。有不一致时把输出整段留下。

## 第 4 步：目测检查（首层）

在 SketchUp 里逐项看，有问题就截图标出位置：

| # | 看什么 | 正常应该是 |
|---|---|---|
| 1 | 柱位 | 只有一根柱子实体，墙在柱边断开，没有墙穿过柱子（选中柱子周围看是否有两层面闪烁） |
| 2 | 柱子凸进房间处的地面 | 地面在柱位挖了缺口，没有地面伸进柱子里 |
| 3 | 门窗洞口 | 门洞到地、窗有窗台和过梁；双开门（M1821）是一整樘，不是两个单扇 |
| 4 | 窗高 | C1812 那扇明显比 C5209 等高 900 的窗高（1200） |
| 5 | 门厅 | 门厅地面连着走廊一整片（这是已知行为），其他房间各自独立 |
| 6 | 墙角 | L 形、T 形交接处没有缝，也没有重叠突出 |
| 7 | 标签 / 图层 | 有 DA_墙体、DA_门窗、DA_地面、DA_顶棚、DA_柱 几个标签，开关正常 |
| 8 | 单层不建楼梯、屋面 | 单张 plan.json 默认不建楼梯、楼板、屋面（没有上一层）；要看楼梯可在 build 参数里加 `stairs_on_top: true, include_roof: true` |

## 第 5 步：多层（含屋顶）

```powershell
& $py "$cad\plan_building.py" $dwg --auto --building-type education --out .design-agent\plans\school.building.json
```

预期：认出 6 层——首层～五层加屋顶平面图（第 6 层），标高 0 / 2800 / … / 14000；屋顶层按轴网对齐，平移约 (54000, 6300)。

SketchUp 里新建空白模型：

```ruby
load 'F:/design-agengt/resources/skills/sketchup/scripts/plan_builder.rb'
puts DesignAgentPlanBuilder.build('F:/design-agengt/.design-agent/plans/school.building.json', { replace_existing: true })
File.write('F:/design-agengt/.design-agent/test/school.measure.json', DesignAgentPlanBuilder.measure)
```

```powershell
& $py "$cad\plan_verify.py" --plan .design-agent\plans\school.building.json --model .design-agent\test\school.measure.json
```

目测：
- 六层上下对齐，没有某层整体错位；
- 楼梯：每层两部双跑梯（16 级 × 175、踏步宽 270），中间平台靠北端窗墙，梯井两侧有斜扶手；五层只有右侧那部通到屋顶楼梯间，左侧那部到五层为止；
- 楼板：二层起每层一块楼板，在楼梯洞口处开洞，从楼梯往上看能看到上层；
- 屋面：五层顶有屋面板和一圈女儿墙（高 1200），右侧楼梯处开洞；屋顶楼梯间自己也有屋面和女儿墙；
- 屋顶层的楼梯间落在 10–11 轴、B–D 轴之间，不在模型左下角；
- 楼梯间各层地面挖空（只有首层有地面）；
- 五层（屋顶层下面那层）有顶棚，其他层没有顶棚。

## 第 5.5 步：坡屋顶

测试数据在 `scripts\fixtures\roof\`（合成平面，不来自图纸；层高 3000、外墙 200，已入库，任何机器上都能跑）：

| 文件 | 屋顶 | 应读回（measure 的 `roofs[0]`，±2mm） |
|---|---|---|
| `L形四坡_挑檐600.plan.json` | L 形四坡 30°，挑檐 600 | 坡面 6、山墙 0、bottom 2655、top 4872 |
| `矩形双坡_挑檐500.plan.json` | 12×8m 双坡 30°，脊沿长向，挑檐 500 | 坡面 2、山墙 2、bottom 2712、top 5449 |
| `T形四坡_无挑檐.plan.json` | T 形四坡 35°，无挑檐 | 坡面 8、山墙 0、bottom 3001、top 4548 |

数值也在同目录 `expected.json`。每份各新建一个空白模型：

```ruby
load 'F:/design-agengt/resources/skills/sketchup/scripts/plan_builder.rb'
puts DesignAgentPlanBuilder.build('F:/design-agengt/scripts/fixtures/roof/L形四坡_挑檐600.plan.json', { replace_existing: true })
puts DesignAgentPlanBuilder.measure
```

单张 plan.json 里有 `roofs` 时默认就建屋顶，不用加 `include_roof`。

目测：
- `build` 返回 `status: ok`，`warnings` 里没有「坡屋面」字样（有就说明某块板建失败被回滚了，把那条贴给 Quick）；
- 屋面连续：L 形、T 形两翼交接处是一条斜向下的天沟，没有台阶、没有竖直的断崖；
- 板底压在外墙顶上：从侧面看，外墙顶和屋面板之间没有缝，墙也没有从屋面板里穿出来；
- 挑檐：外墙外伸出 600（双坡 500），檐口外沿比墙顶低一点；
- 双坡：两端山墙是 200 厚的三角形实体，外皮和下面外墙外皮齐平，顶尖顶到屋面板底，不悬在墙外；
- 坡面之间（斜脊、天沟）沿竖直面对齐，没有互相穿插或者漏缝；
- 所有构件在 `DA_屋面` 标签里。

## 第 6 步：容错（可选）

复制一份 `school-f1.plan.json`，把某一面墙的 `thickness` 改成 `0`，再 build 一次。预期：`status: partial_ok`，`warnings` 里点名那面墙，其他构件正常，模型里没有残留的半截墙。

## 发给 Quick 的东西

- 第 1、5 步命令输出
- 两次 `build` 打印的 JSON
- `.design-agent\test\` 下的两个 measure.json
- 两次 `plan_verify` 的输出
- 第 5.5 步三次 `build` 和 `measure` 的输出
- 截图（俯视、透视、有问题的局部）
