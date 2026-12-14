#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""mesh_draft_register_core.py 的单测（无 bpy 依赖，直接跑：python test_register_mesh_draft.py）"""
from __future__ import annotations

import os
import sys
import unittest
from math import isclose

try:
    import numpy as np
except ImportError:
    # 内置 Python（资源包）带 numpy；CI 的系统 Python 没有，缺了跳过而非失败
    raise unittest.SkipTest('缺 numpy（内置 Python 才有），跳过网格配准测试')

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from mesh_draft_register_core import (  # noqa: E402
    MIN_SILHOUETTE_IOU,
    pca_axes,
    pca_yaw_rad,
    rotation_matrix_z,
    scale_lock_factor,
    silhouette_distorted,
    silhouette_iou,
)


def _axis_angle_diff(a: float, b: float) -> float:
    """主轴方向 ± 等价（直线无方向性）：夹角按模 π/2 归一"""
    d = abs(a - b) % np.pi
    return min(d, np.pi - d)


class TestPcaAxes(unittest.TestCase):
    def test_axis_aligned_box(self):
        # 100x50x20 的长盒点云：第一主轴应沿 X，第三主轴近竖直
        rng = np.random.default_rng(7)
        pts = np.column_stack([
            rng.uniform(0, 100, 500),
            rng.uniform(0, 50, 500),
            rng.uniform(0, 20, 500),
        ])
        axes = pca_axes(pts)
        self.assertGreater(abs(axes[0, 0]), 0.95)
        self.assertGreater(abs(axes[2, 2]), 0.9)

    def test_diagonal_box_first_axis_along_45(self):
        # 沿 45° 对角线延长的点云：第一主轴近似 (1/√2, 1/√2, 0)
        rng = np.random.default_rng(11)
        t = rng.uniform(-50, 50, 800)
        pts = np.column_stack([
            t / np.sqrt(2) + rng.normal(0, 0.5, 800),
            t / np.sqrt(2) + rng.normal(0, 0.5, 800),
            rng.uniform(0, 10, 800),
        ])
        axes = pca_axes(pts)
        # 第一主轴（列 0）应沿 45° 对角：x/y 分量大、z 分量小
        self.assertGreater(abs(axes[0, 0]), 0.6)
        self.assertGreater(abs(axes[1, 0]), 0.6)
        self.assertLess(abs(axes[2, 0]), 0.3)

    def test_too_few_points_rejected(self):
        with self.assertRaises(ValueError):
            pca_axes(np.zeros((4, 3)))


class TestPcaYawRotation(unittest.TestCase):
    def test_45deg_box_aligned(self):
        # 45° 斜盒体点云：测得 yaw≈45°，用 -yaw 旋转矩阵后主轴夹角 < 1°
        rng = np.random.default_rng(23)
        t = rng.uniform(-60, 60, 1000)
        pts = np.column_stack([
            t / np.sqrt(2) + rng.normal(0, 0.3, 1000),
            t / np.sqrt(2) + rng.normal(0, 0.3, 1000),
            rng.uniform(0, 5, 1000),
        ])
        yaw = pca_yaw_rad(pts[:, :2])
        self.assertGreater(abs(yaw), 0.7)  # ≈ π/4
        rot = rotation_matrix_z(-yaw)
        rotated = pts @ rot.T
        # 主轴 ± 等价：旋转后与 0 轴的夹角按模 π 归一（π 即同一根轴）
        yaw_after = abs(pca_yaw_rad(rotated[:, :2])) % np.pi
        yaw_after = min(yaw_after, np.pi - yaw_after)
        self.assertLess(yaw_after, np.deg2rad(1.0))

    def test_30deg_box_halved_not_doubled(self):
        # 偏角 +30°：-yaw 旋转后 ≈ 0（若符号写反会变成 60° 越转越歪）
        rng = np.random.default_rng(31)
        yaw0 = np.deg2rad(30)
        t = rng.uniform(-50, 50, 800)
        pts = np.column_stack([
            t * np.cos(yaw0) + rng.normal(0, 0.3, 800),
            t * np.sin(yaw0) + rng.normal(0, 0.3, 800),
        ])
        yaw = pca_yaw_rad(pts)
        # 主轴方向 ± 任意：与 +30° 的夹角（模 π）应 <45° 才算测对
        self.assertLess(_axis_angle_diff(yaw, yaw0), np.deg2rad(45))
        rot2 = rotation_matrix_z(-yaw)[:2, :2]
        rotated = pts @ rot2.T
        self.assertLess(_axis_angle_diff(pca_yaw_rad(rotated), 0.0), np.deg2rad(1.0))

    def test_rotation_matrix_det_positive(self):
        # det=+1（纯旋转，无镜像）
        self.assertAlmostEqual(float(np.linalg.det(rotation_matrix_z(0.7))), 1.0, places=9)

    def test_invalid_input(self):
        with self.assertRaises(ValueError):
            pca_yaw_rad(np.zeros((2, 2)))


class TestScaleLock(unittest.TestCase):
    def test_height_lock(self):
        # 毛坯高 10.5m，已知总高 12600mm → 1.2
        self.assertTrue(isclose(scale_lock_factor(12600.0, 10.5), 1.2))

    def test_width_lock(self):
        self.assertTrue(isclose(scale_lock_factor(16000.0, 20.0), 0.8))

    def test_invalid_inputs_return_none(self):
        self.assertIsNone(scale_lock_factor(0, 10.0))
        self.assertIsNone(scale_lock_factor(12000, 0))
        self.assertIsNone(scale_lock_factor(-5, 10.0))


class TestSilhouetteGate(unittest.TestCase):
    def test_gate_constant(self):
        self.assertEqual(MIN_SILHOUETTE_IOU, 0.55)

    def test_distorted_judgement(self):
        self.assertTrue(silhouette_distorted(0.4))
        self.assertFalse(silhouette_distorted(0.7))
        self.assertFalse(silhouette_distorted(-1.0))  # 未计算不算失真
        self.assertFalse(silhouette_distorted(0.0, gate=0.0))  # 门槛 0 不触发

    def test_iou_computation(self):
        # a: {(0,0),(0,1),(1,0)}；b: {(0,0),(1,0),(1,1)} → 交 2 / 并 4 = 0.5
        a = np.array([[255, 255, 0], [255, 0, 0]], dtype=np.uint8)
        b = np.array([[255, 0, 0], [255, 255, 0]], dtype=np.uint8)
        self.assertTrue(isclose(silhouette_iou(a, b), 0.5))
        # 完全相同 → 1.0
        self.assertTrue(isclose(silhouette_iou(a, a), 1.0))

    def test_iou_size_mismatch(self):
        a = np.ones((4, 4), dtype=np.uint8) * 255
        b = np.ones((8, 8), dtype=np.uint8) * 255
        self.assertEqual(silhouette_iou(a, b), -1.0)

    def test_iou_empty(self):
        a = np.zeros((4, 4), dtype=np.uint8)
        self.assertEqual(silhouette_iou(a, a), -1.0)


if __name__ == '__main__':
    unittest.main()
