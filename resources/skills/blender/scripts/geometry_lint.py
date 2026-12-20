#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Blender 几何与空间碰撞体检（P3-2 geometry_lint）。

由智能体通过 blender__execute_blender_code 执行：

    import runpy
    runpy.run_path(
        r"<技能目录>/scripts/geometry_lint.py",
        init_globals={"OUT_JSON": r"<工作区>/geometry/geometry_lint.json",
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
    # 跨专业碰撞（P1-04）：梁、风管、管线与洞口
    'beam': 'beam', 'duct': 'duct', 'pipe': 'pipe', 'opening': 'opening',
}

DISCIPLINE_BY_KIND = {
    'beam': 'structure', 'duct': 'hvac', 'pipe': 'plumbing', 'opening': 'architecture',
}
MEP_KINDS = frozenset(('beam', 'duct', 'pipe', 'opening'))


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
        signed_volume = None
        # 只有闭合流形壳才送带符号体积：玻璃/单面顶棚等开放网格 calc_volume
        # 会算出 <=0，全部误报成 inverted_shell。镜像（负缩放）物体的局部系
        # 体积符号也要乘 matrix_world.determinant() 的符号，否则法线翻里检不出。
        if faces and all(len(e.link_faces) == 2 for e in bm.edges):
            det = obj.matrix_world.determinant()
            signed_volume = bm.calc_volume(signed=True) * (1.0 if det >= 0 else -1.0)
        bm.free()
    except Exception:
        return None
    return {'id': obj.name, 'points': points, 'faces': faces, 'signed_volume': signed_volume}


def _floors_from_scene(objects: list) -> list:
    """未给 LEVEL_TOP_Z 时的地坪兜底：da_kind=floor 楼板的 max_z 即该层楼板顶标高。"""
    tops: dict[str, float] = {}
    for obj in objects:
        if str(obj.get('da_kind') or '') != 'floor':
            continue
        box = _object_box_mm(obj)
        if box is None:
            continue
        level = str(obj.get('da_level') or '')
        tops.setdefault(level, box['max_z'])
    return [{'level': level, 'top_z': top} for level, top in tops.items()]


def collect() -> dict:
    """场景 → lint 输入：构件记录、楼层地坪、网格拓扑、多层柱位、窗底核对。"""
    import bpy

    objects = []
    meshes = []
    windows = []
    column_positions: dict[str, dict[str, tuple[float, float]]] = {}
    outline_points: dict[str, list[tuple[float, float]]] = {}
    for obj in bpy.data.objects:
        kind = KIND_MAP.get(str(obj.get('da_kind') or ''), str(obj.get('da_kind') or ''))
        level = str(obj.get('da_level') or '')
        box = _object_box_mm(obj)
        record = _mesh_record(obj)
        if record:
            meshes.append(record)
        # 窗底核对：建模代理记录了声明 sill（da_open_sill_m，米），楼板顶即地坪。
        # 仅核对显式给了 sill 的窗（sill>0）：门落地 sill=0 时「min_z−地坪=0」
        # 恒成立没有信息量，逐层比对反而会把二层落地门误报成 delta=层高。
        declared_sill_mm = (float(obj.get('da_open_sill_m') or 0) / MM_TO_M
                            if str(obj.get('da_kind') or '') == 'opening' else None)
        if declared_sill_mm is not None and declared_sill_mm > 0.0:
            floor_top = LEVEL_TOP_Z.get(level)
            floor_top_mm = (float(floor_top) / MM_TO_M) if floor_top is not None else None
            if floor_top_mm is None:
                floor_box = next((_object_box_mm(o) for o in bpy.data.objects
                                  if str(o.get('da_kind') or '') == 'floor'
                                  and str(o.get('da_level') or '') == level), None)
                floor_top_mm = floor_box['max_z'] if floor_box else None
            if floor_top_mm is not None:
                # 洞口代理是无几何体 Empty（type='EMPTY'，bound_box 恒为原点）：
                # 实测窗台底 = 代理中心 z − 半高，即 sill 在场景里的真实落点；
                # 有实体盒（type='MESH' 等）时直接取世界 min_z。
                if obj.type == 'EMPTY':
                    center_z = float(obj.location.z or 0) / MM_TO_M
                    open_h = float(obj.get('da_open_height_m') or 0) / MM_TO_M
                    measured_sill_mm = center_z - open_h / 2.0 - floor_top_mm
                elif box is not None:
                    measured_sill_mm = box['min_z'] - floor_top_mm
                else:
                    continue
                windows.append({'id': str(obj.get('da_id') or obj.name),
                                'declared_sill_mm': declared_sill_mm,
                                'measured_sill_mm': measured_sill_mm})
        if kind is None or box is None:
            continue
        entry = {'id': obj.name, 'kind': kind, 'level': level, 'box': box,
                 'min_z': box['min_z'],
                 'discipline': str(obj.get('da_discipline') or DISCIPLINE_BY_KIND.get(kind, ''))}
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
    if not floors:
        # 未给 LEVEL_TOP_Z：用场景里的楼板顶面兜底，悬空检测不至于整层失效
        floors = _floors_from_scene(bpy.data.objects)

    levels = []
    # 层号按数值排序：字符串字典序会把 '1','2','10' 排成 1->10->2，多层对齐配错层
    def _level_sort_key(lv: str):
        try:
            return (0, float(lv))
        except ValueError:
            return (1, lv)
    for level in sorted(set(column_positions) | set(outline_points), key=_level_sort_key):
        pts = outline_points.get(level) or []
        centroid = None
        if pts:
            centroid = [sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)]
        levels.append({'level': level, 'outline_centroid': centroid,
                       'columns': column_positions.get(level) or {}})
    return {'objects': objects, 'floors': floors, 'meshes': meshes,
            'levels': levels, 'windows': windows}


def run() -> dict:
    data = collect()
    report = lint(data['objects'], data['floors'], windows=data.get('windows'),
                  meshes=data['meshes'], levels=data['levels'])
    # 含机电/结构专业构件时附带标准化构件清单，可直接交给 clash_check.py 做跨专业复检
    if any(obj.get('kind') in MEP_KINDS for obj in data['objects']):
        report['components'] = data['objects']
    if OUT_JSON:
        out_dir = os.path.dirname(os.path.abspath(OUT_JSON))
        os.makedirs(out_dir, exist_ok=True)
        Path(OUT_JSON).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    return report


def main():
    print(json.dumps(run(), ensure_ascii=False))


# runpy.run_path 下 __name__ 是 '<run_path>'，不会走 __main__ 分支；
# 与 plan_to_blender.py 同口径：命令行直跑，或 runpy 注入了 OUT_JSON / LEVEL_TOP_Z 时执行；
# 被单测 import 时不触发。
if __name__ == '__main__' or globals().get('OUT_JSON') or globals().get('LEVEL_TOP_Z'):
    main()
