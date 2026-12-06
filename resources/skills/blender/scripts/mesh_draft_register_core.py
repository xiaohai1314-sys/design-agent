#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""register_mesh_draft 的纯几何/判定逻辑（无 bpy 依赖，可在系统 Python 下单测）。

register_mesh_draft.py（Blender 内执行）从本模块 import：
- pca_axes：顶点协方差主轴（姿态归正）
- scale_lock_factor：尺度锁定因子
- silhouette_distorted：轮廓 IoU 失真判定
- silhouette_iou：两张同尺寸掩膜的 IoU
- MIN_SILHOUETTE_IOU：轮廓硬校验门槛
"""
from __future__ import annotations

import numpy as np

# 轮廓硬校验门槛：低于它判毛坯形体失真，禁止照歪毛坯描模
MIN_SILHOUETTE_IOU = 0.55


def pca_axes(coords: np.ndarray) -> np.ndarray:
    """顶点协方差矩阵的主轴（特征向量按特征值降序），列即主轴方向"""
    pts = np.asarray(coords, dtype=float)
    if pts.ndim != 2 or pts.shape[1] != 3 or len(pts) < 8:
        raise ValueError('顶点过少或形状非法，无法做 PCA 归正')
    pts = pts - pts.mean(axis=0)
    cov = np.cov(pts.T)
    eigvals, eigvecs = np.linalg.eigh(cov)
    order = np.argsort(eigvals)[::-1]
    return eigvecs[:, order]


def pca_yaw_rad(xy: np.ndarray) -> float:
    """XY 点云水平主轴与世界 X 轴的夹角（yaw，弧度）。

    返回值直接用于构造「把主轴转到世界 X」的绕 Z 旋转矩阵
    rotation_matrix_z(-pca_yaw_rad(...))：主轴方向 (cos yaw, sin yaw)，
    要把它转到 (1, 0) 需旋转 -yaw（顺时针）。偏角 +30° 的点云用该矩阵
    旋转后主轴夹角 ≤ 1°（见 test_register_mesh_draft.py 实测）。
    """
    pts = np.asarray(xy, dtype=float)
    if pts.ndim != 2 or pts.shape[1] != 2 or len(pts) < 3:
        raise ValueError('XY 点云过少或形状非法')
    centered = pts - pts.mean(axis=0)
    cov = np.cov(centered.T)
    eigvals, eigvecs = np.linalg.eigh(cov)
    main = eigvecs[:, int(np.argmax(eigvals))]
    return float(np.arctan2(main[1], main[0]))


def rotation_matrix_z(yaw: float) -> np.ndarray:
    """绕 Z 旋转 yaw 角的 3x3 矩阵（右手系：正角 = 从 +X 转向 +Y）"""
    c, s = float(np.cos(yaw)), float(np.sin(yaw))
    return np.array([
        [c, -s, 0.0],
        [s, c, 0.0],
        [0.0, 0.0, 1.0],
    ])


def scale_lock_factor(known_mm: float, current_m: float) -> float | None:
    """已知目标尺寸（毫米）与当前尺寸（米）→ 等比缩放因子；入参非法返回 None"""
    if known_mm <= 0 or current_m <= 1e-6:
        return None
    return known_mm / 1000.0 / current_m


def silhouette_distorted(iou: float, gate: float = MIN_SILHOUETTE_IOU) -> bool:
    """轮廓 IoU 判失真：iou ≥ 0 且低于门槛才算（-1 表示未计算，不算）"""
    return iou >= 0 and iou < gate


def silhouette_iou(sil_alpha: np.ndarray, mask: np.ndarray) -> float:
    """两张同尺寸掩膜的 IoU；尺寸不一致或全空返回 -1"""
    sil = sil_alpha > 128 if sil_alpha.dtype == np.uint8 else sil_alpha.astype(bool)
    msk = mask > 128 if mask.dtype == np.uint8 else mask.astype(bool)
    if sil.shape != msk.shape:
        return -1.0
    union = int(np.logical_or(sil, msk).sum())
    if union == 0:
        return -1.0
    return float(np.logical_and(sil, msk).sum() / union)
