#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""三宿主（Blender / Rhino / Revit）共用的 plan 前置展开层。

SketchUp 的 plan_builder_floor.rb 在建墙前先把 curve 弧墙展开成弦段（同样步长、
同样 id 规则），三宿主必须在喂给各自 builder 前走同一套展开，否则同一个弧墙
在四软件里墙 id / 洞口宽度对不上，plan_verify.py 会报假差异。

本模块另外给出楼板真实外轮廓与楼梯洞：rooms[].polygon 是房间净空，
floor_outline 优先取 plan.roof.outline（L/U 形原样保留），否则由 rooms 的有向
并集网格求出真实并集外轮廓（不是 AABB 外包矩形）；column_cuts 保留为柱占位，
stair_cuts 按 plan_verify.py 的 stairs_up 口径筛选上层楼板要挖的洞。
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

from plan_curve import expand_curved_walls  # noqa: E402
from plan_geom import bbox_of, polygon_area, point_in_polygon  # noqa: E402


def _union_outline(rooms: list) -> list:
    """房间净空多边形的并集外轮廓列表：正交网格采样后取全部边界环，L/U 和多连通块都不丢。"""
    polys = [r['polygon'] for r in rooms if isinstance(r.get('polygon'), list)
             and len(r['polygon']) >= 3 and r.get('type') != 'void' and abs(polygon_area(r['polygon'])) > 1.0]
    if not polys:
        return []
    all_points = [p for poly in polys for p in poly]
    xs = sorted({round(float(p[0]), 4) for p in all_points})
    ys = sorted({round(float(p[1]), 4) for p in all_points})
    if len(xs) < 2 or len(ys) < 2:
        return []
    centers = [(xs[i] + xs[i + 1]) / 2.0 for i in range(len(xs) - 1)]
    mid_ys = [(ys[j] + ys[j + 1]) / 2.0 for j in range(len(ys) - 1)]
    filled = [[any(point_in_polygon((x, y), poly) for poly in polys) for x in centers] for y in mid_ys]
    edges = []
    for j, y in enumerate(mid_ys):
        for i, x in enumerate(centers):
            if not filled[j][i]:
                continue
            if j == 0 or not filled[j - 1][i]:
                edges.append((xs[i], ys[j], xs[i + 1], ys[j]))
            if j == len(mid_ys) - 1 or not filled[j + 1][i]:
                edges.append((xs[i], ys[j + 1], xs[i + 1], ys[j + 1]))
            if i == 0 or not filled[j][i - 1]:
                edges.append((xs[i], ys[j], xs[i], ys[j + 1]))
            if i == len(centers) - 1 or not filled[j][i + 1]:
                edges.append((xs[i + 1], ys[j], xs[i + 1], ys[j + 1]))
    # 相邻边首尾串成环：正交轮廓上每个顶点出度 2，沿边走到起点即可
    rings = []
    remaining = edges[:]
    while remaining:
        start = (remaining[0][0], remaining[0][1])
        ring = [start]
        current = start
        while True:
            nxt = next(((x1, y1) if (x0, y0) == current else (x0, y0)
                        for x0, y0, x1, y1 in remaining
                        if (x0, y0) == current or (x1, y1) == current), None)
            if nxt is None:
                break
            for idx, (x0, y0, x1, y1) in enumerate(remaining):
                if (x0, y0) == current or (x1, y1) == current:
                    remaining.pop(idx)
                    break
            ring.append(nxt)
            current = nxt
            if current == start:
                break
        if len(ring) >= 4 and ring[-1] == start:
            ring.pop()
        if len(ring) >= 3:
            rings.append([[x, y] for x, y in ring])
    return rings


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
        roof = plan.get('roof') or {}
        roof_ring = [list(p)[:2] for p in roof.get('outline') or [] if len(p) >= 2]
        polygons = [roof_ring] if len(roof_ring) >= 3 else _union_outline(rooms)
        if not polygons and plan.get('bounds'):
            b = plan['bounds']
            x0 = float(b.get('min_x') or 0)
            y0 = float(b.get('min_y') or 0)
            w, d = float(b.get('width') or 0), float(b.get('depth') or 0)
            polygons = [[[x0, y0], [x0 + w, y0], [x0 + w, y0 + d], [x0, y0 + d]]]
        # 契约：floor_polygons 恒为环列表 list[list[point]]（多连通块/roof 环都装在列表里），
        # floor_outline 恒为单个 2D 环 list[point]（兼容只吃单环的旧调用方）。两者维度绝不能混。
        out['floor_polygons'] = polygons
        out['floor_outline'] = list(polygons[0]) if polygons else []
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


def stairs_up(plan: dict, above_plan: dict | None) -> list:
    """与 plan_verify.stairs_up 同口径：本层楼梯洞落在上层外轮廓里才算通上来。"""
    if not above_plan:
        return []
    stairs = plan.get('stairs') or []
    polygons = (above_plan.get('floor_polygons') or [])
    if polygons:
        return [s for s in stairs if s.get('hole')
                and any(point_in_polygon(_centroid(s['hole']), poly) for poly in polygons)]
    return stairs


def _centroid(poly):
    return (sum(p[0] for p in poly) / len(poly), sum(p[1] for p in poly) / len(poly))


def floor_holes(plan: dict, below_plan: dict | None = None, tol_mm: float = 500.0) -> list:
    """上层楼板要挖的洞：本层 stair_cuts（按 plan_verify 口径核对下层通上来的梯段）+ column_cuts。"""
    holes = []
    # 本层楼梯从这里通到上层：核对它是否落在 upper 的轮廓里（plan_verify 的 below_holes）
    above_holes = []
    if below_plan:
        above_holes = [_centroid(s['hole']) for s in stairs_up(below_plan, plan) if s.get('hole')]
    for room in plan.get('rooms') or []:
        for cut in room.get('floor_cuts') or []:
            if cut.get('kind') == 'column':
                holes.append(cut['polygon'])
            elif cut.get('kind') == 'stair' and above_holes:
                # plan_verify 口径：本层 stair_cuts 的洞口中心与下层通上来的楼梯洞
                # 500mm 内即算连通；跨层楼梯 id 未必同名，不能按 id 比对。
                if any(math.dist(_centroid(cut['polygon']), b) <= tol_mm for b in above_holes):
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
