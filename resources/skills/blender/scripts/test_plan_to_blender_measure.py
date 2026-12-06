# -*- coding: utf-8 -*-
"""plan_to_blender.measure 的 FakeBpy 桩件测试（不依赖 Blender/bpy）。

跑法：python -m unittest discover -s resources/skills/blender/scripts -p test_plan_to_blender_measure.py
"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import plan_to_blender as ptb  # noqa: E402


class Vec:
    def __init__(self, x, y=0, z=0):
        if isinstance(x, (tuple, list)):
            x, y, z = x[0], x[1], x[2]
        self.x, self.y, self.z = x, y, z

    def __iter__(self):
        return iter((self.x, self.y, self.z))

    def __getitem__(self, i):
        return (self.x, self.y, self.z)[i]


class Matrix:
    def __init__(self, translation):
        self.translation = translation

    def __matmul__(self, v):
        return Vec(v.x + self.translation.x, v.y + self.translation.y, v.z + self.translation.z)


class FakeObject:
    def __init__(self, name, props, loc, volume, corners):
        self.name = name
        self.da = props
        self.location = Vec(*loc)
        self.dimensions = Vec(4.0, 0.2, 2.8)
        self.matrix_world = Matrix(self.location)
        self.bound_box = [Vec(*c) for c in corners]
        self._volume = volume

    def get(self, key, default=None):
        return self.da.get(key, default)


class FakeBpy:
    def __init__(self, objects):
        self.data = type('Data', (), {'objects': objects})()


class TestBlenderMeasure(unittest.TestCase):
    def test_measure_converts_bounds_volume_openings_and_levels(self):
        wall = FakeObject('W1', {
            'da_level': 1, 'da_kind': 'wall', 'da_id': 'W1',
        }, (2.0, 0.0, 1.4), 7.1, [(-2, -0.1, -1.4), (2, 0.1, 1.4)])
        opening = FakeObject('D1', {
            'da_level': 1, 'da_kind': 'opening', 'da_id': 'D1', 'da_wall': 'W1',
            'da_open_width_m': 0.9, 'da_open_sill_m': 0.0, 'da_open_height_m': 2.1,
        }, (1.5, 0.0, 1.05), None, [])
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'building.json'
            path.write_text(json.dumps({'floors': [
                {'level': 1, 'plan': {}}, {'level': 2, 'plan': {}}
            ]}), encoding='utf-8')
            ptb.PLAN_JSON = str(path)
            original = ptb._mesh_volume_m3
            ptb._mesh_volume_m3 = lambda obj: obj._volume
            original_bpy = sys.modules.get('bpy')
            original_mathutils = sys.modules.get('mathutils')
            try:
                sys.modules['bpy'] = FakeBpy([wall, opening])
                class MathutilsStub:
                    @staticmethod
                    def Vector(v):
                        return Vec(v[0], v[1], v[2])

                sys.modules['mathutils'] = MathutilsStub
                result = ptb.measure()
            finally:
                ptb._mesh_volume_m3 = original
                if original_bpy is None:
                    sys.modules.pop('bpy', None)
                else:
                    sys.modules['bpy'] = original_bpy
                if original_mathutils is None:
                    sys.modules.pop('mathutils', None)
                else:
                    sys.modules['mathutils'] = original_mathutils
        floors = result['floors']
        self.assertEqual([f['level'] for f in floors], [1, 2])
        first = floors[0]
        self.assertEqual(first['walls'][0]['volume_m3'], 7.1)
        self.assertEqual(first['walls'][0]['height'], 2800.0)
        self.assertEqual(first['openings'][0]['width'], 900.0)
        self.assertEqual(first['openings'][0]['height'], 2100.0)
        # 世界包围盒角点必须是毫米，不能拿 location(米) + dims(毫米) 混加
        self.assertEqual(first['bounds_mm']['min_x'], 0.0)
        self.assertEqual(first['bounds_mm']['width'], 4000.0)


if __name__ == '__main__':
    unittest.main()
