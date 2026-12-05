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
返回 JSON：{component, name, parts, bbox_mm, key_dims} —— bbox 与 key_dims
可直接喂 dimension_assert.py 做断言。组件参数表见 SKILL.md「参数化组件库」。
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


def _load_layout():
    here = os.path.dirname(os.path.abspath(__file__)) if '__file__' in globals() else os.getcwd()
    path = os.path.join(here, 'components_layout.py')
    spec = importlib.util.spec_from_file_location('components_layout', path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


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
    func_name = _LAYOUT_FUNCS.get(COMPONENT)
    if not func_name:
        raise RuntimeError(f'未知组件 COMPONENT={COMPONENT!r}，可选：{sorted(_LAYOUT_FUNCS)}')
    layout = getattr(layout_mod, func_name)(**PARAMS)

    comp_name = NAME or COMPONENT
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

    ox, oy, oz = (float(v) for v in ORIGIN)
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
        'component': COMPONENT,
        'name': comp_name,
        'parts': len(layout['parts']),
        'bbox_mm': [round(v, 1) for v in layout['bbox']],
        'key_dims': layout['key_dims'],
    }


def main():
    if not COMPONENT:
        raise RuntimeError('缺少 COMPONENT：用 runpy.run_path(..., init_globals={"COMPONENT": ...}) 传入')
    result = build()
    print(json.dumps(result, ensure_ascii=False))
    return result


if __name__ == '__main__' or globals().get('COMPONENT'):
    main()
