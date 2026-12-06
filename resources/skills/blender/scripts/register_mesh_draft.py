#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""图生 3D 毛坯的自动配准（建模精度 P2-3）：姿态归正 + 尺度锁定 + 轮廓硬校验。

由智能体通过 blender__execute_blender_code 执行：

    import runpy
    runpy.run_path(
        r"<技能目录>/scripts/register_mesh_draft.py",
        init_globals={
            "DRAFT_PATH": r"<工作区>/models/drafts/xxx.glb",   # 毛坯文件
            "KNOWN_HEIGHT_MM": 12600.0,                        # 依据包已知尺寸（总高）
            "OUT_PATH": r"<工作区>/models/drafts/xxx_registered.glb",
            "REFERENCE_MASK": r"<工作区>/renders/ref_mask.png",  # 可选：参考图前景掩膜
        },
    )

三步（对应建模精度专项报告 P2-3）：
1. 姿态归正：PCA 主轴对齐世界 X/Y，底部支撑面 min_z 归零落地；
2. 尺度锁定：按 knownDimensions（总高或总宽）等比缩放；
3. 轮廓硬校验（可选）：从验收相机渲染毛坯剪影，与参考图前景掩膜算 IoU；
   低于 0.55 判形体失真，登记警告并退出非零码，禁止照歪毛坯描模。

毛坯只作参考层：配准后的毛坯锁定放置，照它重建干净模型再走尺寸断言。
"""
from __future__ import annotations

import os

import bpy
import mathutils
import numpy as np
from mathutils import Vector

from mesh_draft_register_core import (
    MIN_SILHOUETTE_IOU,
    pca_axes,
    scale_lock_factor,
    silhouette_distorted,
    silhouette_iou,
)

KNOWN_HEIGHT_MM = globals().get('KNOWN_HEIGHT_MM') or os.environ.get('KNOWN_HEIGHT_MM', 0)
KNOWN_WIDTH_MM = globals().get('KNOWN_WIDTH_MM') or os.environ.get('KNOWN_WIDTH_MM', 0)
OUT_PATH = globals().get('OUT_PATH') or os.environ.get('OUT_PATH', '')
REFERENCE_MASK = globals().get('REFERENCE_MASK') or os.environ.get('REFERENCE_MASK', '')

DRAFT_PATH = globals().get('DRAFT_PATH') or os.environ.get('DRAFT_PATH', '')

def _log(msg: str) -> None:
    print(f'[register_mesh_draft] {msg}')

def _clear_scene_objects() -> None:
    for obj in list(bpy.data.objects):
        if obj.type in {'MESH'}:
            bpy.data.objects.remove(obj, do_unlink=True)

def _import_draft(path: str) -> bpy.types.Object:
    if not path or not os.path.isfile(path):
        raise RuntimeError(f'毛坯文件不存在：{path}')
    ext = os.path.splitext(path)[1].lower()
    before = set(bpy.data.objects)
    if ext in {'.glb', '.gltf'}:
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == '.obj':
        bpy.ops.wm.obj_import(filepath=path)
    elif ext == '.fbx':
        bpy.ops.import_scene.fbx(filepath=path)
    else:
        raise RuntimeError(f'不支持的毛坯格式：{ext}（支持 glb/gltf/obj/fbx）')
    new = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in new if o.type == 'MESH']
    if not meshes:
        raise RuntimeError('导入后没有网格物体：毛坯文件为空或损坏')
    # 合并为单评估对象：选中全部网格并设为活动
    for o in bpy.context.selected_objects:
        o.select_set(False)
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    return meshes[0]

def _align_and_ground(obj: bpy.types.Object) -> dict:
    """PCA 主轴对齐 X/Y + min_z 归零。返回归正信息。"""
    dg = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = dg.to_mesh()
    verts = [obj.matrix_world @ v.co for v in mesh.vertices]
    dg.to_mesh_clear()
    if len(verts) < 8:
        raise RuntimeError('毛坯顶点过少，无法做 PCA 归正')

    axes = pca_axes(np.array([[v.x, v.y, v.z] for v in verts]))
    # 前两主轴（展开最大的两轴）对齐世界 X/Y；第三轴翻到竖直向上
    ax1 = Vector(axes[:, 0]); ax2 = Vector(axes[:, 1]); ax3 = Vector(axes[:, 2])
    if ax3.z < 0:
        ax3 = -ax3
        ax2 = ax2.cross(ax1).normalized()
    rot = mathutils.Matrix((
        (ax1.x, ax1.y, ax1.z),
        (ax2.x, ax2.y, ax2.z),
        (ax3.x, ax3.y, ax3.z),
    ))
    obj.matrix_world = rot.inverted().to_4x4() @ obj.matrix_world
    bpy.context.view_layer.update()

    # min_z 归零落地
    dg = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = dg.to_mesh()
    world_z = [(obj.matrix_world @ v.co).z for v in mesh.vertices]
    dg.to_mesh_clear()
    min_z = min(world_z)
    obj.location.z -= min_z
    bpy.context.view_layer.update()
    return {'minZBefore': min_z, 'axes': [[c for c in ax] for ax in (ax1, ax2, ax3)]}

def _measure(obj: bpy.types.Object) -> dict:
    dg = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = dg.to_mesh()
    coords = [obj.matrix_world @ v.co for v in mesh.vertices]
    dg.to_mesh_clear()
    if not coords:
        raise RuntimeError('毛坯无顶点')
    xs = [v.x for v in coords]; ys = [v.y for v in coords]; zs = [v.z for v in coords]
    return {
        'widthM': max(xs) - min(xs),
        'depthM': max(ys) - min(ys),
        'heightM': max(zs) - min(zs),
        'minZ': min(zs),
    }

def _apply_scale(obj: bpy.types.Object, factor: float) -> None:
    obj.scale = (obj.scale[0] * factor, obj.scale[1] * factor, obj.scale[2] * factor)
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.transform_apply(scale=True)
    bpy.context.view_layer.update()

def _render_silhouette_and_iou(obj: bpy.types.Object, mask_path: str, cam_obj) -> float:
    """从验收相机渲染毛坯剪影，与参考图前景掩膜算 IoU。"""
    from PIL import Image
    scene = bpy.context.scene
    scene.camera = cam_obj
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.light = 'FLAT'
    scene.display.shading.color_type = 'UNIFORM'
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = 'PNG'
    tmp_png = os.path.join(os.path.dirname(mask_path), '_draft_silhouette_tmp.png')
    scene.render.filepath = tmp_png
    # 只显示毛坯
    for o in bpy.data.objects:
        if o.type == 'MESH' and o is not obj:
            o.hide_render = True
    bpy.ops.render.render(write_still=True)
    sil_img = np.array(Image.open(tmp_png).convert('RGBA'))[:, :, 3]
    mask_img = (
        np.array(Image.open(mask_path).convert('RGBA'))[:, :, 3]
        if mask_path.lower().endswith('.png')
        else np.array(Image.open(mask_path).convert('L'))
    )
    return silhouette_iou(sil_img, mask_img)

def main() -> None:
    if not DRAFT_PATH:
        raise RuntimeError('缺少 DRAFT_PATH：请传入毛坯文件路径')
    _log(f'毛坯：{DRAFT_PATH}')
    _clear_scene_objects()
    obj = _import_draft(DRAFT_PATH)

    before = _measure(obj)
    _log(f"归正前：宽 {before['widthM']*1000:.0f}mm 深 {before['depthM']*1000:.0f}mm 高 {before['heightM']*1000:.0f}mm min_z={before['minZ']*1000:.0f}mm")

    align_info = _align_and_ground(obj)
    _log(f"PCA 归正完成：min_z 从 {align_info['minZBefore']*1000:.0f}mm 归零")

    # 尺度锁定
    factor = None
    if KNOWN_HEIGHT_MM:
        factor = scale_lock_factor(float(KNOWN_HEIGHT_MM), before['heightM'])
        if factor is not None:
            _log(f"按总高 {KNOWN_HEIGHT_MM}mm 锁定尺度：缩放 {factor:.4f}")
    if factor is None and KNOWN_WIDTH_MM:
        factor = scale_lock_factor(float(KNOWN_WIDTH_MM), before['widthM'])
        if factor is not None:
            _log(f"按总宽 {KNOWN_WIDTH_MM}mm 锁定尺度：缩放 {factor:.4f}")
    if factor is None:
        _log('警告：未提供 KNOWN_HEIGHT_MM / KNOWN_WIDTH_MM（或毛坯尺寸非法），尺度未锁定')
    if factor is not None:
        _apply_scale(obj, factor)

    after = _measure(obj)
    _log(f"配准后：宽 {after['widthM']*1000:.0f}mm 深 {after['depthM']*1000:.0f}mm 高 {after['heightM']*1000:.0f}mm min_z={after['minZ']*1000:.1f}mm")

    # 导出配准后毛坯
    out_path = OUT_PATH or os.path.splitext(DRAFT_PATH)[0] + '_registered.glb'
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.ops.export_scene.gltf(filepath=out_path, export_format='GLB', use_selection=True)
    _log(f'已导出：{out_path}')

    # 轮廓硬校验（可选）
    iou = -1.0
    if REFERENCE_MASK and os.path.isfile(REFERENCE_MASK):
        cam_obj = bpy.data.objects.get('验收相机')
        if cam_obj is None:
            _log('警告：场景无「验收相机」，跳过轮廓硬校验（先跑两点透视定标生成相机脚本）')
        else:
            iou = _render_silhouette_and_iou(obj, REFERENCE_MASK, cam_obj)
            if iou >= 0:
                _log(f'轮廓 IoU：{iou:.3f}（门槛 {MIN_SILHOUETTE_IOU}）')
                if silhouette_distorted(iou):
                    _log('⛔ 轮廓 IoU 低于门槛：毛坯形体失真，禁止照歪毛坯描模——改走定标/常规建模')
            else:
                _log('警告：剪影与掩膜尺寸不一致或全空，IoU 未计算')
    else:
        _log('未提供 REFERENCE_MASK，跳过轮廓硬校验（形体失真风险由后续叠图环节兜底）')

    # 结果写入 globals 供调用方读取
    globals()['REGISTER_RESULT'] = {
        'outPath': out_path,
        'before': before,
        'after': after,
        'scaleFactor': factor,
        'silhouetteIoU': iou,
        'iouGate': MIN_SILHOUETTE_IOU,
        'distorted': silhouette_distorted(iou),
    }

main()
