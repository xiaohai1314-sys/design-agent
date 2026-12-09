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
import sys
from pathlib import Path

_CAD_SCRIPTS = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'cad', 'scripts'))
if _CAD_SCRIPTS not in sys.path:
    sys.path.insert(0, _CAD_SCRIPTS)
from plan_normalize_for_host import normalize_plan, floor_holes  # noqa: E402

try:
    import rhinoscriptsyntax as rs
except ImportError:  # 无 Rhino 环境下也能 import 本模块做纯函数单测
    rs = None

PLAN_JSON = globals().get('PLAN_JSON') or os.environ.get('PLAN_JSON', '')


def _default_thickness_mm() -> float:
    """plan.json 省略墙厚时的毫米常量，不能被 _mm 当输入单位再放大。"""
    return 200.0


def _default_column_mm() -> float:
    return 400.0


def _default_height_mm() -> float:
    return 3000.0


def bounding_dims_mm(dims) -> tuple[float, float, float]:
    """rs.BoundingBox 官方 8 点顺序：0..3 底面、4..7 顶面，对角点 6=(maxX,maxY,maxZ)。"""
    if not dims or len(dims) < 8:
        return 0.0, 0.0, 0.0
    lower, upper = dims[0], dims[6]
    return (abs(float(upper.X) - float(lower.X)),
            abs(float(upper.Y) - float(lower.Y)),
            abs(float(upper.Z) - float(lower.Z)))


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


def _storey_height(plan: dict, units: str = 'mm') -> float:
    height = (plan.get('storey') or {}).get('height')
    if height:
        return _mm(height, units)
    walls = [_mm(w.get('height') or 0, units) for w in plan.get('walls') or []]
    walls = [h for h in walls if h > 0]
    return max(walls) if walls else _default_height_mm()


def _iter_levels(data: dict):
    """(name, elevation_mm, plan, level) —— level 保留 building.json 原始层号供 plan_verify 配对。"""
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


def _box(cx, cy, cz, sx, sy, sz, rot_z, scale):
    """中心点 + 尺寸 + 绕 Z 旋转 → 8 个角点（Rhino 文档单位）。"""
    hx, hy, hz = sx / 2.0, sy / 2.0, sz / 2.0
    cos_r, sin_r = math.cos(rot_z), math.sin(rot_z)
    corners = []
    for dz in (-hz, hz):
        for dx, dy in ((-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy)):
            # 标准右手旋转（det=+1），底面四点为逆时针；此前写成 (sin,-cos)
            # 是镜像矩阵 det=-1，会让 Brep 法线朝内、BooleanDifference 切反。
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


def _add_polygon_floor(name, layer, pts, elevation_mm, scale):
    """按真实 L/U 轮廓挤出楼板；挤出面是开口的（无顶无底），必须 CapPlanarHoles
    封成封闭实体，否则 BooleanDifference 挖洞失败。没有曲线 API 时退回包络盒。"""
    try:
        curve = rs.AddPolyline([(x * scale, y * scale, (elevation_mm - 100.0) * scale) for x, y in pts] + [
            (pts[0][0] * scale, pts[0][1] * scale, (elevation_mm - 100.0) * scale)
        ])
        obj = rs.ExtrudeCurveStraight(curve, (0, 0, 0), (0, 0, 100.0 * scale))
        rs.DeleteObject(curve)
        if obj:
            # CapPlanarHoles 就地封口原对象，返回 bool 而非 GUID；返回值不能赋回 obj
            try:
                rs.CapPlanarHoles(obj)
            except Exception:
                pass
    except Exception:
        x0, y0 = min(p[0] for p in pts), min(p[1] for p in pts)
        x1, y1 = max(p[0] for p in pts), max(p[1] for p in pts)
        obj = _add_box(name, layer, _box((x0 + x1) / 2.0, (y0 + y1) / 2.0, elevation_mm - 50.0,
                                         x1 - x0, y1 - y0, 100.0, 0.0, scale))
    if obj:
        rs.ObjectName(obj, name)
        if layer:
            rs.ObjectLayer(obj, layer)
    return obj


def build() -> dict:
    data = normalize_plan(json.loads(Path(PLAN_JSON).read_text(encoding='utf-8')))
    units = data.get('units') or 'mm'
    scale = _doc_scale()
    stats = {'levels': 0, 'walls': 0, 'openings': 0, 'columns': 0, 'floors': 0, 'rooms': 0,
             'failedOpenings': 0, 'failedFloorHoles': 0}

    for level_index, (name, elevation, plan, level) in enumerate(_iter_levels(data)):
        level_units = plan.get('units') or units
        height = _storey_height(plan, level_units)
        layer = f'DA_L{level_index + 1}_{name}'
        if not rs.IsLayer(layer):
            rs.AddLayer(layer)
        stats['levels'] += 1
        openings_out = []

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
            thickness = _mm(wall['thickness'], level_units) if wall.get('thickness') else _default_thickness_mm()
            wall_h = _mm(wall.get('height'), level_units) if wall.get('height') else height
            rot = math.atan2(dy, dx)
            corners = _box((x0 + x1) / 2.0, (y0 + y1) / 2.0, elevation + wall_h / 2.0,
                           length, thickness, wall_h, rot, scale)
            obj = _add_box(f'W{i + 1}_{wall.get("id") or i + 1}', layer, corners)
            wall_meta = (('da_level', level), ('da_kind', 'wall'), ('da_id', wall.get('id')),
                         ('da_axis', f'{x0},{y0}|{x1},{y1}'))
            if obj:
                for key, value in wall_meta:
                    rs.SetUserText(obj, key, str(value))
                wall_objs[wall.get('id')] = (obj, (x0, y0), rot, thickness, wall_meta)
                stats['walls'] += 1

        for opening in plan.get('openings') or []:
            host = wall_objs.get(opening.get('wall'))
            if host is None:
                continue
            wall_obj, (sx, sy), rot, thickness, wall_meta = host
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
                    if result:
                        stats['openings'] += 1
                        openings_out.append({'id': opening.get('id'), 'wall': opening.get('wall'),
                                             'width': width, 'sill': sill, 'height': open_h})
                        # BooleanDifference 删除输入并返回新 GUID；后续洞口必须挂在新墙上
                        new_wall = result[0]
                        for key, value in wall_meta:
                            rs.SetUserText(new_wall, key, str(value))
                        wall_objs[opening.get('wall')] = (new_wall, (sx, sy), rot, thickness, wall_meta)
                        # 布尔会删掉 cutter，保留一个不可见的空盒承载洞口实测元数据
                        proxy = _add_box(
                            f'OPEN_{opening.get("id") or stats["openings"]}', layer,
                            _box(cx, cy, elevation + sill + open_h / 2.0,
                                 width, thickness * 2.5, open_h, rot, scale)
                        )
                        if proxy:
                            for key, value in (('da_level', level), ('da_kind', 'opening'),
                                               ('da_id', opening.get('id')), ('da_wall', opening.get('wall')),
                                               ('da_open_width', width), ('da_open_sill', sill), ('da_open_height', open_h)):
                                try:
                                    rs.SetUserText(proxy, key, str(value))
                                except Exception:
                                    pass
                            try:
                                rs.HideObject(proxy)
                            except Exception:
                                pass
                    else:
                        # 布尔失败时墙上并没有洞口：不能记 openings / 建代理，
                        # 否则 measure 回读会把没切开的墙报成洞口齐全，plan_verify 假通过。
                        stats['failedOpenings'] += 1
                        try:
                            rs.DeleteObject(cutter)
                        except Exception:
                            pass
                except Exception:
                    stats['failedOpenings'] += 1
                    try:
                        rs.DeleteObject(cutter)
                    except Exception:
                        pass

        for column in plan.get('columns') or []:
            if not column.get('center'):
                continue
            cx = _mm(column['center'][0], level_units)
            cy = _mm(column['center'][1], level_units)
            column_h = _mm(column.get('height'), level_units) if column.get('height') else height
            obj = _add_box(
                f'COL_{column.get("id") or stats["columns"] + 1}', layer,
                _box(cx, cy, elevation + column_h / 2.0,
                     _mm(column['width'], level_units) if column.get('width') else _default_column_mm(),
                     _mm(column['depth'], level_units) if column.get('depth') else _default_column_mm(),
                     column_h, 0.0, scale)
            )
            if obj:
                for key, value in (('da_level', level), ('da_kind', 'column'), ('da_id', column.get('id'))):
                    rs.SetUserText(obj, key, str(value))
                stats['columns'] += 1

        polygons = plan.get('floor_polygons') or []
        below_plan = None
        if level_index > 0 and isinstance(data.get('floors'), list):
            below_plan = data['floors'][level_index - 1].get('plan')
        holes = floor_holes(plan, below_plan)
        for pi, poly in enumerate(polygons):
            if len(poly) < 3:
                continue
            pts = [(_mm(p[0], level_units), _mm(p[1], level_units)) for p in poly]
            obj = _add_polygon_floor(f'FLOOR_{level}_{pi + 1}', layer, pts, elevation, scale)
            floor_meta = (('da_level', level), ('da_kind', 'floor'), ('da_id', f'FLOOR_{level}_{pi + 1}'))
            if obj:
                for key, value in floor_meta:
                    rs.SetUserText(obj, key, str(value))
                for hi, hole in enumerate(holes):
                    if len(hole) < 3:
                        continue
                    hole_pts = [(_mm(p[0], level_units), _mm(p[1], level_units)) for p in hole]
                    hx0, hy0 = min(p[0] for p in hole_pts), min(p[1] for p in hole_pts)
                    hx1, hy1 = max(p[0] for p in hole_pts), max(p[1] for p in hole_pts)
                    cutter = _add_box(
                        f'FLOOR_HOLE_{level}_{pi + 1}_{hi}', layer,
                        _box((hx0 + hx1) / 2.0, (hy0 + hy1) / 2.0, elevation - 50.0,
                             hx1 - hx0, hy1 - hy0, 120.0, 0.0, scale)
                    )
                    if cutter and obj:
                        try:
                            result = rs.BooleanDifference([obj], [cutter], delete_input=True)
                            if result:
                                obj = result[0]  # 必须更新 GUID，否则第 2 个洞口操作已删对象
                                for key, value in floor_meta:
                                    rs.SetUserText(obj, key, str(value))
                            else:
                                # 楼板洞没挖出来：measure 不回读洞口，必须显式计数交给调用方
                                stats['failedFloorHoles'] += 1
                                try:
                                    rs.DeleteObject(cutter)
                                except Exception:
                                    pass
                        except Exception:
                            stats['failedFloorHoles'] += 1
                            try:
                                rs.DeleteObject(cutter)
                            except Exception:
                                pass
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
                dot = rs.AddTextDot(room.get('name') or room.get('id') or '房间', point)
                if dot:
                    for key, value in (('da_level', level), ('da_kind', 'room'), ('da_id', room.get('id')),
                                       ('da_name', room.get('name') or ''), ('da_area', room.get('area_m2') or 0)):
                        rs.SetUserText(dot, key, str(value))
                stats['rooms'] += 1
            except Exception:
                pass

    return stats


def wall_obb_dims_mm(obj, axis: str, doc_scale: float):
    """按墙轴线建局部平面后 rs.BoundingBox(obj, plane) 取定向包围盒，真测模型几何的长/厚。

    世界 AABB 对 45° 斜墙失效（读成 4200×4200）；抄 UserText 设计值则墙被改过也测不出来。
    只有定向包围盒不可用时才返回 None 让调用方走轴投影兜底。
    """
    if rs is None or not axis or ',' not in axis:
        return None
    try:
        start_s, end_s = axis.split('|')
        start = tuple(float(v) for v in start_s.split(','))
        end = tuple(float(v) for v in end_s.split(','))
        dx, dy = end[0] - start[0], end[1] - start[1]
        span = math.hypot(dx, dy)
        if span <= 1e-9:
            return None
        ux, uy = dx / span, dy / span
        origin = (start[0] * doc_scale, start[1] * doc_scale, 0.0)
        plane = rs.PlaneFromFrame(origin, (ux, uy, 0.0), (-uy, ux, 0.0))
        # in_world_coords 默认 True（角点仍在世界系），必须显式 False 才拿平面局部坐标
        obb = rs.BoundingBox(obj, plane, False)
        if not obb or len(obb) < 8:
            return None
        length, thickness, _ = bounding_dims_mm(obb)
        return length / doc_scale, thickness / doc_scale
    except Exception:
        return None


def wall_spans_mm(dims, doc_scale: float, start=None, end=None) -> tuple[float, float]:
    """轴投影兜底：把世界 AABB 角点投到墙轴向。对斜墙仍会高估，仅在定向包围盒不可用时用。"""
    width, depth, _ = bounding_dims_mm(dims)
    if start and end and math.dist(start, end) > 1e-9:
        dx, dy = end[0] - start[0], end[1] - start[1]
        L = math.hypot(dx, dy)
        ux, uy = dx / L, dy / L
        corners = [(float(p.X) / doc_scale, float(p.Y) / doc_scale) for p in dims[:8]]
        along = [x * ux + y * uy for x, y in corners]
        across = [-x * uy + y * ux for x, y in corners]
        return max(along) - min(along), max(across) - min(across)
    return width / doc_scale, depth / doc_scale


def measure_levels(data: dict) -> list:
    """measure 的层号必须与 building.json 原始 level 一致（plan_verify 按字符串配对）。"""
    if isinstance(data.get('floors'), list):
        return [f.get('level', i + 1) for i, f in enumerate(data['floors'])]
    return [data.get('level', 1)]


def measure() -> dict:
    """按 plan_verify.py 的契约回读 Rhino 白模（UserText 记录 da_kind/da_id/da_level）。"""
    result = {'status': 'ok'}
    objects = rs.AllObjects() or []
    scale = _doc_scale()

    def collect(level):
        walls, openings, columns, rooms = [], [], [], []
        xs, ys = [], []
        for obj in objects:
            if str(rs.GetUserText(obj, 'da_level', '')) != str(level):
                continue
            kind = rs.GetUserText(obj, 'da_kind', '')
            dims = rs.BoundingBox(obj)
            if not dims or len(dims) < 8:
                continue
            width, depth, height = bounding_dims_mm(dims)
            width, depth, height = width / scale, depth / scale, height / scale
            ident = rs.GetUserText(obj, 'da_id', '') or obj
            if kind == 'wall':
                # 墙按自身朝向真测长/厚：优先定向包围盒（rs.BoundingBox(obj, plane)），
                # 世界 AABB 会把南北墙读成长=厚、45° 斜墙读成 4200×4200；不抄 UserText 设计值。
                axis = rs.GetUserText(obj, 'da_axis', '') or ''
                obb = wall_obb_dims_mm(obj, axis, scale)
                if obb is not None:
                    length, thickness = obb
                else:
                    start = end = None
                    if ',' in axis:
                        try:
                            start, end = (tuple(float(v) for v in side.split(',')) for side in axis.split('|'))
                        except ValueError:
                            start = end = None
                    length, thickness = wall_spans_mm(dims, scale, start, end)
                walls.append({'id': ident, 'length': round(length, 1),
                              'thickness': round(thickness, 1), 'height': round(height, 1)})
                xs += [float(p.X) / scale for p in dims]
                ys += [float(p.Y) / scale for p in dims]
            elif kind == 'opening':
                openings.append({'id': ident, 'wall': rs.GetUserText(obj, 'da_wall', ''),
                                 'width': round(float(rs.GetUserText(obj, 'da_open_width', '0') or 0), 1),
                                 'sill': round(float(rs.GetUserText(obj, 'da_open_sill', '0') or 0), 1),
                                 'height': round(float(rs.GetUserText(obj, 'da_open_height', '0') or 0), 1)})
            elif kind == 'column':
                columns.append({'id': ident, 'width': round(width, 1), 'depth': round(depth, 1), 'height': round(height, 1)})
            elif kind == 'room':
                rooms.append({'id': ident, 'name': rs.GetUserText(obj, 'da_name', ''),
                              'area_m2': round(float(rs.GetUserText(obj, 'da_area', '0') or 0), 2)})
        bounds = None
        if xs and ys:
            bounds = {'min_x': round(min(xs), 1), 'min_y': round(min(ys), 1),
                      'width': round(max(xs) - min(xs), 1), 'depth': round(max(ys) - min(ys), 1)}
        return {'level': level, 'walls': walls, 'openings': openings,
                'columns': columns, 'rooms': rooms, 'bounds_mm': bounds}

    data = json.loads(Path(PLAN_JSON).read_text(encoding='utf-8'))
    levels = measure_levels(data)
    if len(levels) > 1:
        result['floors'] = [collect(level) for level in levels]
    else:
        result.update(collect(levels[0]))
    return result


def main():
    if not PLAN_JSON:
        raise RuntimeError('缺少 PLAN_JSON：先赋值 PLAN_JSON，再 exec 本脚本')
    print(json.dumps(build(), ensure_ascii=False))


if __name__ == '__main__' and globals().get('PLAN_JSON'):
    main()
