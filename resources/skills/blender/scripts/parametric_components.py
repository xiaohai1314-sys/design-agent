#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Blender 参数化组件构建器（建模真实度第 2 项）。

由智能体通过 blender__execute_blender_code 执行：

    import runpy
    runpy.run_path(
        r"<技能目录>/scripts/parametric_components.py",
        init_globals={
            "COMPONENT": "railing",               # door/window/stair/railing/curtain_wall
            "PARAMS": {"length": 4200, "height": 900},
            "NAME": "栏杆_阳台_01",                # 可选，缺省用组件名
            "ORIGIN": (0, 0, 0),                  # 可选，毫米，组件原点落位
        },
    )

几何数学在 components_layout.py（纯函数、可单测），本文件只负责把零件表
落成 Blender 物体：每个组件一个集合，零件按毫米建（场景单位米，内部 /1000）。
返回 JSON：{component, name, parts, bbox_mm, key_dims, snapped, params} ——
bbox 与 key_dims 可直接喂 dimension_assert.py 做断言（key_dims 是吸附后的值）；
snapped 是模数吸附的变更清单（原值→吸附值），必须如实转述，不许静默改数。
组件参数表见 SKILL.md「参数化组件库」。

数据源唯一（精度三缺口第 1 项）：可改用 SOURCE_FILE + SOURCE_NAME 从
尺寸数据文件（dimension_source.json）按条目名取参数，文件值原样使用、
不吸附（断言期望同出此文件，吸附会让断言永远不过）：

    runpy.run_path(..., init_globals={
        "SOURCE_FILE": r"<工作区>/<项目>/dimension_source.json",
        "SOURCE_NAME": "主楼梯",
    })
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys

COMPONENT = globals().get('COMPONENT') or os.environ.get('COMPONENT', '')
PARAMS = globals().get('PARAMS') or {}
NAME = globals().get('NAME') or ''
ORIGIN = globals().get('ORIGIN') or (0, 0, 0)
SOURCE_FILE = globals().get('SOURCE_FILE') or os.environ.get('SOURCE_FILE', '')
SOURCE_NAME = globals().get('SOURCE_NAME') or ''


def _load_layout():
    here = os.path.dirname(os.path.abspath(__file__)) if '__file__' in globals() else os.getcwd()
    path = os.path.join(here, 'components_layout.py')
    spec = importlib.util.spec_from_file_location('components_layout', path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _load_source():
    here = os.path.dirname(os.path.abspath(__file__)) if '__file__' in globals() else os.getcwd()
    path = os.path.join(here, 'dimension_source.py')
    spec = importlib.util.spec_from_file_location('dimension_source', path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _resolve_inputs(layout_mod):
    """定下本次构建的 (组件, 参数, 原点, 名称, 吸附变更清单)。

    - SOURCE_FILE + SOURCE_NAME：参数只从尺寸数据文件读（数据源唯一），
      文件值原样使用、不吸附；禁止 PARAMS 覆盖，临时试值走草稿模式且不可交付。
    - 直接 COMPONENT + PARAMS：现给的参数先过模数吸附（默认开，
      PARAMS['snap'] 可给 {'enabled': False} 关闭或 {'length': m, ...}
      覆盖各档模数），ORIGIN 一并吸附，变更逐项进返回的 snapped。
    """
    params = dict(PARAMS) if isinstance(PARAMS, dict) else {}
    origin = tuple(float(v) for v in ORIGIN)
    if SOURCE_FILE:
        if not SOURCE_NAME:
            raise RuntimeError('给了 SOURCE_FILE 时必须同时给 SOURCE_NAME（数据文件里的组件条目名）')
        entry = _load_source().component_params_from_file(SOURCE_FILE, SOURCE_NAME)
        if params:
            raise RuntimeError(
                'SOURCE_FILE + SOURCE_NAME 是严格数据源模式，禁止再用 PARAMS 覆盖；'
                '需要临时试值请改用 COMPONENT + PARAMS 草稿模式（不可交付）'
            )
        if entry.get('component') and COMPONENT and COMPONENT != entry['component']:
            raise RuntimeError(
                f"COMPONENT={COMPONENT!r} 与数据文件组件 {entry['component']!r} 不一致"
            )
        if entry.get('origin') is not None and origin == (0.0, 0.0, 0.0):
            origin = tuple(float(v) for v in entry['origin'])
        return COMPONENT or entry['component'], dict(entry['params']), origin, NAME or SOURCE_NAME, []

    snap_cfg = params.pop('snap', None)
    if not COMPONENT:
        raise RuntimeError('缺少 COMPONENT（或改用 SOURCE_FILE + SOURCE_NAME 从尺寸数据文件取参数）')
    params, changes = layout_mod.snap_params(
        COMPONENT, params, snap_cfg if isinstance(snap_cfg, dict) else None)
    enabled = not (snap_cfg is False
                   or (isinstance(snap_cfg, dict) and snap_cfg.get('enabled') is False))
    modulus = snap_cfg.get('length', 100.0) if isinstance(snap_cfg, dict) else 100.0
    snapped_origin = layout_mod.snap_point(origin, modulus, enabled)
    if snapped_origin != origin:
        changes = changes + [{'param': 'origin', 'kind': 'point',
                              'from': origin, 'to': snapped_origin,
                              'modulus': float(modulus)}]
        origin = snapped_origin
    return COMPONENT, params, origin, NAME or COMPONENT, changes


_LAYOUT_FUNCS = {
    'door': 'door_layout',
    'window': 'window_layout',
    'stair': 'stair_layout',
    'railing': 'railing_layout',
    'curtain_wall': 'curtain_wall_layout',
}

_MATERIALS = {
    '玻璃': (0.65, 0.8, 0.9, 0.35),
    '顶扶手': (0.45, 0.35, 0.25, 1.0),
    '门扇': (0.55, 0.4, 0.28, 1.0),
}


def _material_for(part_name: str):
    for key, color in _MATERIALS.items():
        if key in part_name:
            return color
    if '玻璃' in part_name:
        return _MATERIALS['玻璃']
    return (0.8, 0.8, 0.8, 1.0)


def build() -> dict:
    import bpy

    layout_mod = _load_layout()
    component, params, origin, comp_name, snap_changes = _resolve_inputs(layout_mod)
    func_name = _LAYOUT_FUNCS.get(component)
    if not func_name:
        raise RuntimeError(f'未知组件 COMPONENT={component!r}，可选：{sorted(_LAYOUT_FUNCS)}')
    layout = getattr(layout_mod, func_name)(**params)

    collection = bpy.data.collections.new(comp_name)
    bpy.context.scene.collection.children.link(collection)
    mats = {}

    def get_mat(color):
        key = str(color)
        if key not in mats:
            mat = bpy.data.materials.new(name=f'{comp_name}_mat_{len(mats)}')
            mat.use_nodes = True
            bsdf = mat.node_tree.nodes.get('Principled BSDF')
            if bsdf:
                bsdf.inputs['Base Color'].default_value = color
                if color[3] < 1.0:
                    bsdf.inputs['Alpha'].default_value = color[3]
                    try:
                        mat.surface_render_method = 'DITHERED'  # Blender 4.2+
                    except Exception:
                        try:
                            mat.blend_method = 'BLEND'  # 旧版本
                        except Exception:
                            pass
            mats[key] = mat
        return mats[key]

    ox, oy, oz = origin
    # 幕墙布局原点在左下角，其余在底部中心：统一把布局原点平移到 ORIGIN
    origin_note = layout['key_dims'].get('origin')
    x_shift = layout['bbox'][0] / 2 if origin_note == 'left-bottom' else 0.0

    for part in layout['parts']:
        sx, sy, sz = (v / 1000.0 for v in part['size'])
        cx, cy, cz = part['center']
        bpy.ops.mesh.primitive_cube_add(size=1)
        obj = bpy.context.active_object
        obj.name = f"{comp_name}_{part['name']}"
        obj.dimensions = (sx, sy, sz)
        obj.location = ((cx - x_shift + ox) / 1000.0, (cy + oy) / 1000.0, (cz + oz) / 1000.0)
        if part.get('rot'):
            obj.rotation_euler = part['rot']
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        mat = get_mat(_material_for(part['name']))
        if obj.data.materials:
            obj.data.materials[0] = mat
        else:
            obj.data.materials.append(mat)
        for coll in list(obj.users_collection):
            coll.objects.unlink(obj)
        collection.objects.link(obj)

    return {
        'component': component,
        'name': comp_name,
        'parts': len(layout['parts']),
        'bbox_mm': [round(v, 1) for v in layout['bbox']],
        'key_dims': layout['key_dims'],
        'snapped': snap_changes,
        'params': params,
    }


def main():
    if not COMPONENT and not SOURCE_FILE:
        raise RuntimeError('缺少 COMPONENT：用 runpy.run_path(..., init_globals={"COMPONENT": ...}) 传入，'
                           '或给 SOURCE_FILE + SOURCE_NAME 从尺寸数据文件取参数')
    result = build()
    print(json.dumps(result, ensure_ascii=False))
    return result


if __name__ == '__main__' or globals().get('COMPONENT') or globals().get('SOURCE_FILE'):
    main()
