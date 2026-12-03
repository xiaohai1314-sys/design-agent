#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""在当前 Blender 场景的相机视角下，输出结构锁定用的两张条件图。

由智能体通过 blender__execute_blender_code 执行：

    import runpy
    runpy.run_path(
        r"<技能目录>/scripts/render_conditions.py",
        init_globals={"OUT_DIR": r"<工作区>/renders", "NAME": "living_room"}
    )

产物：
    <OUT_DIR>/<NAME>_line.png    Freestyle 线稿（白底黑线，保留墙体/门窗/轮廓）
    <OUT_DIR>/<NAME>_depth.png   深度图（近黑远白，空间关系）

只读取并临时修改渲染设置，渲染完恢复原状；不改场景里的物体、材质和相机。
"""
from __future__ import annotations

import os

import bpy

OUT_DIR = globals().get('OUT_DIR') or os.environ.get('OUT_DIR', '')
NAME = globals().get('NAME') or os.environ.get('NAME', 'condition')

FREESTYLE_ENGINES = {'BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT', 'CYCLES'}


def _ensure_out_dir() -> str:
    if not OUT_DIR:
        raise RuntimeError('缺少 OUT_DIR：请传入工作区的 renders 目录')
    os.makedirs(OUT_DIR, exist_ok=True)
    return OUT_DIR


def _pick_engine(scene) -> None:
    if scene.render.engine in FREESTYLE_ENGINES:
        return
    available = {e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items}
    for candidate in ('BLENDER_EEVEE_NEXT', 'BLENDER_EEVEE', 'CYCLES'):
        if candidate in available:
            scene.render.engine = candidate
            return
    raise RuntimeError('当前 Blender 没有支持 Freestyle 的渲染引擎（EEVEE / Cycles）')


def _white_world(scene):
    old = scene.world
    world = bpy.data.worlds.new('DA_ConditionWorld')
    world.use_nodes = True
    bg = world.node_tree.nodes.get('Background')
    if bg:
        bg.inputs[0].default_value = (1.0, 1.0, 1.0, 1.0)
        bg.inputs[1].default_value = 1.0
    scene.world = world
    return old, world


def _render_line(scene, view_layer, path: str) -> None:
    fs = view_layer.freestyle_settings
    saved = [(ls, ls.show_render) for ls in fs.linesets]
    for ls, _ in saved:
        ls.show_render = False

    line_set = fs.linesets.new('DA_Condition')
    line_set.select_silhouette = True
    line_set.select_border = True
    line_set.select_crease = True
    line_set.select_contour = True
    line_set.select_external_contour = True
    line_set.select_material_boundary = True
    line_set.linestyle.color = (0.0, 0.0, 0.0)
    line_set.linestyle.thickness = 1.4

    scene.render.use_freestyle = True
    view_layer.use_freestyle = True
    scene.render.filepath = path
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.film_transparent = False

    bpy.ops.render.render(write_still=True)

    fs.linesets.remove(line_set)
    for ls, flag in saved:
        ls.show_render = flag


def _depth_link(scene):
    """把 Depth 通道接到合成输出，返回 restore 回调。"""
    scene.use_nodes = True
    tree = scene.node_tree
    comp = next((n for n in tree.nodes if n.type == 'COMPOSITE'), None)
    created_comp = False
    if comp is None:
        comp = tree.nodes.new('CompositorNodeComposite')
        created_comp = True

    previous = [(link.from_socket, link.to_socket) for link in tree.links if link.to_node == comp]

    render_layers = tree.nodes.new('CompositorNodeRLayers')
    depth_out = render_layers.outputs.get('Depth') or render_layers.outputs.get('Z')
    if depth_out is None:
        raise RuntimeError('当前渲染引擎没有 Depth 通道')

    map_range = tree.nodes.new('CompositorNodeMapRange')
    camera = scene.camera
    if camera is not None:
        map_range.inputs['From Min'].default_value = float(camera.data.clip_start)
        map_range.inputs['From Max'].default_value = float(camera.data.clip_end)

    tree.links.new(depth_out, map_range.inputs['Value'])
    tree.links.new(map_range.outputs['Value'], comp.inputs['Image'])

    def restore() -> None:
        for link in list(tree.links):
            if link.to_node == comp:
                tree.links.remove(link)
        for from_socket, to_socket in previous:
            tree.links.new(from_socket, to_socket)
        tree.nodes.remove(map_range)
        tree.nodes.remove(render_layers)
        if created_comp:
            tree.nodes.remove(comp)

    return restore


def main() -> None:
    scene = bpy.context.scene
    view_layer = bpy.context.view_layer
    if scene.camera is None:
        raise RuntimeError('场景没有相机：请先设置一个相机视角再出条件图')

    out_dir = _ensure_out_dir()
    line_path = os.path.join(out_dir, f'{NAME}_line.png')
    depth_path = os.path.join(out_dir, f'{NAME}_depth.png')

    saved = {
        'engine': scene.render.engine,
        'use_freestyle': scene.render.use_freestyle,
        'vl_freestyle': view_layer.use_freestyle,
        'filepath': scene.render.filepath,
        'format': scene.render.image_settings.file_format,
        'color_mode': scene.render.image_settings.color_mode,
        'film_transparent': scene.render.film_transparent,
        'use_pass_z': view_layer.use_pass_z,
        'use_nodes': scene.use_nodes,
        'world': scene.world,
    }
    old_world, temp_world = _white_world(scene)
    try:
        _pick_engine(scene)
        _render_line(scene, view_layer, line_path)

        view_layer.use_pass_z = True
        restore_depth = _depth_link(scene)
        try:
            scene.render.filepath = depth_path
            scene.render.image_settings.file_format = 'PNG'
            scene.render.image_settings.color_mode = 'RGB'
            bpy.ops.render.render(write_still=True)
        finally:
            restore_depth()
    finally:
        scene.render.engine = saved['engine']
        scene.render.use_freestyle = saved['use_freestyle']
        view_layer.use_freestyle = saved['vl_freestyle']
        scene.render.filepath = saved['filepath']
        scene.render.image_settings.file_format = saved['format']
        scene.render.image_settings.color_mode = saved['color_mode']
        scene.render.film_transparent = saved['film_transparent']
        view_layer.use_pass_z = saved['use_pass_z']
        scene.use_nodes = saved['use_nodes']
        scene.world = old_world
        if temp_world.users == 0:
            bpy.data.worlds.remove(temp_world)

    print(
        'CONDITIONS_OK '
        + str({'line': line_path, 'depth': depth_path, 'camera': scene.camera.name})
    )


main()
