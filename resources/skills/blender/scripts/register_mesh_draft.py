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
1. 姿态归正：固定 Blender Z-up 竖直轴，仅对顶点 XY 投影做 2D PCA 绕 Z 旋转
   （对齐主立面朝向），再把 min_z 归零落地。不做 3D PCA——任何高度>进深的
   建筑（高层/塔楼）会被把竖直方向当主轴旋转放倒。
2. 尺度锁定：归正重测后按 knownDimensions（总高或总宽）等比缩放，再重新
   落地（缩放会把 min_z 再次拉离 0）。
3. 轮廓硬校验（可选）：从验收相机渲染毛坯剪影，与参考图前景掩膜算 IoU；
   低于 0.55 判形体失真，REGISTER_RESULT.distorted=true 并 raise 非零退出，
   禁止照歪毛坯描模。渲染设置 try/finally 恢复，临时文件清理。

毛坯只作参考层：配准后的毛坯锁定放置，照它重建干净模型再走尺寸断言。
"""
from __future__ import annotations

import os
import sys

import bpy
import mathutils
import numpy as np

# runpy.run_path 不把脚本目录加进 sys.path：自卷导入 core 模块须显式插路径
_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

from mesh_draft_register_core import (
    MIN_SILHOUETTE_IOU,
    pca_yaw_rad,
    rotation_matrix_z,
    scale_lock_factor,
    silhouette_distorted,
    silhouette_iou,
)

DRAFT_PATH = globals().get('DRAFT_PATH') or os.environ.get('DRAFT_PATH', '')
KNOWN_HEIGHT_MM = globals().get('KNOWN_HEIGHT_MM') or os.environ.get('KNOWN_HEIGHT_MM', 0)
KNOWN_WIDTH_MM = globals().get('KNOWN_WIDTH_MM') or os.environ.get('KNOWN_WIDTH_MM', 0)
OUT_PATH = globals().get('OUT_PATH') or os.environ.get('OUT_PATH', '')
REFERENCE_MASK = globals().get('REFERENCE_MASK') or os.environ.get('REFERENCE_MASK', '')

def _log(msg: str) -> None:
    print(f'[register_mesh_draft] {msg}')

def _import_draft(path: str) -> bpy.types.Object:
    """导入毛坯并把多网格合并为单个对象（不 join 只返回会丢掉其余网格）。"""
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
    if len(meshes) > 1:
        # 多网格 GLB/FBX 常见：真 join 合并，否则测量/缩放只覆盖 meshes[0]
        for o in bpy.context.selected_objects:
            o.select_set(False)
        for o in meshes:
            o.select_set(True)
        bpy.context.view_layer.objects.active = meshes[0]
        bpy.ops.object.join()
        obj = bpy.context.view_layer.objects.active
    else:
        obj = meshes[0]
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    # Y-up GLB（Tripo/Meshy/Hunyuan3D）导入后网格外层常包一个绕 X 转 90° 的父级
    # Empty：obj.location 是父级局部坐标，改 location.z 会沿世界 Y 水平平移。
    # 先解绑父级并保留世界变换，后续落地/缩放才能直接操作世界系。
    if obj.parent is not None:
        bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
    return obj

def _world_verts(obj: bpy.types.Object) -> list[mathutils.Vector]:
    dg = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = dg.to_mesh()
    verts = [obj.matrix_world @ v.co for v in mesh.vertices]
    dg.to_mesh_clear()
    return verts

def _align_and_ground(obj: bpy.types.Object) -> dict:
    """XY 投影 2D PCA 绕 Z 旋转对齐主立面 + min_z 归零。固定 Z-up 竖直。"""
    verts = _world_verts(obj)
    if len(verts) < 8:
        raise RuntimeError('毛坯顶点过少，无法做姿态归正')

    # 2D PCA：水平主轴与世界 X 的夹角 yaw；把它转到世界 X 需旋转 -yaw
    # （偏角 +30° 的点云乘 -yaw 矩阵后夹角 ≤1°；正角矩阵会把偏角翻倍）
    xy = np.array([[v.x, v.y] for v in verts])
    yaw = pca_yaw_rad(xy)
    rot_np = rotation_matrix_z(-yaw)
    rot = mathutils.Matrix((
        (float(rot_np[0, 0]), float(rot_np[0, 1]), float(rot_np[0, 2])),
        (float(rot_np[1, 0]), float(rot_np[1, 1]), float(rot_np[1, 2])),
        (float(rot_np[2, 0]), float(rot_np[2, 1]), float(rot_np[2, 2])),
    ))
    obj.matrix_world = rot.to_4x4() @ obj.matrix_world
    bpy.context.view_layer.update()

    # min_z 归零落地：必须走 matrix_world.translation（世界系）。
    # obj.location 是父级局部坐标——父级带旋转时改它不沿世界 Z 落地。
    min_z = min(v.z for v in _world_verts(obj))
    obj.matrix_world.translation.z -= min_z
    bpy.context.view_layer.update()
    return {'minZBefore': min_z, 'yawRad': float(yaw)}

def _measure(obj: bpy.types.Object) -> dict:
    verts = _world_verts(obj)
    if not verts:
        raise RuntimeError('毛坯无顶点')
    xs = [v.x for v in verts]; ys = [v.y for v in verts]; zs = [v.z for v in verts]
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
    """从验收相机渲染毛坯剪影，与参考图前景掩膜算 IoU。渲染设置恢复、临时文件清理。"""
    scene = bpy.context.scene
    # 备份渲染设置，finally 恢复（不破坏用户现场）
    backup = {
        'engine': scene.render.engine,
        'film_transparent': scene.render.film_transparent,
        'filepath': scene.render.filepath,
        'format': scene.render.image_settings.file_format,
        # RGB 场景下导出的 PNG 无透明通道，alpha 恒 255 → 剪影全白 IoU 失真；
        # 渲染前强制 RGBA，after 恢复
        'color_mode': scene.render.image_settings.color_mode,
        'color_depth': scene.render.image_settings.color_depth,
        'camera': scene.camera,
        'resolution_x': scene.render.resolution_x,
        'resolution_y': scene.render.resolution_y,
        'resolution_percentage': scene.render.resolution_percentage,
        # Workbench 视口着色也纳入备份（light/color_type 原样还原）
        'shading_light': scene.display.shading.light,
        'shading_color_type': scene.display.shading.color_type,
    }
    hidden: list[tuple[bpy.types.Object, bool]] = []
    tmp_png = os.path.join(os.path.dirname(os.path.abspath(mask_path)), '_draft_silhouette_tmp.png')
    try:
        scene.camera = cam_obj
        scene.render.engine = 'BLENDER_WORKBENCH'
        scene.display.shading.light = 'FLAT'
        # View3DShading.color_type 合法枚举只有 MATERIAL/SINGLE/OBJECT/RANDOM/VERTEX/TEXTURE，
        # 写 'UNIFORM' 真机必抛 TypeError（enum not found）；剪影用 SINGLE（单色）
        scene.display.shading.color_type = 'SINGLE'
        scene.render.film_transparent = True
        scene.render.image_settings.file_format = 'PNG'
        scene.render.image_settings.color_mode = 'RGBA'
        scene.render.filepath = tmp_png
        for o in bpy.data.objects:
            if o.type == 'MESH' and o is not obj:
                hidden.append((o, o.hide_render))
                o.hide_render = True
        # 先读掩膜尺寸，把渲染分辨率对齐到掩膜（默认分辨率不一致 IoU 恒 -1）
        mask_img = bpy.data.images.load(mask_path)
        try:
            mw, mh = mask_img.size
            mp = np.array(mask_img.pixels[:], dtype=np.float32).reshape(mh, mw, 4)
            # 常规不透明黑白前景掩膜（JPG/无透明 PNG）alpha 恒 255，拿 alpha
            # 会判成整张全前景；有透明用 alpha，无透明回退 RGB 亮度
            if mp[:, :, 3].min() < 0.99:
                mask_mask = (mp[:, :, 3] * 255).astype(np.uint8)
            else:
                mask_mask = (mp[:, :, :3].mean(axis=2) * 255).astype(np.uint8)
        finally:
            bpy.data.images.remove(mask_img)
        scene.render.resolution_x = mw
        scene.render.resolution_y = mh
        scene.render.resolution_percentage = 100
        bpy.ops.render.render(write_still=True)
        # Blender 自带 Python 通常没有 Pillow：用 bpy.data.images.load 读像素
        img = bpy.data.images.load(tmp_png)
        try:
            w, h = img.size
            px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)
            sil_alpha = (px[:, :, 3] * 255).astype(np.uint8)
        finally:
            bpy.data.images.remove(img)
        return silhouette_iou(sil_alpha, mask_mask)
    finally:
        scene.render.engine = backup['engine']
        scene.render.film_transparent = backup['film_transparent']
        scene.render.filepath = backup['filepath']
        scene.render.image_settings.file_format = backup['format']
        scene.render.image_settings.color_mode = backup['color_mode']
        scene.render.image_settings.color_depth = backup['color_depth']
        scene.camera = backup['camera']
        scene.render.resolution_x = backup['resolution_x']
        scene.render.resolution_y = backup['resolution_y']
        scene.render.resolution_percentage = backup['resolution_percentage']
        scene.display.shading.light = backup['shading_light']
        scene.display.shading.color_type = backup['shading_color_type']
        for o, was_hidden in hidden:
            o.hide_render = was_hidden
        if os.path.isfile(tmp_png):
            os.remove(tmp_png)

def main() -> None:
    if not DRAFT_PATH:
        raise RuntimeError('缺少 DRAFT_PATH：请传入毛坯文件路径')
    _log(f'毛坯：{DRAFT_PATH}')
    obj = _import_draft(DRAFT_PATH)

    before = _measure(obj)
    _log(f"归正前：宽 {before['widthM']*1000:.0f}mm 深 {before['depthM']*1000:.0f}mm 高 {before['heightM']*1000:.0f}mm min_z={before['minZ']*1000:.0f}mm")

    # 顺序：归正 → 重测 → 按归正后尺寸缩放 → 重新落地（缩放把 min_z 再拉离 0）
    align_info = _align_and_ground(obj)
    _log(f"姿态归正完成：绕 Z 旋转 {align_info['yawRad']:.3f} rad，min_z 从 {align_info['minZBefore']*1000:.0f}mm 归零")

    aligned = _measure(obj)
    factor = None
    if KNOWN_HEIGHT_MM:
        factor = scale_lock_factor(float(KNOWN_HEIGHT_MM), aligned['heightM'])
        if factor is not None:
            _log(f"按总高 {KNOWN_HEIGHT_MM}mm 锁定尺度（归正后实测高 {aligned['heightM']*1000:.0f}mm）：缩放 {factor:.4f}")
    if factor is None and KNOWN_WIDTH_MM:
        factor = scale_lock_factor(float(KNOWN_WIDTH_MM), aligned['widthM'])
        if factor is not None:
            _log(f"按总宽 {KNOWN_WIDTH_MM}mm 锁定尺度（归正后实测宽 {aligned['widthM']*1000:.0f}mm）：缩放 {factor:.4f}")
    if factor is None:
        _log('警告：未提供 KNOWN_HEIGHT_MM / KNOWN_WIDTH_MM（或毛坯尺寸非法），尺度未锁定')
    if factor is not None:
        _apply_scale(obj, factor)
        if abs(_measure(obj)['minZ']) > 1e-6:
            # 世界系落地：同 _align_and_ground，不能改父级局部坐标的 location.z
            obj.matrix_world.translation.z -= _measure(obj)['minZ']
            bpy.context.view_layer.update()
            _log('缩放后重新落地 min_z=0')

    after = _measure(obj)
    _log(f"配准后：宽 {after['widthM']*1000:.0f}mm 深 {after['depthM']*1000:.0f}mm 高 {after['heightM']*1000:.0f}mm min_z={after['minZ']*1000:.1f}mm")

    # 导出配准后毛坯
    out_path = OUT_PATH or os.path.splitext(DRAFT_PATH)[0] + '_registered.glb'
    parent = os.path.dirname(out_path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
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
                # 失真判定：先把完整结果（outPath/after 等）写入 REGISTER_RESULT，
                # 再 raise 非零退出——raise 之后的赋值不会执行
                result = {
                    'outPath': out_path,
                    'before': before,
                    'aligned': aligned,
                    'after': after,
                    'scaleFactor': factor,
                    'silhouetteIoU': iou,
                    'iouGate': MIN_SILHOUETTE_IOU,
                    'distorted': silhouette_distorted(iou),
                }
                globals()['REGISTER_RESULT'] = result
                if silhouette_distorted(iou):
                    globals()['REGISTER_ERROR'] = f'轮廓 IoU {iou:.3f} 低于门槛 {MIN_SILHOUETTE_IOU}'
                    raise RuntimeError(
                        f'轮廓 IoU {iou:.3f} 低于门槛 {MIN_SILHOUETTE_IOU}：毛坯形体失真，'
                        '禁止照歪毛坯描模——改走定标/常规建模（REGISTER_RESULT 已登记完整数据）'
                    )
            else:
                _log('警告：剪影与掩膜尺寸不一致或全空，IoU 未计算')
    else:
        _log('未提供 REFERENCE_MASK，跳过轮廓硬校验（形体失真风险由后续叠图环节兜底）')

    # 结果写入 globals 供调用方读取
    globals()['REGISTER_RESULT'] = {
        'outPath': out_path,
        'before': before,
        'aligned': aligned,
        'after': after,
        'scaleFactor': factor,
        'silhouetteIoU': iou,
        'iouGate': MIN_SILHOUETTE_IOU,
        'distorted': silhouette_distorted(iou),
    }

# 命令行直跑、runpy 注入 DRAFT_PATH 或设了 REGISTER_NOW 时执行 main()；
# 被单测 import 时不触发（runpy.run_path 下 __name__ 是 '<run_path>'，所以不能只看 __name__）。
if __name__ == '__main__' or globals().get('DRAFT_PATH') or os.environ.get('DRAFT_PATH') or globals().get('REGISTER_NOW'):
    try:
        main()
    except RuntimeError as exc:
        # 非失真路径的业务失败兜底：登记错误再以异常退出（runpy 调用方捕获）
        globals().setdefault('REGISTER_RESULT', {'distorted': False})
        globals().setdefault('REGISTER_ERROR', str(exc))
        _log(f'⛔ 失败：{exc}')
        raise
