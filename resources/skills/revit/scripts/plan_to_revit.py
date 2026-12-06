#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 plan.json / building.json 转成 Revit MCP 可直接执行的建模指令清单。

只做几何换算，不连 Revit：输出一份 JSON（design-agent/revit-plan@1），
由智能体按清单逐条调用 create_level / create_line_based_element /
create_point_based_element / create_floor / create_room。

用法：
    python plan_to_revit.py --input xxx.plan.json --out revit-plan.json
    python plan_to_revit.py --input xxx.building.json --out revit-plan.json [--no-floor]
    python plan_to_revit.py --input xxx.plan.json --level-name 首层 --level-elevation 0

约定：
- 坐标、尺寸一律毫米，与 plan.json 一致；
- 洞口 offset 是沿墙从起点量到洞口**起始边**的距离，中心 = offset + width/2；
- 门默认落地（sill=0），窗按 plan.json 的 sill；
- 楼板边界暂用平面外包矩形（plan.json 没有外轮廓多边形），L 形等异形需人工修正。
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
from pathlib import Path

_SCRIPT_DIR = Path(__file__).resolve().parent
_CAD_SCRIPTS = os.path.normpath((_SCRIPT_DIR / '..' / '..' / 'cad' / 'scripts').resolve())
if _CAD_SCRIPTS not in sys.path:
    sys.path.insert(0, _CAD_SCRIPTS)
from plan_normalize_for_host import normalize_plan, outline_bbox_mm  # noqa: E402

SCHEMA_OUT = 'design-agent/revit-plan@1'


def mm(value, units: str) -> float:
    """把 plan 的长度统一成毫米。"""
    v = float(value or 0)
    u = (units or 'mm').lower()
    if u in ('m', 'meter', 'metre'):
        return v * 1000.0
    if u in ('cm',):
        return v * 10.0
    return v


def _default_thickness_mm() -> float:
    return 200.0


def _default_column_mm() -> float:
    return 400.0


def _default_height_mm() -> float:
    return 3000.0


def level_height(plan: dict, default_units: str = 'mm') -> float:
    units = plan.get('units') or default_units
    storey = plan.get('storey') or {}
    if storey.get('height'):
        return mm(storey['height'], units)
    heights = [mm(w.get('height') or 0, units) for w in plan.get('walls') or []]
    heights = [h for h in heights if h > 0]
    return max(heights) if heights else _default_height_mm()


def wall_point(wall: dict, distance: float, units: str) -> dict:
    """沿墙中心线从起点走 distance 毫米。"""
    x0, y0 = mm(wall['start'][0], units), mm(wall['start'][1], units)
    x1, y1 = mm(wall['end'][0], units), mm(wall['end'][1], units)
    dx, dy = x1 - x0, y1 - y0
    length = (dx * dx + dy * dy) ** 0.5
    if length <= 0:
        return {'x': x0, 'y': y0}
    t = max(0.0, min(distance, length)) / length
    return {'x': round(x0 + dx * t, 1), 'y': round(y0 + dy * t, 1)}


def polygon_centroid(points: list) -> dict:
    pts = [(float(p[0]), float(p[1])) for p in points if isinstance(p, (list, tuple)) and len(p) >= 2]
    if not pts:
        return {'x': 0.0, 'y': 0.0}
    area2 = 0.0
    cx = cy = 0.0
    n = len(pts)
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        cross = x0 * y1 - x1 * y0
        area2 += cross
        cx += (x0 + x1) * cross
        cy += (y0 + y1) * cross
    if abs(area2) < 1e-6:
        return {
            'x': round(sum(p[0] for p in pts) / n, 1),
            'y': round(sum(p[1] for p in pts) / n, 1)
        }
    return {'x': round(cx / (3.0 * area2), 1), 'y': round(cy / (3.0 * area2), 1)}


def build_level(plan: dict, level_index: int, name: str, elevation: float, level=None,
                default_units: str = 'mm') -> dict:
    units = plan.get('units') or default_units
    height = level_height(plan, units)
    walls_out: list[dict] = []
    openings_out: list[dict] = []
    columns_out: list[dict] = []
    rooms_out: list[dict] = []

    wall_lookup = {}
    for i, wall in enumerate(plan.get('walls') or []):
        if not wall.get('start') or not wall.get('end'):
            continue
        wall_lookup[wall.get('id')] = i
        p0 = {'x': mm(wall['start'][0], units), 'y': mm(wall['start'][1], units)}
        p1 = {'x': mm(wall['end'][0], units), 'y': mm(wall['end'][1], units)}
        walls_out.append({
            'id': wall.get('id'),
            'level': level_index,
            'elevation': elevation,
            'category': 'OST_Walls',
            'p0': p0,
            'p1': p1,
            'thickness': mm(wall['thickness'], units) if wall.get('thickness') else _default_thickness_mm(),
            'height': mm(wall['height'], units) if wall.get('height') else height,
            'baseOffset': 0
        })

    for opening in plan.get('openings') or []:
        wall = next(
            (w for w in plan.get('walls') or [] if w.get('id') == opening.get('wall')),
            None
        )
        if wall is None:
            continue
        offset = mm(opening.get('offset') or 0, units)
        width = mm(opening.get('width') or 0, units)
        center = wall_point(wall, offset + width / 2.0, units)
        kind = 'window' if opening.get('type') == 'window' else (
            'passage' if opening.get('type') == 'passage' else 'door'
        )
        sill = 0.0 if kind == 'door' else mm(opening.get('sill') or 0, units)
        openings_out.append({
            'id': opening.get('id'),
            'wallId': opening.get('wall'),
            'level': level_index,
            'elevation': elevation,
            'kind': kind,
            'wallIndex': wall_lookup.get(opening.get('wall'), -1),
            'center': center,
            'width': width,
            'height': mm(opening.get('height') or 0, units),
            'sill': sill,
            'code': opening.get('code') or '',
            'style': opening.get('style') or ''
        })

    for column in plan.get('columns') or []:
        if not column.get('center'):
            continue
        columns_out.append({
            'id': column.get('id'),
            'level': level_index,
            'elevation': elevation,
            'center': {
                'x': mm(column['center'][0], units),
                'y': mm(column['center'][1], units)
            },
            'width': mm(column['width'], units) if column.get('width') else _default_column_mm(),
            'depth': mm(column['depth'], units) if column.get('depth') else _default_column_mm(),
            'height': mm(column['height'], units) if column.get('height') else height
        })

    for room in plan.get('rooms') or []:
        polygon = room.get('polygon') or []
        if len(polygon) < 3:
            continue
        rooms_out.append({
            'level': level_index,
            'elevation': elevation,
            'name': room.get('name') or '',
            'number': room.get('id') or '',
            'area_m2': float(room.get('area_m2') or 0),
            'location': polygon_centroid(polygon)
        })

    return {
        'level': {'name': name, 'elevation': elevation, 'sourceLevel': level if level is not None else level_index},
        'walls': walls_out,
        'openings': openings_out,
        'columns': columns_out,
        'rooms': rooms_out,
        'bounds': plan.get('bounds') or {},
        'floor_polygons': plan.get('floor_polygons') or [],
        'floor_outline': plan.get('floor_outline') or []
    }


def floor_rect(bounds: dict, units: str, outline: list | None = None) -> list[dict]:
    # 优先用前置展开层给出的真实外轮廓；没有才退回 bounds 外包矩形。
    if outline and len(outline) >= 3:
        scale = {'m': 1000.0, 'cm': 10.0}.get((units or 'mm').lower(), 1.0)
        return [{'x': round(p[0] * scale, 1), 'y': round(p[1] * scale, 1)} for p in outline]
    x0 = mm(bounds.get('min_x') or 0, units)
    y0 = mm(bounds.get('min_y') or 0, units)
    width = mm(bounds.get('width') or 0, units)
    depth = mm(bounds.get('depth') or 0, units)
    if width <= 0 or depth <= 0:
        return []
    return [
        {'x': x0, 'y': y0},
        {'x': x0 + width, 'y': y0},
        {'x': x0 + width, 'y': y0 + depth},
        {'x': x0, 'y': y0 + depth}
    ]


def build(input_path: Path, level_name: str | None, level_elevation: float | None, with_floor: bool) -> dict:
    data = normalize_plan(json.loads(input_path.read_text(encoding='utf-8')))
    schema = data.get('schema') or ''
    units = data.get('units') or 'mm'

    levels: list[dict] = []
    walls: list[dict] = []
    openings: list[dict] = []
    columns: list[dict] = []
    rooms: list[dict] = []
    floors: list[dict] = []
    plan_bounds: dict[str, dict] = {}
    assumptions: list[str] = []

    if 'floors' in data and isinstance(data['floors'], list):
        # building.json：每层自带 plan 与标高
        for index, floor in enumerate(data['floors']):
            plan = floor.get('plan')
            if not isinstance(plan, dict):
                continue
            # 标高也要换算：units='m' 时二层 2.8 必须是 2800mm，不能当 2.8mm
            elevation = mm(floor.get('elevation') or 0, plan.get('units') or units)
            name = floor.get('name') or f'Level {floor.get("level", index + 1)}'
            part = build_level(plan, len(levels), name, elevation, floor.get('level'), units)
            levels.append(part['level'])
            walls.extend(part['walls'])
            openings.extend(part['openings'])
            columns.extend(part['columns'])
            rooms.extend(part['rooms'])
            # 楼板按 floor_polygons 环列表逐块建：两间房隔内墙是两块板，不能只取第一环
            for pi, poly in enumerate(plan.get('floor_polygons') or []):
                boundary = floor_rect(part['bounds'], plan.get('units') or units, poly)
                if with_floor and boundary:
                    floors.append({'level': len(levels) - 1, 'elevation': elevation,
                                   'boundaryPoints': boundary, 'id': f'FLOOR_{floor.get("level", index + 1)}_{pi + 1}'})
            plan_bounds.setdefault(str(floor.get('level', index + 1)), {
            'min_x': mm((part['bounds'] or {}).get('min_x') or 0, plan.get('units') or units),
            'min_y': mm((part['bounds'] or {}).get('min_y') or 0, plan.get('units') or units),
            'width': mm((part['bounds'] or {}).get('width') or 0, plan.get('units') or units),
            'depth': mm((part['bounds'] or {}).get('depth') or 0, plan.get('units') or units),
        })
    else:
        elevation = float(level_elevation or 0)
        name = level_name or 'Level 1'
        part = build_level(data, 0, name, elevation, data.get('level'), units)
        levels.append(part['level'])
        walls.extend(part['walls'])
        openings.extend(part['openings'])
        columns.extend(part['columns'])
        rooms.extend(part['rooms'])
        for pi, poly in enumerate(part.get('floor_polygons') or []):
            boundary = floor_rect(part['bounds'], units, poly)
            if with_floor and boundary:
                floors.append({'level': 0, 'elevation': elevation,
                               'boundaryPoints': boundary, 'id': f'FLOOR_{data.get("level", 1)}_{pi + 1}'})
        plan_bounds[str(data.get('level', 1))] = {
            'min_x': mm((part['bounds'] or {}).get('min_x') or 0, units),
            'min_y': mm((part['bounds'] or {}).get('min_y') or 0, units),
            'width': mm((part['bounds'] or {}).get('width') or 0, units),
            'depth': mm((part['bounds'] or {}).get('depth') or 0, units),
        }

    if floors:
        assumptions.append('楼板边界取前置展开层给出的房间外轮廓包络；带凹口或弧形轮廓需在 Revit 里细化。')
    assumptions.append('门窗按清单给出的中心点、宽高放置，具体族类型（typeId）由智能体从 get_available_family_types 里按宽高挑选。')
    assumptions.append('墙按中心线建，厚度取 plan.json；与 Revit 墙类型的实际厚度不一致时，以类型厚度为准并回写说明。')
    if data.get('warnings'):
        assumptions.extend(f'原图纸警告：{w}' for w in data['warnings'][:5])

    return {
        'schema': SCHEMA_OUT,
        'units': 'mm',
        'source': str(input_path),
        'sourceSchema': schema,
        'levels': levels,
        'walls': walls,
        'openings': openings,
        'columns': columns,
        'floors': floors,
        'rooms': rooms,
        'sourceBounds': plan_bounds or {str(data.get('level', 1)): {
            'min_x': mm((data.get('bounds') or {}).get('min_x') or 0, units),
            'min_y': mm((data.get('bounds') or {}).get('min_y') or 0, units),
            'width': mm((data.get('bounds') or {}).get('width') or 0, units),
            'depth': mm((data.get('bounds') or {}).get('depth') or 0, units),
        } if data.get('bounds') else {}},
        'sourceLevels': [lv.get('sourceLevel', i) for i, lv in enumerate(levels)],
        'summary': {
            'levels': len(levels),
            'walls': len(walls),
            'openings': len(openings),
            'columns': len(columns),
            'floors': len(floors),
            'rooms': len(rooms)
        },
        'assumptions': assumptions
    }


def measure(out_path: Path, plan_path: Path | None = None) -> dict:
    """从 revit-plan 指令清单回读成 plan_verify.py 能吃的 measure.json。

    注意：当前回读的是指令清单本身（理论实测值），只闭环「指令自洽」，
    尚未连接 Revit API 做真机回读；真机回读按同一字段填 measure.json 即可。
    """
    instructions = json.loads(Path(out_path).read_text(encoding='utf-8'))
    result = {'status': 'ok'}

    def collect(level_index: int):
        walls = [{'id': w.get('id') or f'W{i}', 'length': round(math.dist((w['p0']['x'], w['p0']['y']), (w['p1']['x'], w['p1']['y'])), 1),
                  'thickness': w['thickness'], 'height': w['height']}
                 for i, w in enumerate(w for w in instructions['walls'] if w['level'] == level_index)]
        openings = [{'id': o.get('id') or f'O{i}', 'wall': o.get('wallId'), 'width': o['width'],
                     'sill': o['sill'], 'height': o['height']}
                    for i, o in enumerate(o for o in instructions['openings'] if o['level'] == level_index)]
        columns = [{'id': c.get('id') or f'C{i}', 'width': c['width'], 'depth': c['depth'], 'height': c['height']}
                   for i, c in enumerate(c for c in instructions['columns'] if c['level'] == level_index)]
        rooms = [{'id': r.get('number') or f'R{i}', 'name': r.get('name') or '', 'area_m2': r.get('area_m2') or 0}
                 for i, r in enumerate(r for r in instructions['rooms'] if r['level'] == level_index)]
        return {'level': level_index, 'walls': walls, 'openings': openings, 'columns': columns, 'rooms': rooms}

    source_levels = instructions.get('sourceLevels') or list(range(len(instructions.get('levels') or [])))
    if len(instructions.get('levels') or []) > 1:
        result['floors'] = [
            {**collect(i), 'level': source_levels[i]}
            for i in range(len(instructions['levels']))
        ]
        bounds = instructions.get('sourceBounds') or {}
        for floor in result['floors']:
            floor['bounds_mm'] = bounds.get(str(floor['level']))
    else:
        result.update(collect(0))
        result['level'] = source_levels[0] if source_levels else 1
        single_bounds = instructions.get('sourceBounds') or {}
        if isinstance(single_bounds, dict) and len(single_bounds) == 1 and next(iter(single_bounds.values()), {}).get('width') is not None:
            single_bounds = next(iter(single_bounds.values()))
        result['bounds_mm'] = single_bounds or None
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description='plan.json / building.json → Revit MCP 建模指令清单')
    parser.add_argument('--input', '-i', required=True, help='xxx.plan.json 或 xxx.building.json')
    parser.add_argument('--out', '-o', default='revit-plan.json', help='输出文件')
    parser.add_argument('--level-name', help='单层平面时的标高名（默认 Level 1）')
    parser.add_argument('--level-elevation', type=float, help='单层平面时的标高（mm，默认 0）')
    parser.add_argument('--no-floor', action='store_true', help='不生成楼板边界')
    parser.add_argument('--check', action='store_true', help='只校验并打印摘要，不写文件')
    args = parser.parse_args()

    path = Path(args.input)
    if not path.exists():
        print(f'找不到输入文件：{path}', file=sys.stderr)
        return 2
    try:
        result = build(path, args.level_name, args.level_elevation, not args.no_floor)
    except json.JSONDecodeError as exc:
        print(f'输入不是合法 JSON：{exc}', file=sys.stderr)
        return 2

    summary = result['summary']
    if summary['walls'] == 0:
        print('输入里没有可建的墙，检查是不是把 building.json 当 plan.json 传了。', file=sys.stderr)
        return 1

    print(
        f"标高 {summary['levels']}，墙 {summary['walls']}，洞口 {summary['openings']}，"
        f"柱 {summary['columns']}，楼板 {summary['floors']}，房间 {summary['rooms']}"
    )
    if args.check:
        return 0

    out = Path(args.out)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'已写入：{out.resolve()}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
