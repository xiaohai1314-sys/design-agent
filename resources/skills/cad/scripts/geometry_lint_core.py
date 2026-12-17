#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""geometry_lint 纯函数核心（P3-2 几何与空间碰撞体检）。

只管「合不合理」，与 dimension_assert 的「尺寸对不对」互补：
- 悬空（floating）：门/柱/家具/台阶的 min_z 必须落在所在层地坪 ±5mm；
  窗底与声明 sill 偏差 ≤5mm；
- 穿插（clash）：楼梯穿墙/顶穿楼板、柱侵入门窗洞口、家具穿墙等
  非法配对的 AABB 重叠体积（阈值以上报精确冲突对）；
- 拓扑（topology）：非流形边、零面积退化面、重复重合面（Z-fighting）；
- 法线（normal）：逐边校验相邻面遍历方向互逆（局部翻转面片），
  闭合壳再用带符号体积确认整体朝外——calc_volume>0 检不出局部翻转；
- 多层对齐（vertical）：上下层结构柱中心偏移 >20mm 告警、
  外墙轮廓重心偏移告警。

输入是宿主包装层（Blender bmesh / SketchUp API / 桩件）收集的毫米口径
简单记录，本模块不依赖任何宿主 API，可独立单测。
"""
from __future__ import annotations

import math
from itertools import combinations

GEOMETRY_LINT_SCHEMA = 'design-agent/geometry-lint@1'
SUPPORT_TOL_MM = 5.0
ALIGN_TOL_MM = 20.0
# AABB 重叠体积阈值：低于此值视为贴面/共边接触（布尔差集后公共面重叠正常）
MIN_CLASH_VOLUME_MM3 = 1.0
AREA_EPS_MM2 = 1e-6

# 缺省非法穿插配对：墙与墙在拐角相交是正常搭接，不在表里
DEFAULT_FORBIDDEN_PAIRS = frozenset({
    frozenset(('stair', 'wall')),
    frozenset(('stair', 'floor')),
    frozenset(('stair', 'column')),
    frozenset(('furniture', 'wall')),
    frozenset(('furniture', 'stair')),
    frozenset(('furniture', 'column')),
    frozenset(('column', 'opening')),
    frozenset(('column', 'window')),
    # 跨专业碰撞（P1-04）：梁与风管、管线与洞口
    frozenset(('beam', 'duct')),
    frozenset(('opening', 'pipe')),
})

# 必须落在楼层地坪上的构件类别
SUPPORTED_KINDS = ('door', 'column', 'furniture', 'step')


def aabb_overlap_volume(a: dict, b: dict) -> float:
    """两个 {min_x,min_y,min_z,max_x,max_y,max_z} 的重叠体积（mm³）。"""
    dx = min(a['max_x'], b['max_x']) - max(a['min_x'], b['min_x'])
    dy = min(a['max_y'], b['max_y']) - max(a['min_y'], b['min_y'])
    dz = min(a['max_z'], b['max_z']) - max(a['min_z'], b['min_z'])
    if dx <= 0 or dy <= 0 or dz <= 0:
        return 0.0
    return dx * dy * dz


def check_clash(objects: list, forbidden_pairs=DEFAULT_FORBIDDEN_PAIRS,
                min_volume_mm3: float = MIN_CLASH_VOLUME_MM3) -> list:
    """实体穿插：返回精确冲突对（含重叠体积 mm³ 与 m³）。"""
    issues = []
    for a, b in combinations(objects, 2):
        if frozenset((a.get('kind'), b.get('kind'))) not in forbidden_pairs:
            continue
        box_a, box_b = a.get('box'), b.get('box')
        if not box_a or not box_b:
            continue
        volume = aabb_overlap_volume(box_a, box_b)
        if volume > min_volume_mm3:
            overlap_box = {
                'min_x': max(box_a['min_x'], box_b['min_x']),
                'min_y': max(box_a['min_y'], box_b['min_y']),
                'min_z': max(box_a['min_z'], box_b['min_z']),
                'max_x': min(box_a['max_x'], box_b['max_x']),
                'max_y': min(box_a['max_y'], box_b['max_y']),
                'max_z': min(box_a['max_z'], box_b['max_z']),
            }
            center = (
                (overlap_box['min_x'] + overlap_box['max_x']) / 2.0,
                (overlap_box['min_y'] + overlap_box['max_y']) / 2.0,
                (overlap_box['min_z'] + overlap_box['max_z']) / 2.0,
            )
            level = a.get('level') or b.get('level') or '未标注楼层'
            if a.get('level') and b.get('level') and a.get('level') != b.get('level'):
                level = f"{a.get('level')}/{b.get('level')}"
            pair = '/'.join(sorted((a.get('kind'), b.get('kind'))))
            issues.append({
                'kind': 'clash',
                'severity': 'high',
                'a': a.get('id'), 'b': b.get('id'),
                'pair': pair,
                'level': level,
                'overlap_mm3': round(volume, 1),
                'overlap_m3': round(volume / 1e9, 4),
                'location': {
                    'x': round(center[0], 1),
                    'y': round(center[1], 1),
                    'z': round(center[2], 1),
                    'bbox': {key: round(value, 1) for key, value in overlap_box.items()},
                },
                'view': {
                    'level': level,
                    'center': [round(center[0], 1), round(center[1], 1), round(center[2], 1)],
                    'bounds': {key: round(value, 1) for key, value in overlap_box.items()},
                    'label': f"{level} {a.get('kind')} {a.get('id')} × {b.get('kind')} {b.get('id')} @ ({center[0]:.0f}, {center[1]:.0f}, {center[2]:.0f})",
                },
            })
    return issues


def check_support(objects: list, floors: list, tol_mm: float = SUPPORT_TOL_MM,
                  ground_z: float = 0.0) -> list:
    """悬空检测：门/柱/家具/台阶的 min_z 必须落在所在层地坪 ±tol_mm。

    floors: [{level, top_z}]（毫米）；objects 带 kind/level/min_z。
    没有任何楼层记录时跳过（宿主没给地坪数据不算悬空，避免误报）。
    """
    if not floors:
        return []
    tops = {}
    for f in floors:
        if f.get('top_z') is not None:
            tops[str(f.get('level'))] = float(f['top_z'])
    issues = []
    for obj in objects:
        if obj.get('kind') not in SUPPORTED_KINDS:
            continue
        min_z = obj.get('min_z')
        if min_z is None:
            continue
        level = str(obj.get('level')) if obj.get('level') is not None else None
        if level is not None and level in tops:
            delta = abs(float(min_z) - tops[level])
        else:
            # 层号缺失时按「落在任一地坪或地面」算支撑
            candidates = list(tops.values()) + [ground_z]
            delta = min(abs(float(min_z) - z) for z in candidates)
        if delta > tol_mm:
            issues.append({
                'kind': 'floating',
                'severity': 'high',
                'id': obj.get('id'),
                'obj_kind': obj.get('kind'),
                'min_z': float(min_z),
                'delta_mm': round(delta, 1),
                'tolerance_mm': tol_mm,
            })
    return issues


def check_window_sills(windows: list, tol_mm: float = SUPPORT_TOL_MM) -> list:
    """窗底核对：实测 sill（模型 min_z − 所在层地坪）与声明 sill 偏差 ≤tol_mm。

    windows: [{id, declared_sill_mm, measured_sill_mm}]（缺任一项跳过）。
    """
    issues = []
    for w in windows:
        declared = w.get('declared_sill_mm')
        measured = w.get('measured_sill_mm')
        if declared is None or measured is None:
            continue
        delta = abs(float(measured) - float(declared))
        if delta > tol_mm:
            issues.append({
                'kind': 'window_sill',
                'severity': 'medium',
                'id': w.get('id'),
                'declared_sill_mm': float(declared),
                'measured_sill_mm': float(measured),
                'delta_mm': round(delta, 1),
                'tolerance_mm': tol_mm,
            })
    return issues


def check_topology(meshes: list) -> list:
    """网格拓扑与法线体检。

    meshes: [{id, faces: [[v0,v1,...]], signed_volume: float|None}]
    - 零面积退化面、重复面（顶点集相同，Z-fighting 源头）；
    - 非流形边（>2 个面共用）；
    - 法线局部一致性：流形边两侧面沿该边遍历方向必须互逆；
    - 整体朝外：闭合壳带符号体积 <=0 判反转。
    """
    issues = []
    for mesh in meshes:
        mid = mesh.get('id')
        faces = mesh.get('faces') or []
        seen = {}
        for fi, face in enumerate(faces):
            vs = tuple(sorted(face))
            if len(vs) < 3:
                continue
            if vs in seen:
                issues.append({'kind': 'duplicate_face', 'severity': 'medium',
                               'id': mid, 'faces': [seen[vs], fi]})
            seen[vs] = fi
            # 零面积：固定锚点叉积向量和（相邻三点对折返的多边形会漏检，锚点法不漏）
            pts = mesh.get('points') or None
            if pts:
                p0 = pts[face[0]]
                sx = sy = sz = 0.0
                n = len(face)
                for i in range(1, n - 1):
                    p1, p2 = pts[face[i]], pts[face[i + 1]]
                    ux, uy, uz = (p1[j] - p0[j] for j in range(3))
                    vx, vy, vz = (p2[j] - p0[j] for j in range(3))
                    sx += uy * vz - uz * vy
                    sy += uz * vx - ux * vz
                    sz += ux * vy - uy * vx
                if 0.5 * math.sqrt(sx * sx + sy * sy + sz * sz) <= AREA_EPS_MM2:
                    issues.append({'kind': 'degenerate_face', 'severity': 'medium',
                                   'id': mid, 'face': fi})
        edge_faces = {}
        for fi, face in enumerate(faces):
            n = len(face)
            for i in range(n):
                key = (min(face[i], face[(i + 1) % n]), max(face[i], face[(i + 1) % n]))
                # 记录该面沿此边的方向：face[i]→face[i+1] 正向则 +1
                edge_faces.setdefault(key, []).append((fi, 1 if face[i] < face[(i + 1) % n] else -1))
        for (va, vb), entries in edge_faces.items():
            if len(entries) > 2:
                issues.append({'kind': 'non_manifold_edge', 'severity': 'medium',
                               'id': mid, 'edge': [va, vb], 'face_count': len(entries)})
                continue
            if len(entries) == 2 and entries[0][1] == entries[1][1]:
                # 相邻两面沿共享边同向遍历 → 局部法线翻转
                issues.append({'kind': 'flipped_normal', 'severity': 'high',
                               'id': mid, 'edge': [va, vb],
                               'faces': [entries[0][0], entries[1][0]]})
        volume = mesh.get('signed_volume')
        if volume is not None and float(volume) <= 0.0:
            issues.append({'kind': 'inverted_shell', 'severity': 'high',
                           'id': mid, 'signed_volume': round(float(volume), 3)})
    return issues


def check_vertical_alignment(levels: list, tol_mm: float = ALIGN_TOL_MM) -> list:
    """多层竖向对齐：相邻层结构柱中心偏移 >tol_mm、外轮廓重心偏移 >tol_mm 告警。

    levels: [{level, outline_centroid: [x, y], columns: {id: [x, y]}}]（毫米）。
    """
    issues = []
    for below, above in zip(levels, levels[1:]):
        pair = f"{below.get('level')}->{above.get('level')}"
        cb, ca = below.get('outline_centroid'), above.get('outline_centroid')
        if cb and ca:
            shift = math.hypot(ca[0] - cb[0], ca[1] - cb[1])
            if shift > tol_mm:
                issues.append({'kind': 'outline_shift', 'severity': 'medium',
                               'levels': pair, 'shift_mm': round(shift, 1),
                               'tolerance_mm': tol_mm})
        cols_b, cols_a = below.get('columns') or {}, above.get('columns') or {}
        for cid, pos in cols_a.items():
            base = cols_b.get(cid)
            if not base:
                continue
            offset = math.hypot(pos[0] - base[0], pos[1] - base[1])
            if offset > tol_mm:
                issues.append({'kind': 'column_offset', 'severity': 'medium',
                               'levels': pair, 'column': cid,
                               'offset_mm': round(offset, 1), 'tolerance_mm': tol_mm})
    return issues


def lint(solid_objects: list, floors: list = None, windows: list = None,
         meshes: list = None, levels: list = None,
         forbidden_pairs=DEFAULT_FORBIDDEN_PAIRS,
         support_tol_mm: float = SUPPORT_TOL_MM,
         align_tol_mm: float = ALIGN_TOL_MM) -> dict:
    """全量体检入口：汇总各类 issue，passed = 无 high 级问题。"""
    issues: list[dict] = []
    issues += check_clash(solid_objects or [], forbidden_pairs)
    issues += check_support(solid_objects or [], floors or [], support_tol_mm)
    issues += check_window_sills(windows or [])
    issues += check_topology(meshes or [])
    issues += check_vertical_alignment(levels or [], align_tol_mm)
    return {
        'schema': GEOMETRY_LINT_SCHEMA,
        'passed': not any(i['severity'] == 'high' for i in issues),
        'issue_count': len(issues),
        'high_count': sum(1 for i in issues if i['severity'] == 'high'),
        'issues': issues,
    }
