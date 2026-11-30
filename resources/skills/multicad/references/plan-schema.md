# 落图计划格式（drafting plan.json）

`multicad` 落图用的 `plan.json` 是**二维图元计划**，与 `cad` 技能从施工图提取的 `plan.json`（墙/房间/门窗语义）不是同一份文件。前者是"要画什么"，后者是"图上有什么"；需要时从提取结果生成落图计划，不要混用。

## 顶层结构

```json
{
  "schema": "design-agent/drafting-plan@1",
  "meta": {
    "drawing_type": "interior_plan | floor_plan | elevation | section | detail | general",
    "unit": "mm",
    "assumptions": ["比例基准、默认墙厚等推断"]
  },
  "layers": [{ "name": "A-WALL", "color": "7" }],
  "entities": []
}
```

- 坐标单位毫米，笛卡尔坐标，正 Y 向上；原点由绘图者自定，整张图保持一致。
- `layers` 先声明再使用；颜色用 ACI 号（`"1"`–`"9"`）或 `red` / `yellow` / `cyan` 等名称。
- 每个图元必须有稳定唯一 `id` 和 `layer`；建议同时给 `source`：`explicit` 资料直给、`inferred` 推导、`unresolved` 只留中性线。

## 图元

| kind | 必填字段 | 说明 |
|---|---|---|
| `line` | `points: [[x,y],[x,y]]` | 两点直线 |
| `polyline` | `points: [[x,y], ...]`、可选 `closed` | 闭合轮廓用 `closed: true`，不要用首尾重合的 line 冒充 |
| `rect` | `corner: [x,y]`、`width`、`height` | 轴对齐矩形 |
| `circle` | `center: [x,y]`、`radius` | 圆 |
| `arc` | `center`、`radius`、`start_angle`、`end_angle` | 角度逆时针为正，单位度；门弧用铰链点为圆心 |
| `text` | `position: [x,y]`、`height`、`text` | `height` 为字高（mm） |
| `dimension` | `from: [x,y]`、`to: [x,y]`、可选 `text` | 尺寸线；`text` 为显示值 |

示例（一间带门、窗、房间名和总尺寸的平面）：

```json
{
  "schema": "design-agent/drafting-plan@1",
  "meta": { "drawing_type": "interior_plan", "unit": "mm", "assumptions": [] },
  "layers": [
    { "name": "A-WALL", "color": "7" },
    { "name": "A-DOOR", "color": "2" },
    { "name": "A-WINDOW", "color": "4" },
    { "name": "A-TEXT", "color": "7" },
    { "name": "A-DIMS", "color": "3" }
  ],
  "entities": [
    { "id": "wall", "kind": "polyline", "layer": "A-WALL", "closed": true, "points": [[0,0],[4000,0],[4000,4000],[0,4000]] },
    { "id": "door", "kind": "arc", "layer": "A-DOOR", "center": [2400,2400], "radius": 900, "start_angle": 90, "end_angle": 180 },
    { "id": "win", "kind": "line", "layer": "A-WINDOW", "points": [[1000,0],[2000,0]] },
    { "id": "room", "kind": "text", "layer": "A-TEXT", "position": [1200,3000], "height": 250, "text": "客厅" },
    { "id": "dim", "kind": "dimension", "layer": "A-DIMS", "from": [0,4000], "to": [4000,4000], "text": "4000" }
  ]
}
```

## 落图前校验与预览

```bash
python <技能目录>/scripts/validate_plan.py plan.json --output plan_validation.json
python <技能目录>/scripts/render_plan_preview.py plan.json --output plan_preview.png
```

- `validate_plan.py` 检查 schema、id 唯一、图层声明、坐标有限、各图元必填字段、尺寸端点；输出 `status`、`errors`、`warnings`、按类型/图层的计数和包围盒。**`status` 不是 `ok` 不得落图。**
- `render_plan_preview.py` 输出二维正投影 PNG，按图层颜色绘制，供 `read_file` 实际查看。预览通过不代表设计正确，仍需按制图规范和用户原图核对。
- 有原图时，把预览与原图并排看：轮廓、比例、门窗位置、文字与标注是否一致。
