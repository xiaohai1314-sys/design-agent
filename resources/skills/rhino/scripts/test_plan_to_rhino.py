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
    """支持 PlaneFromFrame + BoundingBox(obj, plane) 定向包围盒的桩件。"""

    def __init__(self, objects):
        self.objects = objects

    def AllObjects(self):
        return list(self.objects)

    def GetUserText(self, obj, key, default=''):
        return obj.get(key, default)

    def PlaneFromFrame(self, origin, x_dir, y_dir):
        return {'origin': origin, 'x': x_dir, 'y': y_dir}

    def CapPlanarHoles(self, obj):
        # 官方口径：就地封口原对象，返回 bool，绝不返回新 GUID
        self.capped = True
        return True

    def BoundingBox(self, obj, plane=None, in_world_coords=True):
        if plane is None:
            return obj['bbox']
        ox, oy, _ = plane['origin']
        ux, uy, _ = plane['x']
        if in_world_coords:
            return obj['bbox']  # 真机默认：角点仍是世界坐标
        pts = []
        for p in obj['bbox']:
            dx, dy = p.X - ox, p.Y - oy
            pts.append(Point(dx * ux + dy * uy, -dx * uy + dy * ux, p.Z))
        return pts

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
        for angle in (0, math.pi / 2, math.pi / 4):
            corners = ptr._box(0, 0, 0, 4000, 200, 2800, angle, 1.0)
            bottom = corners[:4]
            # 底面必须是逆时针（正有向面积），det=-1 的镜像矩阵会给负面积
            area2 = sum(bottom[i][0] * bottom[(i + 1) % 4][1] -
                        bottom[(i + 1) % 4][0] * bottom[i][1] for i in range(4))
            self.assertGreater(area2, 0)
            bends = [(a[0] - b[0], a[1] - b[1]) for a, b in zip(bottom, bottom[1:4])]
            dot = bends[0][0] * bends[1][0] + bends[0][1] * bends[1][1]
            self.assertAlmostEqual(dot, 0.0, places=6)

    def test_45_degree_wall_measured_by_oriented_bounding_box(self):
        """45° 斜墙必须走 rs.BoundingBox(obj, plane, False) 真测几何：世界 AABB 会读成
        对角投影，即使 UserText 里残留了错的设计值也不能照抄。"""
        corners = ptr._box(2000.0, 2000.0, 1400.0, 4000, 200, 2800, math.pi / 4, 1.0)
        wall = {'bbox': [Point(*p) for p in corners],
                'da_axis': '0,0|4000,4000',
                # 故意残留旧版设计值 UserText：measure 不得照抄
                'da_wall_length': '99999', 'da_wall_thickness': '88888'}
        old = ptr.rs
        try:
            fake = FakeRhino([wall])
            ptr.rs = fake
            obb = ptr.wall_obb_dims_mm(wall, wall['da_axis'], 1.0)
        finally:
            ptr.rs = old
        self.assertIsNotNone(obb)
        length, thickness = obb
        self.assertAlmostEqual(length, 4000.0, places=6)
        self.assertAlmostEqual(thickness, 200.0, places=6)

    def test_bounding_box_world_coords_default_returns_world_points(self):
        """真机 in_world_coords 默认 True：必须显式传 False 才拿局部角点，
        否则 45° 斜墙读出对角投影（约 2687×2970）而非 4000×200。"""
        corners = ptr._box(2000.0, 2000.0, 1400.0, 4000, 200, 2800, math.pi / 4, 1.0)
        wall = {'bbox': [Point(*p) for p in corners]}
        fake = FakeRhino([wall])
        plane = fake.PlaneFromFrame((0, 0, 0), (math.cos(math.pi / 4), math.sin(math.pi / 4), 0),
                                    (-math.sin(math.pi / 4), math.cos(math.pi / 4), 0))
        world = fake.BoundingBox(wall, plane)
        length_w = abs(world[6].X - world[0].X)
        self.assertGreater(length_w, 2400)  # 世界系下 X 跨度是对角投影，不是 4000
        local = fake.BoundingBox(wall, plane, False)
        self.assertAlmostEqual(abs(local[6].X - local[0].X), 4000.0, places=4)

    def test_cap_planar_holes_returns_bool_and_keeps_guid(self):
        """官方 rs.CapPlanarHoles 就地封口返回 bool；obj 绝不能被覆盖成 True。"""
        class FloorRhino:
            def __init__(self):
                self.obj = 'floor-guid'
                self.capped = False
                self.names = []

            def AddPolyline(self, pts):
                return 'curve-guid'

            def ExtrudeCurveStraight(self, curve, direction, length):
                return self.obj

            def DeleteObject(self, obj):
                pass

            def CapPlanarHoles(self, obj):
                self.capped = True
                return True  # 官方返回 bool

            def ObjectName(self, obj, name):
                self.names.append((obj, name))

            def ObjectLayer(self, obj, layer):
                pass

        stub = FloorRhino()
        old = ptr.rs
        try:
            ptr.rs = stub
            result = ptr._add_polygon_floor('FLOOR_1', None, [(0, 0), (4000, 0), (4000, 3000), (0, 3000)], 0.0, 1.0)
        finally:
            ptr.rs = old
        self.assertTrue(stub.capped)
        # obj 仍是原 GUID，不能被布尔值 True 覆盖
        self.assertEqual(result, 'floor-guid')
        self.assertEqual(stub.names[0][0], 'floor-guid')

    def test_wall_obb_unavailable_falls_back_to_axis_projection(self):
        # rs 不可用（rs=None）时走轴投影兜底，不能抛异常
        old = ptr.rs
        try:
            ptr.rs = None
            dims = box_points(-100, 0, 0, 100, 3000, 2800)
            self.assertEqual(ptr.wall_obb_dims_mm({}, '0,0|0,3000', 1.0), None)
            self.assertEqual(ptr.wall_spans_mm(dims, 1.0, (0, 0), (0, 3000)), (3000.0, 200.0))
        finally:
            ptr.rs = old

    def test_measure_uses_geometry_not_usertext_design_values(self):
        old = ptr.rs
        try:
            ptr.rs = FakeRhino([{
                'da_level': '1', 'da_kind': 'wall', 'da_id': 'W1',
                'da_axis': '0,0|0,3000',
                'da_wall_length': '99999', 'da_wall_thickness': '88888',
                'bbox': box_points(-0.1, 0, 0, 0.1, 3, 2.8),
            }])
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / 'plan.json'
                path.write_text(json.dumps({'schema': 'design-agent/plan@1', 'level': 1}), encoding='utf-8')
                ptr.PLAN_JSON = str(path)
                result = ptr.measure()
            wall = result['walls'][0]
            # 真测几何（200×3000），不照抄 UserText 里的设计值
            self.assertEqual(wall['length'], 3000.0)
            self.assertEqual(wall['thickness'], 200.0)
            self.assertEqual(wall['height'], 2800.0)
            self.assertEqual(result['bounds_mm']['width'], 200.0)
        finally:
            ptr.rs = old

    def test_measure_levels_keep_original_floor_numbers(self):
        self.assertEqual(ptr.measure_levels({'floors': [{'level': 1}, {'level': 2}]}), [1, 2])
        self.assertEqual(ptr.measure_levels({'level': -1}), [-1])


class BuildRhinoStub:
    """build() 全链路最小桩件：建盒 / 布尔 / 属性 / 洞口代理。"""

    def __init__(self, boolean_mode='success'):
        self.boolean_mode = boolean_mode  # 'success' | 'none' | 'raise'
        self.objects = {}
        self.hidden = set()
        self._n = 0

    def _new(self):
        self._n += 1
        guid = f'guid-{self._n}'
        self.objects[guid] = {}
        return guid

    def UnitSystem(self):
        return 4  # 毫米文档

    def IsLayer(self, name):
        return True

    def AddLayer(self, name):
        return name

    def AddBox(self, corners):
        return self._new()

    def AddPolyline(self, pts):
        return self._new()

    def ExtrudeCurveStraight(self, curve, direction, length):
        return self._new()

    def CapPlanarHoles(self, obj):
        return True

    def DeleteObject(self, obj):
        self.objects.pop(obj, None)

    def ObjectName(self, obj, name):
        self.objects.setdefault(obj, {})['__name__'] = name

    def ObjectLayer(self, obj, layer):
        pass

    def SetUserText(self, obj, key, value):
        self.objects.setdefault(obj, {})[key] = str(value)

    def GetUserText(self, obj, key, default=''):
        return self.objects.get(obj, {}).get(key, default)

    def HideObject(self, obj):
        self.hidden.add(obj)

    def AddTextDot(self, text, point):
        return self._new()

    def BooleanDifference(self, objs, cutters, delete_input=False):
        if self.boolean_mode == 'raise':
            raise RuntimeError('boolean failed')
        if self.boolean_mode == 'none':
            return None
        for obj in list(objs) + list(cutters):
            self.objects.pop(obj, None)
        return [self._new()]


def _wall_plan():
    return {
        'schema': 'design-agent/plan@1', 'level': 1, 'units': 'mm',
        'walls': [{'id': 'W1', 'start': [0, 0], 'end': [4000, 0],
                   'thickness': 200, 'height': 2800}],
        'openings': [{'id': 'O1', 'wall': 'W1', 'type': 'door',
                      'offset': 1000, 'width': 900, 'height': 2100}],
        'rooms': [], 'columns': [], 'stairs': [],
        'bounds': {'min_x': 0, 'min_y': 0, 'width': 4000, 'depth': 3000},
    }


class TestRhinoBuildFailures(unittest.TestCase):
    def _run_build(self, plan, mode):
        stub = BuildRhinoStub(mode)
        old = ptr.rs
        ptr.rs = stub
        try:
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / 'plan.json'
                path.write_text(json.dumps(plan), encoding='utf-8')
                ptr.PLAN_JSON = str(path)
                stats = ptr.build()
        finally:
            ptr.rs = old
        return stats, stub

    def test_wall_opening_success_records_proxy(self):
        stats, stub = self._run_build(_wall_plan(), 'success')
        self.assertEqual(stats['openings'], 1)
        self.assertEqual(stats['failedOpenings'], 0)
        self.assertTrue(any(o.get('da_kind') == 'opening' for o in stub.objects.values()))

    def test_wall_opening_boolean_none_not_recorded(self):
        """布尔返回空时墙上没切开：不能记 openings / 建代理，否则 measure 假通过。"""
        stats, stub = self._run_build(_wall_plan(), 'none')
        self.assertEqual(stats['openings'], 0)
        self.assertEqual(stats['failedOpenings'], 1)
        self.assertFalse(any(o.get('da_kind') == 'opening' for o in stub.objects.values()))

    def test_wall_opening_boolean_raise_not_recorded(self):
        stats, stub = self._run_build(_wall_plan(), 'raise')
        self.assertEqual(stats['openings'], 0)
        self.assertEqual(stats['failedOpenings'], 1)
        self.assertFalse(any(o.get('da_kind') == 'opening' for o in stub.objects.values()))

    def test_floor_hole_boolean_failure_counted(self):
        plan = _wall_plan()
        plan['openings'] = []
        plan['rooms'] = [{
            'id': 'R1', 'name': '房',
            'polygon': [[0, 0], [4000, 0], [4000, 3000], [0, 3000]],
            'area_m2': 12.0,
            'column_cuts': [
                {'polygon': [[1000, 1000], [1400, 1000], [1400, 1400], [1000, 1400]]}
            ],
        }]
        stats, _ = self._run_build(plan, 'none')
        self.assertEqual(stats['failedFloorHoles'], 1)


if __name__ == '__main__':
    unittest.main()
