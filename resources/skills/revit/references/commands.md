# Revit MCP 工具速查

坐标与长度一律用 **毫米 (mm)**。Revit 内部英尺由工具自动换算。破坏性操作先 `dryRun: true`。

完整参数以 MCP 工具 schema 为准。下面只列常用约定。

## 创建

### `create_level`

```json
{
  "data": [
    { "name": "Ground Floor", "elevation": 0, "createFloorPlan": true },
    { "name": "First Floor", "elevation": 3500, "createFloorPlan": true, "createCeilingPlan": true },
    { "name": "Roof", "elevation": 7000, "isBuildingStory": false }
  ]
}
```

### `create_grid`

```json
{
  "xCount": 5, "xSpacing": 6000, "xStartLabel": "A", "xNamingStyle": "alphabetic",
  "yCount": 4, "ySpacing": 5000, "yStartLabel": "1", "yNamingStyle": "numeric"
}
```

### `create_line_based_element`

墙、梁、管道等。`category` 用 Revit 内置类别名，如 `OST_Walls`。

```json
{
  "data": [{
    "category": "OST_Walls",
    "locationLine": { "p0": {"x": 0, "y": 0, "z": 0}, "p1": {"x": 10000, "y": 0, "z": 0} },
    "thickness": 200, "height": 3000, "baseLevel": 0, "baseOffset": 0
  }]
}
```

### `create_point_based_element`

门、窗、家具。`typeId` 来自 `get_available_family_types`。

```json
{
  "data": [{
    "name": "door", "typeId": 12345,
    "locationPoint": {"x": 5000, "y": 0, "z": 0},
    "width": 900, "height": 2100, "baseLevel": 0, "baseOffset": 0
  }]
}
```

### `create_floor`

```json
{
  "boundaryPoints": [
    {"x": 0, "y": 0}, {"x": 10000, "y": 0},
    {"x": 10000, "y": 8000}, {"x": 0, "y": 8000}
  ],
  "levelElevation": 0, "isStructural": true
}
```

### `create_room`

```json
{
  "data": [
    { "name": "Office", "number": "101", "location": {"x": 5000, "y": 5000, "z": 0} }
  ]
}
```

### `create_array`

```json
{ "elementIds": [12345], "arrayType": "linear", "count": 4, "spacingX": 3000, "spacingY": 0, "spacingZ": 0 }
```

### `create_filled_region`

```json
{
  "boundaryPoints": [
    {"x": 0, "y": 0}, {"x": 5000, "y": 0},
    {"x": 5000, "y": 3000}, {"x": 0, "y": 3000}
  ],
  "filledRegionTypeName": "Solid Black"
}
```

另有：`create_surface_based_element`、`create_structural_framing_system`。

## 修改

### `modify_element`

```json
{ "elementIds": [12345], "action": "move", "translation": {"x": 5000, "y": 0, "z": 0} }
{ "elementIds": [12345], "action": "rotate", "rotationCenter": {"x": 0, "y": 0, "z": 0}, "rotationAngle": 45 }
{ "elementIds": [12345], "action": "mirror", "mirrorPlaneOrigin": {"x": 0, "y": 0, "z": 0}, "mirrorPlaneNormal": {"x": 1, "y": 0, "z": 0} }
{ "elementIds": [12345], "action": "copy", "copyOffset": {"x": 10000, "y": 0, "z": 0} }
```

### `delete_element`

```json
{ "elementIds": [12345, 67890] }
```

另有：`copy_elements`、`operate_element`、`change_element_type`、`match_element_properties`、`batch_rename`、`renumber_elements`。

## 查询

- `ai_element_filter`：按类别、类型、可见性、空间过滤
- `get_selected_elements` / `get_current_view_elements` / `get_current_view_info`
- `get_available_family_types`：按类别列类型
- `get_element_parameters`
- `get_schedule_data`：`{ "action": "list" }` 或 `{ "action": "read", "scheduleId": 12345 }`
- `export_room_data`、`get_material_quantities`、`analyze_model_statistics`
- `get_materials` / `get_material_properties`

## 材料

```json
{ "name": "Concrete C30", "colorR": 180, "colorG": 180, "colorB": 180, "transparency": 0, "materialClass": "Concrete" }
```

另有：`set_material_appearance`、`set_material_assets`。

## 视图与图纸

- `create_view`：FloorPlan / CeilingPlan / Section / Elevation / 3D
- `create_sheet` / `place_viewport`
- `create_view_filter` / `color_elements` / `create_view_template` / `apply_view_template`
- `set_view_crop` / `navigate_view` / `duplicate_view` / `override_graphics`

```json
{ "viewType": "FloorPlan", "name": "Ground Floor", "levelElevation": 0, "scale": 100 }
{ "action": "activate", "viewName": "Level 1" }
{ "action": "zoom_to_elements", "elementIds": [123, 456] }
```

视觉验收不要走 `batch_export`（只有 PDF/DWG/IFC）。最终交付必须按角色导出六类：着色轴测、着色透视、着色立面、平面/立面/剖面工程图。对每个将导出的视图先 `navigate_view` 对准主体；着色图在导出前把该视图 `DisplayStyle` 设为 `ShadingWithEdges`（`create_view` 的 3D 只建轴测且默认隐藏线，透视要另用 `View3D.CreatePerspective`）。工程图保持 Hidden Line。不要按 `ViewType` 随便抽样。再用 `send_code_to_revit` 的 `ImageExportOptions` 导出 PNG，最后用宿主 `ViewImages` 看图。`ViewImages` 成功不等于通过。详见 [visual-acceptance.md](visual-acceptance.md)。

## 参数与项目

- `set_element_parameters` / `get_shared_parameters` / `add_shared_parameter`
- `get_project_info` / `get_phases` / `set_element_phase`
- `get_worksets` / `create_workset` / `rename_workset` / `delete_workset` / `set_active_workset` / `set_element_workset`
- `get_compound_structure` / `set_compound_structure`
- `manage_links` / `load_family` / `create_revision`

## 注释与明细表

- `create_text_note` / `create_dimensions`
- `create_schedule` / `export_schedule` / `modify_schedule` / `delete_schedule`
- `tag_all_rooms` / `tag_all_walls`

## 审计与清理

- `get_warnings` / `check_model_health` / `check_family_health`
- `purge_unused`（先 dryRun）
- `clash_detection` / `cad_link_cleanup`
- `find_undimensioned_elements` / `find_untagged_elements`
- `lines_per_view_count` / `list_family_sizes` / `wipe_empty_tags`

## 脚本兜底

`send_code_to_revit` 仅在没有专用工具时使用。优先走上表结构化工具。

**常规例外**：视觉验收截图。本技能没有 `capture_viewport`，必须用 `send_code_to_revit`（`transactionMode: "none"`）调用 `document.ExportImage`，再把绝对路径交给 `ViewImages`。模板见 [visual-acceptance.md](visual-acceptance.md)。

## 故障

- 连接失败：确认对应年份独立包已安装、Revit 已打开文档，且 Add-Ins 里 “Revit MCP Switch” 已开启。
- Duplicated AddInId：删除 `%APPDATA%\Autodesk\Revit\Addins\<year>\revit-mcp.addin`，只保留 `mcp-servers-for-revit.addin`。重新跑该年份安装脚本也会清掉旧清单。
- 端口：插件在 27183-27192 中取空闲端口，写入 `revit_mcp_plugin\mcp-port.txt`。
- 完成判定：工具返回 `success` / `true`、构件数量对、警告为 0、PNG 文件存在、`ViewImages` 加载成功，都不能当作验收通过。必须看过着色轴测 + 着色透视 + 着色立面 + 平面/立面/剖面工程图，写出与画面一致的【实际所见】，且【视觉结论】为通过。不能用轴测代替透视，不能用剖面代替立面。
