#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""在运行中的 Rhino 里按 plan.json / building.json 建白模。

由智能体通过 rhino__execute_rhinoscript_python_code 执行：

    PLAN_JSON = r"<工作区>/xxx.plan.json"
    exec(open(r"<技能目录>/scripts/plan_to_rhino.py", encoding="utf-8").read())

建出：每层一个图层，墙（含门窗洞口布尔切割）、楼板、柱、房间文字点。
只建白模，不负责真实材质与渲染。
"""
from __future__ import annotations

import json
import math
import os

import rhinoscriptsyntax as rs

PLAN_JSON = globals().get('PLAN_JSON') or os.environ.get('PLAN_JSON', '')


def _doc_scale() -> float:
    """把毫米换算到当前 Rhino 文档单位。"""
    try:
        unit = rs.UnitSystem()
    except Exception:
        return 1.0
    return {4: 1.0, 5: 0.1, 6: 0.001}.get(unit, 1.0)


def _mm(value, units: str) -> float:
    v = float(value or 0)
    u = (units or 'mm').lower()
    if u in ('m', 'meter', 'metre'):
        v *= 1000.0
    elif u in ('cm',):
        v *= 10.0
    return v


def _storey_height(plan: dict) -> float:
    height = (plan.get('storey') or {}).get('height')
    if height:
        return float(height)
    walls = [float(w.get('height') or 0) for w in plan.get('walls') or []]
    walls = [h for h in walls if h > 0]
    return max(walls) if walls else 3000.0


def _iter_levels(data: dict):
    if isinstance(data.get('floors'), list):
        for index, floor in enumerate(data['floors']):
            plan = floor.get('plan')
            if isinstance(plan, dict):
                yield (
                    floor.get('name') or f"Level {floor.get('level', index + 1)}",
                    float(floor.get('elevation') or 0),
                    plan
                )
        return
    yield 'Level 1', 0.0, data


def _box(cx, cy, cz, sx, sy, sz, rot_z, scale):
    """中心点 + 尺寸 + 绕 Z 旋转 → 8 个角点（Rhino 文档单位）。"""
    hx, hy, hz = sx / 2.0, sy / 2.0, sz / 2.0
    cos_r, sin_r = math.cos(rot_z), math.sin(rot_z)
    corners = []
    for dz in (-hz, hz):
        for dx, dy in ((-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy)):
            x = cx + dx * cos_r - dy * sin_r
            y = cy + dx * sin_r + dy * cos_r
            corners.append((x * scale, y * scale, (cz + dz) * scale))
    return corners


def _add_box(name, layer, corners):
    obj = rs.AddBox(corners)
    if obj:
        rs.ObjectName(obj, name)
        if layer:
            rs.ObjectLayer(obj, layer)
    return obj


def build() -> dict:
    data = json.loads(open(PLAN_JSON, 'r', encoding='utf-8').read())
    units = data.get('units') or 'mm'
    scale = _doc_scale()
    stats = {'levels': 0, 'walls': 0, 'openings': 0, 'columns': 0, 'floors': 0, 'rooms': 0,
             'failedOpenings': 0}

    for level_index, (name, elevation, plan) in enumerate(_iter_levels(data)):
        level_units = plan.get('units') or units
        height = _storey_height(plan)
        layer = f'DA_L{level_index + 1}_{name}'
        if not rs.IsLayer(layer):
            rs.AddLayer(layer)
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
            thickness = _mm(wall.get('thickness') or 200, level_units)
            wall_h = _mm(wall.get('height') or height, level_units)
            rot = math.atan2(dy, dx)
            corners = _box((x0 + x1) / 2.0, (y0 + y1) / 2.0, elevation + wall_h / 2.0,
                           length, thickness, wall_h, rot, scale)
            obj = _add_box(f'W{i + 1}_{wall.get("id") or i + 1}', layer, corners)
            if obj:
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
            center_dist = _mm(opening.get('offset') or 0, level_units) + width / 2.0
            cx = sx + math.cos(rot) * center_dist
            cy = sy + math.sin(rot) * center_dist
            cutter = _add_box(
                f'CUT_{opening.get("id") or stats["openings"] + 1}', layer,
                _box(cx, cy, elevation + sill + open_h / 2.0,
                     width, thickness * 2.5, open_h, rot, scale)
            )
            if cutter and wall_obj:
                try:
                    result = rs.BooleanDifference([wall_obj], [cutter], delete_input=True)
                    stats['openings'] += 1
                    # 布尔差集会重建墙体，后续洞口要挂在新对象上
                    if result:
                        wall_objs[opening.get('wall')] = (result[0], (sx, sy), rot, thickness)
                except Exception:
                    stats['failedOpenings'] += 1
                    rs.DeleteObject(cutter)

        for column in plan.get('columns') or []:
            if not column.get('center'):
                continue
            cx = _mm(column['center'][0], level_units)
            cy = _mm(column['center'][1], level_units)
            column_h = _mm(column.get('height') or height, level_units)
            obj = _add_box(
                f'COL_{column.get("id") or stats["columns"] + 1}', layer,
                _box(cx, cy, elevation + column_h / 2.0,
                     _mm(column.get('width') or 400, level_units),
                     _mm(column.get('depth') or 400, level_units),
                     column_h, 0.0, scale)
            )
            if obj:
                stats['columns'] += 1

        bounds = plan.get('bounds') or {}
        width = _mm(bounds.get('width') or 0, level_units)
        depth = _mm(bounds.get('depth') or 0, level_units)
        if width > 0 and depth > 0:
            obj = _add_box(
                f'FLOOR_{level_index + 1}', layer,
                _box(width / 2.0, depth / 2.0, elevation - 50.0, width, depth, 100.0, 0.0, scale)
            )
            if obj:
                stats['floors'] += 1

        for room in plan.get('rooms') or []:
            polygon = room.get('polygon') or []
            if len(polygon) < 3:
                continue
            xs = [_mm(p[0], level_units) for p in polygon]
            ys = [_mm(p[1], level_units) for p in polygon]
            point = (sum(xs) / len(xs) * scale, sum(ys) / len(ys) * scale,
                     (elevation + 10.0) * scale)
            try:
                rs.AddTextDot(room.get('name') or room.get('id') or '房间', point)
                stats['rooms'] += 1
            except Exception:
                pass

    return stats


def main():
    if not PLAN_JSON:
        raise RuntimeError('缺少 PLAN_JSON：先赋值 PLAN_JSON，再 exec 本脚本')
    print(json.dumps(build(), ensure_ascii=False))


main()
