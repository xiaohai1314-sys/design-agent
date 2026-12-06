#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Blender 几何与空间碰撞体检（P3-2 geometry_lint）。

由智能体通过 blender__execute_blender_code 执行：

    import runpy
    runpy.run_path(
        r"<技能目录>/scripts/geometry_lint.py",
        init_globals={"OUT_JSON": r"<工作区>/renders/qa/geometry_lint.json",
                      "LEVEL_TOP_Z": {"1": 0.0, "2": 2.8}}
    )

四类体检（判据与共享核心 geometry_lint_core.py 一致）：
1. 悬空：门/柱/家具/台阶 min_z 与所在层地坪（LEVEL_TOP_Z 或地面 0）差 >5mm；
2. 穿插：楼梯×墙/楼板/柱、家具×墙、柱×窗 等非法配对的 AABB 重叠体积 >1mm³；
3. 拓扑/法线：bmesh 逐网格查零面积面、重复面、非流形边、相邻面沿共享边
   同向（局部翻转）、闭合壳带符号体积 ≤0（整体反转）；
4. 多层对齐：相邻层同 id 柱中心偏移 >20mm、外轮廓重心偏移 >20mm。

输出 plan_verify 之外的第三道体检报告；接入 modelingGate 后 geometry_lint
存在 high 级 issue 时禁止宣称交付。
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
from geometry_lint_core import lint  # noqa: E402

OUT_JSON = globals().get('OUT_JSON') or os.environ.get('GEOMETRY_LINT_OUT', '')
# {层号: 地坪顶面标高（场景米）}；未给的层按 0（地面）
LEVEL_TOP_Z = globals().get('LEVEL_TOP_Z') or {}

# Blender 场景 1 单位 = 1 米
MM_TO_M = 0.001

# da_kind → lint 类别；墙/楼板是穿插的「被撞方」，楼梯/家具/柱也参与悬空
KIND_MAP = {
    'door': 'door', 'window': 'window', 'column': 'column',
    'furniture': 'furniture', 'step': 'step', 'stair': 'stair',
    'wall': 'wall', 'floor': 'floor', 'room': None,
}


def _object_box_mm(obj) -> dict | None:
    """世界 AABB（毫米）；Empty 等无几何体对象返回 None。"""
    try:
        import mathutils
        corners = [obj.matrix_world @ mathutils.Vector(c) for c in obj.bound_box]
    except Exception:
        return None
    if not corners:
        return None
    xs = [c.x for c in corners]
    ys = [c.y for c in corners]
    zs = [c.z for c in corners]
    return {'min_x': min(xs) / MM_TO_M, 'min_y': min(ys) / MM_TO_M, 'min_z': min(zs) / MM_TO_M,
            'max_x': max(xs) / MM_TO_M, 'max_y': max(ys) / MM_TO_M, 'max_z': max(zs) / MM_TO_M}


def _mesh_record(obj) -> dict | None:
    """bmesh 拓扑记录（毫米）：faces/points/带符号体积。"""
    if obj.type != 'MESH':
        return None
    try:
        import bmesh
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        points = []
        index = {}
        for v in bm.verts:
            world = obj.matrix_world @ v.co
            index[v.index] = len(points)
            points.append((world.x / MM_TO_M, world.y / MM_TO_M, world.z / MM_TO_M))
        faces = [[index[v.index] for v in f.verts] for f in bm.faces if len(f.verts) >= 3]
        signed_volume = bm.calc_volume(signed=True)
        bm.free()
    except Exception:
        return None
    return {'id': obj.name, 'points': points, 'faces': faces, 'signed_volume': signed_volume}


def collect() -> dict:
    """场景 → lint 输入：构件记录、楼层地坪、网格拓扑、多层柱位。"""
    import bpy

    objects = []
    meshes = []
    column_positions: dict[str, dict[str, tuple[float, float]]] = {}
    outline_points: dict[str, list[tuple[float, float]]] = {}
    for obj in bpy.data.objects:
        kind = KIND_MAP.get(str(obj.get('da_kind') or ''), str(obj.get('da_kind') or ''))
        level = str(obj.get('da_level') or '')
        box = _object_box_mm(obj)
        record = _mesh_record(obj)
        if record:
            meshes.append(record)
        if kind is None or box is None:
            continue
        entry = {'id': obj.name, 'kind': kind, 'level': level, 'box': box,
                 'min_z': box['min_z']}
        objects.append(entry)
        if kind == 'column':
            cx = (box['min_x'] + box['max_x']) / 2.0
            cy = (box['min_y'] + box['max_y']) / 2.0
            da_id = str(obj.get('da_id') or obj.name)
            column_positions.setdefault(level, {})[da_id] = (cx, cy)
        if kind == 'wall':
            # 多层对齐用外墙轮廓：按层收集墙段角点
            outline_points.setdefault(level, []).extend([
                (box['min_x'], box['min_y']), (box['max_x'], box['max_y'])])

    floors = []
    for level, top_z in LEVEL_TOP_Z.items():
        floors.append({'level': level, 'top_z': float(top_z) / MM_TO_M})

    levels = []
    for level in sorted(set(column_positions) | set(outline_points)):
        pts = outline_points.get(level) or []
        centroid = None
        if pts:
            centroid = [sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)]
        levels.append({'level': level, 'outline_centroid': centroid,
                       'columns': column_positions.get(level) or {}})
    return {'objects': objects, 'floors': floors, 'meshes': meshes, 'levels': levels}


def run() -> dict:
    data = collect()
    report = lint(data['objects'], data['floors'], windows=None,
                  meshes=data['meshes'], levels=data['levels'])
    if OUT_JSON:
        out_dir = os.path.dirname(os.path.abspath(OUT_JSON))
        os.makedirs(out_dir, exist_ok=True)
        Path(OUT_JSON).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    return report


def main():
    print(json.dumps(run(), ensure_ascii=False))


if __name__ == '__main__':
    main()
