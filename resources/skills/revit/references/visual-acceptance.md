# Revit 视觉验收

本参考用于建模、布局、标高轴网、门窗楼板、房间、视图和图纸任务的阶段验收与最终交付。

## 核心原则

用户最终看到的是模型和画面，不是构件列表或工具返回。墙、板、门窗都存在，但位置、大小、比例、标高或宿主关系不对，任务仍然失败。

图像验收是完成闸门，地位高于数量、警告和保存。视觉验收必须形成闭环：**按角色导出视图 PNG -> `ViewImages` 真正看图 -> 按图写出所见 -> 修正 -> 按相同角色重新导出再看 -> 写出【视觉结论】**。

判定顺序：**先看图，再查数。** 图不对就本批未过，不得 `todos_complete` 视觉相关项，也不得回复完成。图对了再用查询工具确认数量、标高和参数。查询结果用来解释“为什么看起来不对”，不能单独作为完成证据。

`ViewImages` 返回成功只表示图片进入了模型上下文，不表示模型正确。

## 本技能没有视口截图工具

3ds Max 有 `capture_viewport` / `capture_multi_view`。Revit MCP **没有**对应工具。

| 不要用 | 原因 |
|---|---|
| `batch_export` | schema 只有 PDF / DWG / IFC，不能出图 |
| 查询工具返回 `success` | 只说明命令没崩 |
| 磁盘上出现 PNG 但未 `ViewImages` | 路径不等于看过 |
| Python / OpenCV 读像素 | 本产品看图走宿主 `ViewImages` |
| 按 `ViewType` 随便 `Take(N)` | 会漏透视、把空剖面当立面、把轴测当透视 |

正确路径：

1. 缺视图时补齐。`create_view` 的 `viewType: "3D"` **只建轴测**（`View3D.CreateIsometric`）。透视三维必须用 `send_code_to_revit` 调 `View3D.CreatePerspective`。立面用 `create_view` 的 `Elevation`，剖面用 `Section`，平面用 `FloorPlan`。
2. 对**每一个**将导出的视图分别 `navigate_view` 的 `activate` + `zoom_to_fit` 或 `zoom_to_elements`，让主体充满画面。只对准三维、平面或立面留白，属于截图失败。
3. 用 `send_code_to_revit` 按**角色**调用 `document.ExportImage`，不要按类型随机抽样。`transactionMode` 必须是 `"none"`，着色事务写在代码内部。`ExportImage` 按视图自己的 `DisplayStyle` 出图，**不会**跟着用户当前屏幕上的着色视口走。
4. 把返回的**绝对路径**一次交给 `ViewImages`。

包装器只注入 `System`、`System.Linq`、`Autodesk.Revit.DB`、`Autodesk.Revit.UI`、`System.Collections.Generic`。需要路径操作时写完整名 `System.IO.Path`、`System.IO.Directory`、`System.IO.File`。入口只有 `document` 和 `parameters`，没有 `UIDocument`；用 `ExportRange.SetOfViews` 按视图 Id 导出，不要依赖当前活动视图。

着色图（轴测 / 透视 / 立面）必须是 `ShadingWithEdges`：墙、板、屋顶应有填充和材料色，不能整张只剩轮廓线。工程图（平面 / 立面 / 剖面）保持 Hidden Line 线稿。着色 PNG 仍是白底线框时，视为截图失败，先设 `DisplayStyle` 再重导。

不要把用户当前屏幕上的着色视口和命名三维视图当成同一张图。`create_view` 建出的 `{3D}` / `VS_*轴测` 默认 Hidden Line；用户在界面里点过“着色”只改活动视口，导出仍按被导出视图自己的样式。

## 必须查看的图片

阶段验收（主体墙板刚建完、门窗刚插完）至少包含着色轴测 + 作业平面；层高或立面开口有变时再加一张立面或剖面。

**最终交付必须六类齐全，缺一类即未看过，不得声称完成：**

| 角色 | 视图条件 | 显示样式 | 用来判断 |
|---|---|---|---|
| 着色轴测 | `View3D` 且 `!IsPerspective` | `ShadingWithEdges` | 整体体量、墙板厚度、穿插 |
| 着色透视 | `View3D` 且 `IsPerspective` | `ShadingWithEdges` | 前后层次、入口尺度、空间进深 |
| 着色立面 | `ViewType.Elevation`，主体落在画面内 | `ShadingWithEdges` | 外立面分划、洞口、材料体块 |
| 平面工程图 | 作业标高 `FloorPlan`；多层每层一张 | Hidden Line | 轴网、墙交圈、门窗落墙、房间 |
| 立面工程图 | `ViewType.Elevation` 线稿 | Hidden Line | 层高、窗台、门高、竖向对齐 |
| 剖面工程图 | `ViewType.Section`，切过主体 | Hidden Line | 墙板交接、楼板落墙、层高 |

硬性禁代：

- 不能用轴测代替透视。`create_view` 的 3D 永远是轴测。
- 不能用剖面代替立面。空剖面、几乎看不见墙的剖切框，不算立面，也不算合格剖面。
- 不能用着色图代替工程图，也不能用线框三维代替着色图。
- 不能把同一张轴测复制两份冒充“轴测 + 透视”。

将上述图片的绝对路径一次传给 `ViewImages`。需要和参考图比较时，把参考图也放在同一次调用中。分多次调用 `ViewImages` 可能使先前图片离开上下文，不适合横向比较。

### 导出模板

把输出目录放进 `parameters[0]`。方法必须 `return` 绝对路径列表或缺失角色说明。`transactionMode` 用 `"none"`，着色事务和补透视写在代码内部。

按角色选视图，不要 `GroupBy(ViewType).Take(2)`。缺透视就现场 `CreatePerspective`；缺立面 / 平面 / 剖面时返回缺失名单，先 `create_view` 补齐再导。

```csharp
var outDir = Convert.ToString(parameters[0]);
System.IO.Directory.CreateDirectory(outDir);
var stamp = DateTime.Now.ToString("HHmmss");

var views = new FilteredElementCollector(document)
    .OfClass(typeof(View)).Cast<View>()
    .Where(v => !v.IsTemplate && v.CanBePrinted)
    .ToList();

View3D iso = views.OfType<View3D>().FirstOrDefault(v => !v.IsPerspective);
View3D persp = views.OfType<View3D>().FirstOrDefault(v => v.IsPerspective);
View elev = views.FirstOrDefault(v => v.ViewType == ViewType.Elevation);
View plan = views.FirstOrDefault(v => v.ViewType == ViewType.FloorPlan);
View section = views.FirstOrDefault(v => v.ViewType == ViewType.Section);

var missing = new List<string>();
if (iso == null) missing.Add("着色轴测(View3D isometric)");
if (elev == null) missing.Add("立面(ViewType.Elevation)");
if (plan == null) missing.Add("平面(FloorPlan)");
if (section == null) missing.Add("剖面(Section)");
if (missing.Count > 0)
    return "MISSING_VIEWS: " + string.Join("; ", missing);

if (persp == null)
{
    var vft = new FilteredElementCollector(document)
        .OfClass(typeof(ViewFamilyType)).Cast<ViewFamilyType>()
        .First(t => t.ViewFamily == ViewFamily.ThreeDimensional);
    using (var t = new Transaction(document, "Create perspective for capture"))
    {
        t.Start();
        persp = View3D.CreatePerspective(document, vft.Id);
        persp.Name = "VS_Acceptance_Perspective";
        var bbox = new FilteredElementCollector(document)
            .WhereElementIsNotElementType()
            .Where(e => e.get_BoundingBox(null) != null)
            .Select(e => e.get_BoundingBox(null))
            .Aggregate((a, b) =>
            {
                a.Min = new XYZ(Math.Min(a.Min.X, b.Min.X), Math.Min(a.Min.Y, b.Min.Y), Math.Min(a.Min.Z, b.Min.Z));
                a.Max = new XYZ(Math.Max(a.Max.X, b.Max.X), Math.Max(a.Max.Y, b.Max.Y), Math.Max(a.Max.Z, b.Max.Z));
                return a;
            });
        var c = (bbox.Min + bbox.Max) * 0.5;
        var diag = bbox.Min.DistanceTo(bbox.Max);
        var eye = c + new XYZ(diag * 0.7, -diag * 0.9, diag * 0.45);
        var forward = (c - eye).Normalize();
        persp.SetOrientation(new ViewOrientation3D(eye, XYZ.BasisZ, forward));
        t.Commit();
    }
}

using (var t = new Transaction(document, "Set display styles for capture"))
{
    t.Start();
    iso.DisplayStyle = DisplayStyle.ShadingWithEdges;
    persp.DisplayStyle = DisplayStyle.ShadingWithEdges;
    elev.DisplayStyle = DisplayStyle.ShadingWithEdges;
    plan.DisplayStyle = DisplayStyle.HiddenLine;
    section.DisplayStyle = DisplayStyle.HiddenLine;
    t.Commit();
}

var jobs = new[]
{
    new { Role = "iso", View = (View)iso },
    new { Role = "persp", View = (View)persp },
    new { Role = "elev_shaded", View = elev }
};

var paths = new List<string>();
foreach (var job in jobs)
{
    var prefix = System.IO.Path.Combine(outDir, stamp + "_" + job.Role + "_");
    var opt = new ImageExportOptions();
    opt.ZoomType = ZoomFitType.FitToPage;
    opt.PixelSize = 1600;
    opt.ImageResolution = ImageResolution.DPI_150;
    opt.FitDirection = FitDirectionType.Horizontal;
    opt.ExportRange = ExportRange.SetOfViews;
    opt.FilePath = prefix;
    opt.HLRandWFViewsFileType = ImageFileType.PNG;
    opt.ShadowViewsFileType = ImageFileType.PNG;
    opt.SetViewsAndSheets(new List<ElementId> { job.View.Id });
    document.ExportImage(opt);
    paths.AddRange(System.IO.Directory.GetFiles(outDir, stamp + "_" + job.Role + "_*.png"));
}

using (var t = new Transaction(document, "Set elevation HiddenLine for drawing"))
{
    t.Start();
    elev.DisplayStyle = DisplayStyle.HiddenLine;
    t.Commit();
}

var drawingJobs = new[]
{
    new { Role = "plan", View = plan },
    new { Role = "elev_dwg", View = elev },
    new { Role = "section", View = section }
};
foreach (var job in drawingJobs)
{
    var prefix = System.IO.Path.Combine(outDir, stamp + "_" + job.Role + "_");
    var opt = new ImageExportOptions();
    opt.ZoomType = ZoomFitType.FitToPage;
    opt.PixelSize = 1600;
    opt.ImageResolution = ImageResolution.DPI_150;
    opt.FitDirection = FitDirectionType.Horizontal;
    opt.ExportRange = ExportRange.SetOfViews;
    opt.FilePath = prefix;
    opt.HLRandWFViewsFileType = ImageFileType.PNG;
    opt.ShadowViewsFileType = ImageFileType.PNG;
    opt.SetViewsAndSheets(new List<ElementId> { job.View.Id });
    document.ExportImage(opt);
    paths.AddRange(System.IO.Directory.GetFiles(outDir, stamp + "_" + job.Role + "_*.png"));
}
return paths;
```

Revit 会在 `FilePath` 后追加视图名，返回值必须以磁盘上真实存在的 `.png` 为准。导出目录用当前任务工作区的绝对路径，不要写到 Revit 安装目录或随意桌面位置。

图片全黑、空白、只有轴网没有主体、主体太小、主体被挤在画面一侧、主体被裁切、视图裁剪框把作业范围切掉，**着色图仍是隐藏线/线框**，或**剖面几乎看不见墙体**时，属于截图失败，不得作为验收证据。先对该视图 `activate` + `zoom_to_fit` / `zoom_to_elements`，着色角色先把 `DisplayStyle` 设为 `ShadingWithEdges` 再导出。`ViewImages` 加载成功不能把失败截图洗成有效证据。

多层任务：平面工程图按作业标高各导一张，其余五类仍各至少一张。立面优先选能看见主立面开口的方向，不要拿背面空墙充数。

## 视觉检查清单

### 着色轴测

- 必须是着色带边线，不是隐藏线。墙、板、屋顶应有体积感和材料色；线框三维先重导，再谈对错。
- 整体轮廓和体量是否符合任务描述或参考图。
- 主体、次要构件和细节的相对大小是否自然（墙厚、层高、门窗与房间比例）。
- 墙、板、梁、柱是否悬浮、穿过其他物体、陷入地面或脱离宿主。

### 着色透视

- 必须是透视三维，不能是轴测换个名字。近大远小应成立。
- 前后层次、入口、高低关系和朝向是否正确。
- 相机是否完整包含主体，是否因透视掩盖明显问题。
- 尺度是否可信：门看起来像门、层高看起来像层高，而不是被拉扁或拉高。

### 着色立面

- 必须是 `ViewType.Elevation`，不能用剖面或三维侧视顶替。
- 外墙分划、洞口形状、材料体块应看得见，不是一张空框。
- 上下层窗、女儿墙、屋面轮廓是否对位。

### 平面工程图

- 轴网、外墙边界、房间划分是否与任务或参考图一致。
- 墙是否交圈，转角是否缺失或重叠；孤立墙段、悬浮短墙视为未过。
- 门窗是否落在墙上，是否错位到墙外、墙中或房间中央。
- 开口形态是否符合任务：要求连续水平长窗时，图上必须是带形窗而不是一排独立方窗。
- 楼板边界是否落到墙线，是否伸出或留缝。
- 楼梯、电梯、柱网是否对位；重复开间是否均匀。
- 房间是否封闭；未封闭却声称已建房间，视为未过。
- 主体是否充满画面。大片空白、图形挤在一侧，先重新对准再验收。

### 立面工程图

- 层高、窗台、门高、女儿墙、屋面是否与标高一致。
- 上下层墙、窗、柱是否对位，有无错层。
- 洞口、分缝、收边在近景里是否消失或错位。

### 剖面工程图

- 剖切必须穿过主体，不能是几乎空白的切面。
- 楼板是否落到墙厚内，梁是否落到墙上。
- 层高、墙板交接、悬空楼板、错层一眼能看出来。

### BIM 可见缺陷（有一条即未过）

- 门、窗、幕墙不在宿主墙上，或明显错层。
- 开口形态与任务不符（例如要带形长窗，图上是点窗）。
- 墙不到板、板不到墙、梁不落墙、柱不落板；墙不交圈或出现孤立墙段。
- 标高用错：构件画在 0 标高，实际应对某层。
- 轴网与墙皮不对齐，开间进深与任务明显不符。
- 房间未封闭、面积为零、名字在错误位置。
- 链接模型错位、裁剪后主体不完整。
- 文字描述与画面不一致（把方窗写成连续长窗、把核心筒写成整层围合）。
- 最终报告里六类角色有缺、有替、或把失败截图当证据。

### 有参考图的任务

- 对照整体轮廓、主体占比、开间进深、构件数量和相互位置。
- 对照开口、柱网、楼板、屋顶、家具或设备等关键锚点。
- 参考图看不出的高度、厚度可以做合理假设，但必须在最终报告说明；不能把推测描述成精确复刻。
- 材料颜色、线宽、图纸整洁不能抵消位置或比例错误。

## 阶段验收

复杂任务不要等全部完成后才看一次图。以下阶段完成后分别执行视觉闭环：

- 标高、轴网与总体外轮廓；
- 主体墙体与楼板；
- 门窗、洞口、楼梯、栏杆等附属构件；
- 房间、标签、尺寸与图纸；
- 最终交付状态（此时必须六类齐全）。

某阶段视觉未通过时应就地修复，不继续堆叠细节，也不要把该阶段 todo 标成完成。修正后必须使用同类视图重新导出并再次 `ViewImages`，确保缺陷确实消失。

## 数据层怎么用

视觉通过之后，才用查询工具做补充核对：

- `ai_element_filter` / `get_current_view_elements`：数量、类别、所在视图。
- `get_element_parameters`：标高、底部偏移、高度、厚度。
- `get_warnings` / `check_model_health`：未连接墙、房间未封闭、重叠。

数量对但图上看不见对应构件，或图上看着对但警告显示房间未封闭，都要回到图上再查，不能只报一边。包围盒、Id 列表、参数字典都不能证明形态正确。

## 完成判定

以下条件全部满足才能声称完成，才能把视觉相关 todo 标为完成：

- 已实际查看着色轴测、着色透视、着色立面、平面工程图、立面工程图、剖面工程图，而非只有图片路径。纯平面布置且用户明确只要平面时，可减免着色立面 / 立面工程图 / 剖面，但必须在报告里写明理由，且轴测、透视、平面仍不可少。
- 每张用作证据的图主体充满画面，不是空白、裁切或挤在一侧。
- 已用文字按图描述【实际所见】，描述与画面一致，没有抄构件清单冒充所见。
- 位置、相对大小、比例、开口形态、对齐、间距、宿主关系、标高和穿插均无明显问题。
- 有参考图时已同屏对照，并说明无法从参考中确定的假设。
- 发现的缺陷已经修复并重新看图确认，或明确列为未解决问题且【视觉结论】写未通过。
- 查询工具的数量 / 参数 / 警告只作为辅助，未单独当作通过依据。
- 完成报告含【视觉结论】。结论不是“通过”时，不得输出完成状态。

推荐完成报告格式：

```text
【视觉证据】着色轴测=<路径>；着色透视=<路径>；着色立面=<路径>；平面工程图=<路径>；立面工程图=<路径>；剖面工程图=<路径>；参考图=<路径或无>
【实际所见】<只写图上看到的轮廓、开口形态、墙板关系，禁止抄构件清单>
【修正记录】<看图后改了什么并复检，或“无”>
【视觉结论】通过 / 未通过
【已知问题】<逐条列出，或“无”>
```

只回复“构件已创建”“工具返回成功”“截图成功”“已查看三维和平立面”或“模型正确”，但没有按图写出所见和【视觉结论】，视为未完成。
