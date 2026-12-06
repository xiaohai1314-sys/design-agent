#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""三宿主（Blender / Rhino / Revit）共用的 plan 前置展开层。

SketchUp 的 plan_builder_floor.rb 在建墙前先把 curve 弧墙展开成弦段（同样步长、
同样 id 规则），三宿主必须在喂给各自 builder 前走同一套展开，否则同一个弧墙
在四软件里墙 id / 洞口宽度对不上，plan_verify.py 会报假差异。

本模块另外给出楼板真实外轮廓与楼梯洞：plan.json 的 rooms[].polygon 是房间净空，
外轮廓由 rooms 的有向并集近似（正交 L/U 平面足够；带弧墙时先用展开后的墙中心
包络补洞），column_cuts 保留为柱占位，stair_cuts 为上层楼板应挖的洞。
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

from plan_curve import expand_curved_walls  # noqa: E402
from plan_geom import bbox_of, polygon_area  # noqa: E402


def normalize_level(plan: dict, include_floors: bool = True, include_stairs: bool = True) -> dict:
    """展开弧墙、保留洞口与楼板外轮廓/扣洞，返回新 dict（不改入参）。"""
    walls, openings = expand_curved_walls(plan.get('walls') or [], plan.get('openings') or [])
    out = dict(plan)
    out['walls'] = walls
    out['openings'] = openings

    rooms = []
    for room in plan.get('rooms') or []:
        item = dict(room)
        cuts = []
        for cut in item.get('column_cuts') or []:
            cuts.append({'kind': 'column', 'polygon': [list(p) for p in cut['polygon']]})
        if include_stairs:
            for cut in item.get('stair_cuts') or []:
                cuts.append({'kind': 'stair', 'stair': cut.get('stair'), 'polygon': [list(p) for p in cut['polygon']]})
        item['floor_cuts'] = cuts
        rooms.append(item)
    out['rooms'] = rooms

    if include_floors:
        outlines = [r['polygon'] for r in rooms if isinstance(r.get('polygon'), list) and len(r['polygon']) >= 3 and r.get('type') != 'void']
        outlines = [p for p in outlines if abs(polygon_area(p)) > 1.0]
        if outlines:
            xs = [p[0] for poly in outlines for p in poly]
            ys = [p[1] for poly in outlines for p in poly]
            out['floor_outline'] = [[min(xs), min(ys)], [max(xs), min(ys)], [max(xs), max(ys)], [min(xs), max(ys)]]
        elif plan.get('bounds'):
            b = plan['bounds']
            out['floor_outline'] = [[0, 0], [float(b.get('width') or 0), 0],
                                    [float(b.get('width') or 0), float(b.get('depth') or 0)],
                                    [0, float(b.get('depth') or 0)]]
        else:
            out['floor_outline'] = []
    return out


def normalize_plan(data: dict, include_floors: bool = True, include_stairs: bool = True) -> dict:
    """building.json 逐层展开；plan.json 直接展开。只展开有 curve 的层。"""
    out = dict(data)
    if isinstance(data.get('floors'), list):
        out['floors'] = [
            dict(f, plan=normalize_level(f['plan'], include_floors, include_stairs)) if isinstance(f.get('plan'), dict) else f
            for f in data['floors']
        ]
    else:
        return normalize_level(data, include_floors, include_stairs)
    return out


def floor_holes(plan: dict, below_plan: dict | None = None, tol_mm: float = 500.0) -> list:
    """上层楼板要挖的洞：本层 stair_cuts（剔除下层没通上来的梯段）+ column_cuts。"""
    holes = []
    for room in plan.get('rooms') or []:
        for cut in room.get('floor_cuts') or []:
            if cut.get('kind') == 'column':
                holes.append(cut['polygon'])
            elif cut.get('kind') == 'stair' and below_plan:
                hole = next((s.get('hole') for s in below_plan.get('stairs') or [] if s.get('id') == cut.get('stair')), None)
                if hole:
                    c = (sum(p[0] for p in hole) / len(hole), sum(p[1] for p in hole) / len(hole))
                    below = [(sum(p[0] for p in r['polygon']) / len(r['polygon']),
                              sum(p[1] for p in r['polygon']) / len(r['polygon']))
                             for r in below_plan.get('rooms') or [] if r.get('type') == 'stair' and len(r.get('polygon') or []) >= 3]
                    if any(math.dist(c, b) <= tol_mm for b in below):
                        holes.append(cut['polygon'])
    return holes


def outline_bbox_mm(outline: list, units: str = 'mm') -> dict:
    """把展开后的外轮廓转成毫米 bounds（含 min 坐标，供 measure 回读）。"""
    if not outline or len(outline) < 3:
        return {}
    x0, y0, x1, y1 = bbox_of(outline)
    scale = {'m': 1000.0, 'cm': 10.0}.get((units or 'mm').lower(), 1.0)
    return {'min_x': x0 * scale, 'min_y': y0 * scale,
            'width': (x1 - x0) * scale, 'depth': (y1 - y0) * scale}
