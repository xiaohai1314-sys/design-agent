#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Blender 尺寸断言（建模真实度第 1 项）：把任务给定的关键硬数与模型实测比对。

由智能体通过 blender__execute_blender_code 执行：

    import runpy
    result = runpy.run_path(
        r"<技能目录>/scripts/dimension_assert.py",
        init_globals={
            "EXPECTATIONS": [
                {"id": "storey_h", "label": "层高", "expected_mm": 3000,
                 "source": {"kind": "object_dim", "object": "墙体_南侧_01", "axis": "z"}},
                {"id": "win_s2_top", "label": "南窗窗顶标高", "expected_mm": 2700,
                 "source": {"kind": "object_top_z", "object": "窗_南_02"}},
            ],
            "OUT_JSON": r"<工作区>/renders/qa/dimension_assert.json",
        },
    )

source.kind 支持：
- object_dim：某物体包围盒在 axis(x/y/z) 上的尺寸（世界坐标，毫米；X/Y 水平、Z 竖直，与 SketchUp/Revit 一致）
- object_pos：某物体原点在 axis 上的坐标（毫米，测洞口位置类）
- object_top_z：某物体包围盒顶面 Z（毫米，测窗顶/梁底标高类）
- distance：两点（毫米数组 a/b）之间的距离
- edge_length：按物体名 + edge_index 取真实边长（场景米 → 毫米；斜墙用）
- object_distance：两个具名物体原点之间的真实欧氏距离（source.to 指定第二个物体）

数据源唯一（精度三缺口第 1 项）：EXPECTATIONS 也可以直接给尺寸数据文件
（dimension_source.json 的路径，或读出的 dict）——期望由同目录
dimension_source.py 从关键尺寸表生成，不再单独维护一份期望表。

比对语义与运行时 src/runtime/tools/modelingAcceptance.ts 的 checkDimensions
完全一致：|实测-期望| <= 容差（缺省 10mm）为 pass，超差 fail，没测到 missing；
missing 不算通过。纯比对函数 compare_dimensions 不依赖 bpy，可独立单测。
"""
from __future__ import annotations

import json
import os

DEFAULT_TOLERANCE_MM = 10.0

EXPECTATIONS = globals().get('EXPECTATIONS') or []
OUT_JSON = globals().get('OUT_JSON') or os.environ.get('DIM_ASSERT_OUT', '')


def compare_dimensions(measured: dict, expectations: list, default_tolerance_mm: float = DEFAULT_TOLERANCE_MM) -> list:
    """纯比对（不依赖 bpy）：measured 为 {id: 毫米值}，返回逐项结果列表。"""
    results = []
    for exp in expectations:
        tol = exp.get('tolerance_mm')
        tol = float(tol) if tol is not None else float(default_tolerance_mm)
        expected = float(exp['expected_mm'])
        raw = measured.get(exp['id'])
        if raw is None:
            results.append({
                'id': exp['id'], 'label': exp.get('label', exp['id']),
                'expected_mm': expected, 'measured_mm': None,
                'deviation_mm': None, 'tolerance_mm': tol, 'status': 'missing',
            })
            continue
        deviation = round(float(raw) - expected, 1)
        results.append({
            'id': exp['id'], 'label': exp.get('label', exp['id']),
            'expected_mm': expected, 'measured_mm': float(raw),
            'deviation_mm': deviation, 'tolerance_mm': tol,
            'status': 'pass' if abs(deviation) <= tol else 'fail',
        })
    return results


def assert_passed(results: list) -> bool:
    return bool(results) and all(r['status'] == 'pass' for r in results)


def _measure_scene(expectations: list) -> dict:
    """在 Blender 里按 source 规格实测（单位换算：场景 1 单位 = 1 米 → ×1000 为毫米）。"""
    import bpy  # 延迟导入，纯比对函数不需要 bpy

    measured = {}
    for exp in expectations:
        src = exp.get('source') or {}
        kind = src.get('kind')
        try:
            if kind in ('object_dim', 'object_pos', 'object_top_z', 'object_distance'):
                # object_dim 返回局部轴向尺寸：前提是未把旋转烘焙进网格（不要用 apply rotation）。
                # 一旦烘焙，局部轴与世界轴重合，斜墙会退化成 AABB —— 此时请用 edge_length。
                obj = bpy.data.objects.get(src.get('object', ''))
                if obj is None:
                    continue
                axis = {'x': 0, 'y': 1, 'z': 2}.get(src.get('axis', 'z'), 2)
                if kind == 'object_dim':
                    measured[exp['id']] = float(obj.dimensions[axis]) * 1000.0
                elif kind == 'object_pos':
                    measured[exp['id']] = float(obj.matrix_world.translation[axis]) * 1000.0
                elif kind == 'object_top_z':  # 世界包围盒顶面
                    corners_z = [
                        (obj.matrix_world @ __import__('mathutils').Vector(corner)).z
                        for corner in obj.bound_box
                    ]
                    measured[exp['id']] = max(corners_z) * 1000.0
                else:  # object_distance：两个具名物体原点的真实欧氏距离
                    other = bpy.data.objects.get(src.get('to', ''))
                    if other is None:
                        continue
                    a = obj.matrix_world.translation
                    b = other.matrix_world.translation
                    measured[exp['id']] = float((b - a).length) * 1000.0
            elif kind in ('distance', 'edge_length'):
                import mathutils
                if kind == 'distance':
                    a = mathutils.Vector(src['a'])
                    b = mathutils.Vector(src['b'])
                    measured[exp['id']] = float((b - a).length)  # a/b 本身就是毫米口径
                else:  # edge_length：按物体名 + 边索引取真实边长（场景米 → 毫米）
                    obj = bpy.data.objects.get(src.get('object', ''))
                    if obj is None or obj.type != 'MESH':
                        continue
                    idx = int(src.get('edge_index', 0))
                    edge = obj.data.edges[idx]
                    p0, p1 = (obj.matrix_world @ obj.data.vertices[i].co for i in edge.vertices)
                    measured[exp['id']] = float((p1 - p0).length) * 1000.0
        except Exception:
            continue  # 测不到就留 missing，断言会如实报缺测，不伪造数值
    return measured


def _expectations_from_source(loaded: dict) -> list:
    """尺寸数据文件（dict）→ 断言期望：转换逻辑在同目录 dimension_source.py。"""
    import importlib.util

    here = os.path.dirname(os.path.abspath(__file__)) if '__file__' in globals() else os.getcwd()
    path = os.path.join(here, 'dimension_source.py')
    spec = importlib.util.spec_from_file_location('dimension_source', path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    errors = mod.validate_dimension_source(loaded)
    if errors:
        raise ValueError('尺寸数据文件校验失败：' + '；'.join(errors))
    return mod.expectations_for_assert(loaded)


def main() -> dict:
    expectations = EXPECTATIONS
    if isinstance(expectations, str) and expectations:
        with open(expectations, 'r', encoding='utf-8') as fh:
            expectations = json.load(fh)
    if isinstance(expectations, dict):
        # 给的是尺寸数据文件：期望只从它生成（数据源唯一）
        expectations = _expectations_from_source(expectations)
    measured = _measure_scene(expectations)
    results = compare_dimensions(measured, expectations)
    report = {
        'schema': 'design-agent/dimension-assert@1',
        'passed': assert_passed(results),
        'results': results,
    }
    if OUT_JSON:
        out_dir = os.path.dirname(os.path.abspath(OUT_JSON))
        os.makedirs(out_dir, exist_ok=True)
        with open(OUT_JSON, 'w', encoding='utf-8') as fh:
            json.dump(report, fh, ensure_ascii=False, indent=2)
    return report


# 与 plan_to_blender.py 同口径：命令行直跑，或 runpy 注入了 EXPECTATIONS 时执行；
# 被单测 import 时不触发实测。
if __name__ == '__main__' or globals().get('EXPECTATIONS'):
    print(json.dumps(main(), ensure_ascii=False))
