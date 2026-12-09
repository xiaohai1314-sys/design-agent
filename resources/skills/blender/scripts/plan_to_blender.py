#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""在运行中的 Blender 里按 plan.json / building.json 建白模。

由智能体通过 blender__execute_blender_code 执行：

    import runpy
    runpy.run_path(
        r"<技能目录>/scripts/plan_to_blender.py",
        init_globals={"PLAN_JSON": r"<工作区>/xxx.plan.json",
                      "OUT_DIR": r"<工作区>/renders"}
    )

建出：每层一个集合，墙（含门窗洞口布尔切割）、楼板、柱、房间空物体。
只建白模和纯色材质，不负责真实材质、灯光与渲染。
"""
from __future__ import annotations

import json
import math
import os
import sys
from pathlib import Path

_CAD_SCRIPTS = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'cad', 'scripts'))
if _CAD_SCRIPTS not in sys.path:
    sys.path.insert(0, _CAD_SCRIPTS)
from plan_normalize_for_host import normalize_plan, floor_holes  # noqa: E402

PLAN_JSON = globals().get('PLAN_JSON') or os.environ.get('PLAN_JSON', '')
OUT_DIR = globals().get('OUT_DIR') or os.environ.get('OUT_DIR', '')
WALL_COLOR = (0.85, 0.85, 0.85, 1.0)
FLOOR_COLOR = (0.55, 0.55, 0.55, 1.0)
COLUMN_COLOR = (0.7, 0.7, 0.7, 1.0)


# Blender 场景 1 单位 = 1 米，与 parametric_components.py / dimension_assert.py 同口径。
# 输入 plan.json 的坐标与尺寸是毫米（或 units 声明的其它单位），进场景前统一换算。
MM_TO_M = 0.001


def _mm(value, units: str) -> float:
    """把输入值换算成 Blender 场景单位（米）。"""
    v = float(value or 0)
    u = (units or 'mm').lower()
    if u in ('m', 'meter', 'metre'):
        return v
    if u in ('cm',):
        return v * 0.01
    return v * MM_TO_M


def _member_height(mm_value, inherited_meters: float, units: str) -> float:
    """墙/柱高度：显式指定时换算一次，否则继承已换算为米的层高（不二次换算）。"""
    return _mm(mm_value, units) if mm_value else inherited_meters


def _floor_center(min_value, size_meters: float, units: str) -> float:
    """楼板中心：min=0 是合法原点，不能用 or 当作缺失。"""
    if min_value is None:
        return size_meters / 2.0
    return _mm(min_value, units) + size_meters / 2.0


def _storey_height(plan: dict, default_units: str = 'mm') -> float:
    units = (plan.get('units') or default_units)
    height = (plan.get('storey') or {}).get('height')
    if height:
        return _mm(height, units)
    walls = [_mm(w.get('height') or 0, units) for w in plan.get('walls') or []]
    walls = [h for h in walls if h > 0]
    return max(walls) if walls else 3000.0 * MM_TO_M


def _iter_levels(data: dict):
    """(name, elevation_m, plan, level) —— level 保留 building.json 原始层号供 plan_verify 配对。"""
    if isinstance(data.get('floors'), list):
        for index, floor in enumerate(data['floors']):
            plan = floor.get('plan')
            if isinstance(plan, dict):
                level = floor.get('level', index + 1)
                yield (
                    floor.get('name') or f"Level {level}",
                    _mm(floor.get('elevation') or 0, plan.get('units') or data.get('units') or 'mm'),
                    plan,
                    level
                )
        return
    yield 'Level 1', 0.0, data, data.get('level', 1)


def _material(name: str, color):
    import bpy

    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get('Principled BSDF')
        if bsdf:
            bsdf.inputs['Base Color'].default_value = color
            bsdf.inputs['Roughness'].default_value = 0.8
    return mat


def _collection(name: str):
    import bpy

    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    return col


def _add_box(collection, name: str, cx: float, cy: float, cz: float, sx: float, sy: float, sz: float,
             rot_z: float, mat) -> object:
    import bpy

    # 直接按目标尺寸建网格：不留下非均匀 scale，布尔前无需 transform_apply，
    # 也避免 obj.dimensions 在世界轴下退化成 AABB 造成 dimension_assert 误判。
    import bmesh

    sx, sy, sz = max(sx, 0.001), max(sy, 0.001), max(sz, 0.001)
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x *= sx
        v.co.y *= sy
        v.co.z *= sz
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = (cx, cy, cz)
    obj.rotation_euler[2] = rot_z
    if mat:
        obj.data.materials.append(mat)
    collection.objects.link(obj)
    return obj


def _apply_boolean(target, cutter) -> bool:
    import bpy

    try:
        mod = target.modifiers.new(name='cut', type='BOOLEAN')
        mod.operation = 'DIFFERENCE'
        mod.object = cutter
        mod.solver = 'EXACT'
        bpy.ops.object.select_all(action='DESELECT')
        target.select_set(True)
        bpy.context.view_layer.objects.active = target
        bpy.ops.object.modifier_apply(modifier=mod.name)
        return True
    except Exception:
        return False
    finally:
        bpy.data.objects.remove(cutter, do_unlink=True)


def _add_floor(col, level_index: int, floor_plan: dict, elevation: float, units: str, mat,
               holes: list | None = None, level=None, failures: list | None = None) -> bool:
    """按真实外轮廓建楼板：矩形直接建盒，L/U 形按轮廓拆成若干个轴对齐矩形条带挖洞。"""
    outlines = [p for p in (floor_plan.get('floor_polygons') or []) if len(p) >= 3]
    if not outlines:
        return False
    holes = holes or []
    x0 = min(p[0] for poly in outlines for p in poly)
    y0 = min(p[1] for poly in outlines for p in poly)
    x1 = max(p[0] for poly in outlines for p in poly)
    y1 = max(p[1] for poly in outlines for p in poly)
    # 真实外轮廓按正交环拆成轴对齐条带：每条水平扫描线的轮廓内区间建一块盒，
    # 凹角不会被实心包络填平；洞口再做布尔差集。
    ys = sorted({round(float(p[1]), 4) for poly in outlines for p in poly})
    strips = []
    built = 0  # 条带序号要在所有扫描行之间递增，否则 L 形多行重名 FLOOR_1_1
    for y_top, y_bot in zip(ys, ys[1:]):
        mid_y = (y_top + y_bot) / 2.0
        spans = []
        for poly in outlines:
            xs = []
            for i in range(len(poly)):
                a, b = poly[i], poly[(i + 1) % len(poly)]
                ya, yb = float(a[1]), float(b[1])
                if min(ya, yb) < mid_y < max(ya, yb):
                    xs.append(float(a[0]) + (float(b[0]) - float(a[0])) * (mid_y - ya) / (yb - ya))
            xs.sort()
            for i in range(0, len(xs) - 1, 2):
                spans.append((xs[i], xs[i + 1]))
        for xa, xb in spans:
            if xb - xa <= 1e-6:
                continue
            built += 1
            obj = _add_box(col, f'FLOOR_{level_index + 1}_{built}',
                           (_mm(xa, units) + _mm(xb, units)) / 2.0,
                           (_mm(y_top, units) + _mm(y_bot, units)) / 2.0,
                           elevation - 50.0 * MM_TO_M,
                           _mm(xb - xa, units), _mm(y_bot - y_top, units), 100.0 * MM_TO_M, 0.0, mat)
            obj['da_level'] = level
            obj['da_kind'] = 'floor'
            strips.append(obj)
    if not strips:
        return False
    for strip in strips:
        for hi, hole in enumerate(holes):
            if len(hole) < 3:
                continue
            hx0, hy0, hx1, hy1 = (min(p[0] for p in hole), min(p[1] for p in hole),
                                  max(p[0] for p in hole), max(p[1] for p in hole))
            cutter = _add_box(col, f'FLOOR_HOLE_{level_index + 1}_{strip.name}_{hi}',
                              (_mm(hx0, units) + _mm(hx1, units)) / 2.0,
                              (_mm(hy0, units) + _mm(hy1, units)) / 2.0,
                              elevation - 50.0 * MM_TO_M,
                              _mm(hx1 - hx0, units), _mm(hy1 - hy0, units), 120.0 * MM_TO_M, 0.0, None)
            if not _apply_boolean(strip, cutter) and failures is not None:
                # 楼板洞没挖出来时 measure 不回读洞口，必须显式计数交给调用方
                failures.append({'level': level_index + 1, 'hole': hi})
    return True


def polygon_area_fallback(points: list) -> float:
    return abs(sum(points[i - 1][0] * points[i][1] - points[i][0] * points[i - 1][1]
                   for i in range(len(points)))) / 2.0


def _mesh_volume_m3(obj) -> float:
    """真实网格净体积（已扣洞口）：布尔后的三角网格，不用外包盒毛体积。"""
    try:
        import bmesh
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        volume = bm.calc_volume(signed=False)
        bm.free()
        return float(volume)
    except Exception:
        return 0.0


def _default_wall_thickness_m(units: str) -> float:
    """plan.json 省略墙厚时的毫米常量（200mm），与输入单位无关。"""
    return 200.0 * MM_TO_M


def _default_column_size_m(units: str) -> float:
    """plan.json 省略柱截面时的毫米常量（400mm），与输入单位无关。"""
    return 400.0 * MM_TO_M


def build() -> dict:
    data = normalize_plan(json.loads(Path(PLAN_JSON).read_text(encoding='utf-8')))
    units = data.get('units') or 'mm'
    wall_mat = _material('DA_Wall', WALL_COLOR)
    floor_mat = _material('DA_Floor', FLOOR_COLOR)
    column_mat = _material('DA_Column', COLUMN_COLOR)

    stats = {'levels': 0, 'walls': 0, 'openings': 0, 'columns': 0, 'floors': 0, 'rooms': 0}
    failed_openings = 0
    failed_floor_holes = 0

    for level_index, (name, elevation, plan, level) in enumerate(_iter_levels(data)):
        level_units = plan.get('units') or units
        height = _storey_height(plan, units)
        col = _collection(f'L{level_index + 1}_{name}')
        stats['levels'] += 1

        wall_objs = {}
        for i, wall in enumerate(plan.get('walls') or []):
            if not wall.get('start') or not wall.get('end'):
                continue
            x0, y0 = _mm(wall['start'][0], level_units), _mm(wall['start'][1], level_units)
            x1, y1 = _mm(wall['end'][0], level_units), _mm(wall['end'][1], level_units)
            dx, dy = x1 - x0, y1 - y0
            length = math.hypot(dx, dy)
            if length <= 0:
                continue
            # 缺省 200/400 是 plan.json 的毫米常量；units=m/cm 时不能再走 _mm 放大 1000 倍
            thickness = _mm(wall['thickness'], level_units) if wall.get('thickness') else _default_wall_thickness_m(level_units)
            wall_h = _member_height(wall.get('height'), height, level_units)
            rot = math.atan2(dy, dx)
            obj = _add_box(
                col, f'W{i + 1}_{wall.get("id") or i + 1}',
                (x0 + x1) / 2.0, (y0 + y1) / 2.0, elevation + wall_h / 2.0,
                length, thickness, wall_h, rot, wall_mat
            )
            obj['da_level'] = level
            obj['da_kind'] = 'wall'
            obj['da_id'] = wall.get('id')
            wall_objs[wall.get('id')] = (obj, (x0, y0), rot, thickness)
            stats['walls'] += 1

        for opening in plan.get('openings') or []:
            host = wall_objs.get(opening.get('wall'))
            if host is None:
                continue
            wall_obj, (sx, sy), rot, thickness = host
            width = _mm(opening.get('width') or 0, level_units)
            if width <= 0:
                continue
            kind = opening.get('type') or 'door'
            sill = 0.0 if kind == 'door' else _mm(opening.get('sill') or 0, level_units)
            open_h = _mm(opening.get('height') or 0, level_units)
            if open_h <= 0:
                continue
            # 墙起点 + 方向 × (offset + 半宽) = 洞口中心
            center_dist = _mm(opening.get('offset') or 0, level_units) + width / 2.0
            dx = math.cos(rot)
            dy = math.sin(rot)
            cx = sx + dx * center_dist
            cy = sy + dy * center_dist
            cutter = _add_box(
                col, f'CUT_{opening.get("id") or stats["openings"] + 1}',
                cx, cy, elevation + sill + open_h / 2.0,
                width, thickness * 2.5, open_h, rot, None
            )
            if _apply_boolean(wall_obj, cutter):
                # 洞口代理必须是无几何体的 Empty：实心盒即使 display_type='BOUNDS'
                # 仍会参与 Cycles/Eevee 渲染，把刚切出的门窗重新堵死。
                import bpy
                proxy = bpy.data.objects.new(f'OPEN_{opening.get("id") or stats["openings"] + 1}', None)
                col.objects.link(proxy)
                proxy.location = (cx, cy, elevation + sill + open_h / 2.0)
                proxy['da_level'] = level
                proxy['da_kind'] = 'opening'
                proxy['da_id'] = opening.get('id')
                proxy['da_wall'] = opening.get('wall')
                proxy['da_open_width_m'] = width
                proxy['da_open_sill_m'] = sill
                proxy['da_open_height_m'] = open_h
                stats['openings'] += 1
            else:
                failed_openings += 1

        for column in plan.get('columns') or []:
            if not column.get('center'):
                continue
            cx = _mm(column['center'][0], level_units)
            cy = _mm(column['center'][1], level_units)
            column_h = _member_height(column.get('height'), height, level_units)
            col_obj = _add_box(
                col, f'COL_{column.get("id") or stats["columns"] + 1}',
                cx, cy, elevation + column_h / 2.0,
                _mm(column['width'], level_units) if column.get('width') else _default_column_size_m(level_units),
                _mm(column['depth'], level_units) if column.get('depth') else _default_column_size_m(level_units),
                column_h, 0.0, column_mat
            )
            col_obj['da_level'] = level
            col_obj['da_kind'] = 'column'
            col_obj['da_id'] = column.get('id')
            stats['columns'] += 1

        below_plan = None
        if level_index > 0 and isinstance(data.get('floors'), list):
            below_plan = data['floors'][level_index - 1].get('plan')
        floor_failures = []
        if _add_floor(col, level_index, plan, elevation, level_units,
                      floor_mat, floor_holes(plan, below_plan), level, floor_failures):
            stats['floors'] += 1
        failed_floor_holes += len(floor_failures)

        for room in plan.get('rooms') or []:
            polygon = room.get('polygon') or []
            if len(polygon) < 3:
                continue
            xs = [_mm(p[0], level_units) for p in polygon]
            ys = [_mm(p[1], level_units) for p in polygon]
            empty = _add_box(
                col, f'ROOM_{room.get("id") or stats["rooms"] + 1}_{room.get("name") or ""}',
                sum(xs) / len(xs), sum(ys) / len(ys), elevation + 10.0 * MM_TO_M,
                10.0 * MM_TO_M, 10.0 * MM_TO_M, 10.0 * MM_TO_M, 0.0, None
            )
            empty.display_type = 'WIRE'
            empty['da_level'] = level
            empty['da_kind'] = 'room'
            empty['da_id'] = room.get('id')
            empty['da_name'] = room.get('name') or ''
            empty['da_area'] = room.get('area_m2') or 0
            stats['rooms'] += 1

    stats['failedOpenings'] = failed_openings
    stats['failedFloorHoles'] = failed_floor_holes
    return stats


def measure_levels(data: dict) -> list:
    """measure 的层号必须与 building.json 原始 level 一致（plan_verify 按字符串配对）。"""
    if isinstance(data.get('floors'), list):
        return [f.get('level', i + 1) for i, f in enumerate(data['floors'])]
    return [data.get('level', 1)]


def measure() -> dict:
    """按 plan_verify.py 的 measure.json 契约回读 Blender 场景里的白模尺寸。"""
    import bpy

    def collect(level, plan: dict):
        walls, openings, columns, rooms = [], [], [], []
        xs, ys = [], []
        for obj in bpy.data.objects:
            if str(obj.get('da_level')) != str(level):
                continue
            kind = obj.get('da_kind')
            dims = [obj.dimensions[i] / MM_TO_M for i in range(3)]
            if kind == 'wall':
                walls.append({'id': obj.get('da_id') or obj.name, 'length': round(dims[0], 1),
                              'thickness': round(dims[1], 1), 'height': round(dims[2], 1),
                              'volume_m3': round(_mesh_volume_m3(obj), 3)})
                # 世界包围盒角点必须统一换算成毫米：location 是米、dims 是毫米，不能直接相加
                for corner in obj.bound_box:
                    world = obj.matrix_world @ __import__('mathutils').Vector(corner)
                    xs.append(world.x / MM_TO_M)
                    ys.append(world.y / MM_TO_M)
            elif kind == 'opening':
                openings.append({'id': obj.get('da_id') or obj.name, 'wall': obj.get('da_wall'),
                                 'width': round(float(obj.get('da_open_width_m') or 0) / MM_TO_M, 1),
                                 'sill': round(float(obj.get('da_open_sill_m') or 0) / MM_TO_M, 1),
                                 'height': round(float(obj.get('da_open_height_m') or 0) / MM_TO_M, 1)})
            elif kind == 'column':
                columns.append({'id': obj.get('da_id') or obj.name, 'width': round(dims[0], 1),
                                'depth': round(dims[1], 1), 'height': round(dims[2], 1)})
            elif kind == 'room':
                rooms.append({'id': obj.get('da_id') or obj.name, 'name': obj.get('da_name') or '',
                              'area_m2': round(float(obj.get('da_area') or 0), 2)})
        bounds = None
        if xs and ys:
            bounds = {'min_x': round(min(xs), 1), 'min_y': round(min(ys), 1),
                      'width': round(max(xs) - min(xs), 1), 'depth': round(max(ys) - min(ys), 1)}
        return {'level': level, 'walls': walls, 'openings': openings,
                'columns': columns, 'rooms': rooms, 'bounds_mm': bounds}

    data = json.loads(Path(PLAN_JSON).read_text(encoding='utf-8'))
    result = {'status': 'ok'}
    levels = measure_levels(data)
    if len(levels) > 1:
        result['floors'] = [collect(level, f.get('plan') or {}) for level, f in zip(levels, data['floors'])]
    else:
        result.update(collect(levels[0], data))
    return result


def main():
    if not PLAN_JSON:
        raise RuntimeError('缺少 PLAN_JSON：用 runpy.run_path(..., init_globals={"PLAN_JSON": ...}) 传入')
    stats = build()
    print(json.dumps(stats, ensure_ascii=False))


if __name__ == '__main__' or globals().get('PLAN_JSON'):
    main()
