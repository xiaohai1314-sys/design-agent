# -*- coding: utf-8 -*-
"""Blender geometry_lint.collect 的 FakeBpy 桩件测试（不依赖 Blender）。

覆盖：场景收集按 da_kind/da_level 归类、悬空台阶与穿插楼梯被如实报出、
LEVEL_TOP_Z 地坪口径、多层柱偏移。
"""
import json
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import geometry_lint as gl  # noqa: E402


class Vec:
    def __init__(self, x, y=0, z=0):
        if isinstance(x, Vec):
            self.x, self.y, self.z = x.x, x.y, x.z
        elif isinstance(x, (tuple, list)):
            self.x, self.y, self.z = x[0], x[1], x[2]
        else:
            self.x, self.y, self.z = x, y, z

    def __iter__(self):
        return iter((self.x, self.y, self.z))

    def __getitem__(self, i):
        return (self.x, self.y, self.z)[i]

    def __sub__(self, other):
        return Vec(self.x - other.x, self.y - other.y, self.z - other.z)

    @property
    def length(self):
        return (self.x ** 2 + self.y ** 2 + self.z ** 2) ** 0.5


class Matrix:
    def __init__(self, translation):
        self.translation = Vec(*translation) if not isinstance(translation, Vec) else translation

    def __matmul__(self, v):
        return Vec(v.x + self.translation.x, v.y + self.translation.y, v.z + self.translation.z)


class FakeObject:
    def __init__(self, name, kind=None, level=None, da_id=None,
                 location=(0, 0, 0), dims=(1, 1, 1), obj_type='MESH'):
        self.name = name
        self.da = {}
        if kind is not None:
            self.da['da_kind'] = kind
        if level is not None:
            self.da['da_level'] = level
        if da_id is not None:
            self.da['da_id'] = da_id
        self.location = Vec(*location)
        self.type = obj_type
        # bound_box 局部 ±dims/2；matrix_world 平移后即世界 AABB
        hx, hy, hz = dims[0] / 2.0, dims[1] / 2.0, dims[2] / 2.0
        self.bound_box = [Vec(sx * hx, sy * hy, sz * hz)
                          for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)]
        self.matrix_world = Matrix(self.location)

    def get(self, key, default=None):
        return self.da.get(key, default)


class FakeBpy:
    def __init__(self, objects):
        self.objects = objects


def _stub_bpy(objects):
    module = type('M', (), {})()
    module.data = type('D', (), {'objects': objects})()
    return module


class TestCollectAndRun(unittest.TestCase):
    def _install(self, objects):
        self._saved = {n: sys.modules.get(n) for n in ('bpy', 'mathutils', 'bmesh')}
        sys.modules['bpy'] = _stub_bpy(objects)
        mathutils = type('MU', (), {})()
        mathutils.Vector = Vec
        sys.modules['mathutils'] = mathutils
        bmesh = type('BM', (), {})()
        bmesh.new = lambda: None
        sys.modules['bmesh'] = bmesh

    def tearDown(self):
        for name, mod in self._saved.items():
            if mod is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = mod

    def test_collect_classifies_kinds_and_levels(self):
        objects = [
            FakeObject('W1', kind='wall', level=1, location=(2, 0, 1.4), dims=(4, 0.2, 2.8)),
            FakeObject('ST1', kind='stair', level=1, location=(1, 1, 0.5), dims=(1, 1, 1)),
            FakeObject('D1', kind='door', level=1, location=(1, 0, 1.05), dims=(0.9, 0.24, 2.1)),
        ]
        self._install(objects)
        data = gl.collect()
        kinds = {o['id']: o['kind'] for o in data['objects']}
        self.assertEqual(kinds, {'W1': 'wall', 'ST1': 'stair', 'D1': 'door'})
        wall = next(o for o in data['objects'] if o['id'] == 'W1')
        # 场景米 → 毫米：4m 墙 4000mm，min_z 0
        self.assertAlmostEqual(wall['box']['min_z'], 0.0, places=6)
        self.assertAlmostEqual(wall['box']['max_x'] - wall['box']['min_x'], 4000.0, places=6)

    def test_run_reports_floating_step_and_stair_wall_clash(self):
        """悬空台阶（min_z 300mm）+ 楼梯与墙重叠：两类 high 都要报。"""
        objects = [
            FakeObject('W1', kind='wall', level=1, location=(1.5, 0, 1.4), dims=(3, 0.2, 2.8)),
            FakeObject('ST1', kind='stair', level=1, location=(1.0, 0, 0.5), dims=(1.0, 0.5, 1.0)),
            FakeObject('ST2', kind='step', level=1, location=(5, 5, 0.3), dims=(1, 0.3, 0.3)),
        ]
        self._install(objects)
        gl.LEVEL_TOP_Z = {'1': 0.0}
        report = gl.run()
        kinds = sorted(i['kind'] for i in report['issues'])
        self.assertIn('floating', kinds)
        self.assertIn('clash', kinds)
        self.assertFalse(report['passed'])
        clash = next(i for i in report['issues'] if i['kind'] == 'clash')
        self.assertEqual(clash['pair'], 'stair/wall')
        self.assertGreater(clash['overlap_mm3'], 1.0)

    def test_column_offset_across_levels_warns(self):
        """上下层同 id 柱中心偏移 60mm：column_offset 告警。"""
        objects = [
            FakeObject('COL_C1', kind='column', level=1, da_id='C1',
                       location=(1.0, 1.0, 1.4), dims=(0.4, 0.4, 2.8)),
            FakeObject('COL_C1_L2', kind='column', level=2, da_id='C1',
                       location=(1.06, 1.0, 4.2), dims=(0.4, 0.4, 2.8)),
        ]
        self._install(objects)
        gl.LEVEL_TOP_Z = {'1': 0.0, '2': 2.8}
        report = gl.run()
        offsets = [i for i in report['issues'] if i['kind'] == 'column_offset']
        self.assertEqual(len(offsets), 1)
        self.assertAlmostEqual(offsets[0]['offset_mm'], 60.0, places=4)

    def test_supported_column_at_floor_top_passes(self):
        """二层柱落在一层楼板顶 2800mm：不报悬空。"""
        objects = [
            FakeObject('COL_C2', kind='column', level=2, da_id='C2',
                       location=(1, 1, 2.8 + 1.4), dims=(0.4, 0.4, 2.8)),
        ]
        self._install(objects)
        gl.LEVEL_TOP_Z = {'1': 0.0, '2': 2.8}
        report = gl.run()
        self.assertEqual([i for i in report['issues'] if i['kind'] == 'floating'], [])
        self.assertTrue(report['passed'])


if __name__ == '__main__':
    unittest.main()
