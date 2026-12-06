# -*- coding: utf-8 -*-
"""plan_to_rhino 纯函数 + measure 桩件测试（不依赖 Rhino/bpy）。

跑法：python -m unittest discover -s resources/skills/rhino/scripts -p test_plan_to_rhino.py
"""
import json
import math
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import plan_to_rhino as ptr  # noqa: E402


class Point:
    def __init__(self, x, y, z):
        self.X, self.Y, self.Z = x, y, z


def box_points(x0, y0, z0, x1, y1, z1):
    return [Point(x, y, z)
            for x, y, z in [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
                            (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]]


class FakeRhino:
    def __init__(self, objects):
        self.objects = objects

    def AllObjects(self):
        return list(self.objects)

    def GetUserText(self, obj, key, default=''):
        return obj.get(key, default)

    def BoundingBox(self, obj):
        return obj['bbox']

    def UnitSystem(self):
        return 6  # 米制文档：1 场景单位 = 0.001mm


class TestRhinoMeasure(unittest.TestCase):
    def test_bounding_box_uses_official_8_point_order(self):
        dims = box_points(0, 0, 0, 4, 3, 2.8)
        self.assertEqual(ptr.bounding_dims_mm(dims), (4.0, 3.0, 2.8))
        self.assertEqual(ptr.bounding_dims_mm(dims[:4]), (0.0, 0.0, 0.0))

    def test_wall_span_follows_centerline_not_world_aabb(self):
        dims = box_points(-100, 0, 0, 100, 3000, 2800)
        self.assertEqual(ptr.wall_spans_mm(dims, 1.0, (0, 0), (0, 3000))[0], 3000.0)
        self.assertEqual(ptr.wall_spans_mm(dims, 1.0, (0, 0), (0, 3000))[1], 200.0)

    def test_box_rotation_is_not_a_mirror(self):
        corners = ptr._box(0, 0, 0, 4000, 200, 2800, 0.0, 1.0)
        bottom = corners[:4]
        area2 = sum(bottom[i][0] * bottom[(i + 1) % 4][1] -
                    bottom[(i + 1) % 4][0] * bottom[i][1] for i in range(4))
        self.assertGreater(area2, 0)
        for angle in (0, math.pi / 2, math.pi / 4):
            local = ptr._oriented_local_box(0, 0, 0, 4000, 200, 2800, angle)
            bends = [(a[0] - b[0], a[1] - b[1]) for a, b in zip(local[:4], local[1:4])]
            dot = bends[0][0] * bends[1][0] + bends[0][1] * bends[1][1]
            self.assertAlmostEqual(dot, 0.0, places=6)

    def test_45_degree_wall_uses_oriented_box_not_world_aabb(self):
        local = ptr._oriented_local_box(0, 0, 0, 4000, 200, 2800, math.pi / 4)
        world = [(x * math.cos(math.pi / 4) - y * math.sin(math.pi / 4),
                  x * math.sin(math.pi / 4) + y * math.cos(math.pi / 4), z) for x, y, z in local]
        pts = [Point(*p) for p in world]
        self.assertEqual(ptr.wall_spans_mm(pts, 1.0, (0, 0), (4000, 4000), 4000.0, 200.0), (4000.0, 200.0))

    def test_measure_converts_meter_doc_to_mm_and_reads_height(self):
        old = ptr.rs
        try:
            ptr.rs = FakeRhino([{
                'da_level': '1', 'da_kind': 'wall', 'da_id': 'W1',
                'da_axis': '0,0|0,3000',
                'bbox': box_points(-0.1, 0, 0, 0.1, 3, 2.8),
            }])
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / 'plan.json'
                path.write_text(json.dumps({'schema': 'design-agent/plan@1', 'level': 1}), encoding='utf-8')
                ptr.PLAN_JSON = str(path)
                result = ptr.measure()
            wall = result['walls'][0]
            self.assertEqual(wall['length'], 3000.0)
            self.assertEqual(wall['thickness'], 200.0)
            self.assertEqual(wall['height'], 2800.0)
            self.assertEqual(result['bounds_mm']['width'], 200.0)
        finally:
            ptr.rs = old

    def test_measure_levels_keep_original_floor_numbers(self):
        self.assertEqual(ptr.measure_levels({'floors': [{'level': 1}, {'level': 2}]}), [1, 2])
        self.assertEqual(ptr.measure_levels({'level': -1}), [-1])


if __name__ == '__main__':
    unittest.main()
