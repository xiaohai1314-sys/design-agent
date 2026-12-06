#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""mesh_draft_register_core.py 的单测（无 bpy 依赖，直接跑：python test_register_mesh_draft.py）"""
from __future__ import annotations

import os
import sys
import unittest
from math import isclose

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from mesh_draft_register_core import (  # noqa: E402
    MIN_SILHOUETTE_IOU,
    pca_axes,
    scale_lock_factor,
    silhouette_distorted,
    silhouette_iou,
)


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
