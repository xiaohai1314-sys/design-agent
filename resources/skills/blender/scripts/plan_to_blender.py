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
    """(name, elevation_m, plan) —— 兼容 plan.json 与 building.json。"""
    if isinstance(data.get('floors'), list):
        for index, floor in enumerate(data['floors']):
            plan = floor.get('plan')
            if isinstance(plan, dict):
                yield (
                    floor.get('name') or f"Level {floor.get('level', index + 1)}",
                    _mm(floor.get('elevation') or 0, (floor.get('plan') or {}).get('units') or data.get('units') or 'mm'),
                    plan
                )
        return
    yield 'Level 1', 0.0, data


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


def build() -> dict:
    data = json.loads(open(PLAN_JSON, 'r', encoding='utf-8').read())
    units = data.get('units') or 'mm'
    wall_mat = _material('DA_Wall', WALL_COLOR)
    floor_mat = _material('DA_Floor', FLOOR_COLOR)
    column_mat = _material('DA_Column', COLUMN_COLOR)

    stats = {'levels': 0, 'walls': 0, 'openings': 0, 'columns': 0, 'floors': 0, 'rooms': 0}
    failed_openings = 0

    for level_index, (name, elevation, plan) in enumerate(_iter_levels(data)):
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
            thickness = _mm(wall['thickness'], level_units) if wall.get('thickness') else 200.0 * MM_TO_M
            wall_h = _member_height(wall.get('height'), height, level_units)
            rot = math.atan2(dy, dx)
            obj = _add_box(
                col, f'W{i + 1}_{wall.get("id") or i + 1}',
                (x0 + x1) / 2.0, (y0 + y1) / 2.0, elevation + wall_h / 2.0,
                length, thickness, wall_h, rot, wall_mat
            )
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
                stats['openings'] += 1
            else:
                failed_openings += 1

        for column in plan.get('columns') or []:
            if not column.get('center'):
                continue
            cx = _mm(column['center'][0], level_units)
            cy = _mm(column['center'][1], level_units)
            column_h = _member_height(column.get('height'), height, level_units)
            _add_box(
                col, f'COL_{column.get("id") or stats["columns"] + 1}',
                cx, cy, elevation + column_h / 2.0,
                _mm(column['width'], level_units) if column.get('width') else 400.0 * MM_TO_M,
                _mm(column['depth'], level_units) if column.get('depth') else 400.0 * MM_TO_M,
                column_h, 0.0, column_mat
            )
            stats['columns'] += 1

        bounds = plan.get('bounds') or {}
        width = _mm(bounds.get('width') or 0, level_units)
        depth = _mm(bounds.get('depth') or 0, level_units)
        if width > 0 and depth > 0:
            _add_box(
                col, f'FLOOR_{level_index + 1}',
                _floor_center(bounds.get('min_x'), width, level_units),
                _floor_center(bounds.get('min_y'), depth, level_units),
                elevation - 50.0 * MM_TO_M,
                width, depth, 100.0 * MM_TO_M, 0.0, floor_mat
            )
            stats['floors'] += 1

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
            stats['rooms'] += 1

    stats['failedOpenings'] = failed_openings
    return stats


def main():
    if not PLAN_JSON:
        raise RuntimeError('缺少 PLAN_JSON：用 runpy.run_path(..., init_globals={"PLAN_JSON": ...}) 传入')
    stats = build()
    print(json.dumps(stats, ensure_ascii=False))


if __name__ == '__main__' or globals().get('PLAN_JSON'):
    main()
