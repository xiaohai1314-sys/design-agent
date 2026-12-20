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
    def __init__(self, translation, det=1.0):
        self.translation = Vec(*translation) if not isinstance(translation, Vec) else translation
        self._det = det

    def __matmul__(self, v):
        return Vec(v.x + self.translation.x, v.y + self.translation.y, v.z + self.translation.z)

    def determinant(self):
        return self._det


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
        self.data = None  # MESH 对象由 _install_bmesh_for 挂 FakeMesh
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


class FakeVert:
    def __init__(self, co, index):
        self.co = co
        self.index = index


class FakeEdge:
    def __init__(self, link_face_count):
        self.link_faces = list(range(link_face_count))


class FakeFace:
    def __init__(self, verts):
        self.verts = verts


class FakeBmesh:
    """带真实 verts/edges/faces 的假 bmesh：_mesh_record 的拓扑收集必须真跑，
    不能再让 bmesh.new 抛异常全部静默吞掉（此前 Blender 拓扑/法线收集 0 覆盖）。"""

    def __init__(self, verts, edges, faces, volume=1.0, closed=True):
        self.verts = [FakeVert(Vec(*v), i) for i, v in enumerate(verts)]
        self.edges = [FakeEdge(2 if closed else 1) for _ in edges]
        self.faces = [FakeFace([self.verts[vi] for vi in f]) for f in faces]
        self._volume = volume

    def calc_volume(self, signed=False):
        return self._volume

    def from_mesh(self, mesh):
        spec = getattr(mesh, '_bmesh', None)
        if spec:
            self.verts = spec.verts
            self.edges = spec.edges
            self.faces = spec.faces
            self._volume = spec._volume

    def free(self):
        pass


class FakeMesh:
    def __init__(self, name, bmesh=None):
        self.name = name
        self.materials = []
        self._bmesh = bmesh


_PENDING_BMESH = [None]


class FakeBMeshModule:
    @staticmethod
    def new():
        bm = FakeBmesh([], [], [])
        _PENDING_BMESH[0] = bm
        return bm


def _install_bmesh_for(objects):
    """每个 MESH 对象挂一个闭合四面体 bmesh（volume=0.1m³）；镜像/开放网格按标记。"""
    verts = [(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1)]
    edges = [(0, 1), (1, 2), (2, 0), (0, 3), (1, 3), (2, 3)]
    faces = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]
    for obj in objects:
        if obj.type != 'MESH':
            continue
        if obj.data is None:
            obj.data = FakeMesh(obj.name)
        volume = -0.1 if obj.da.get('da_mirror') else 0.1
        closed = not obj.da.get('da_open')
        obj.data._bmesh = FakeBmesh(verts, edges, faces, volume=volume, closed=closed)


class TestCollectAndRun(unittest.TestCase):
    def _install(self, objects):
        self._saved = {n: sys.modules.get(n) for n in ('bpy', 'mathutils', 'bmesh')}
        _install_bmesh_for(objects)
        sys.modules['bpy'] = _stub_bpy(objects)
        mathutils = type('MU', (), {})()
        mathutils.Vector = Vec
        sys.modules['mathutils'] = mathutils
        sys.modules['bmesh'] = FakeBMeshModule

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

    def test_mep_components_exported_for_clash_recheck(self):
        """梁/风管按 da_kind 收集并附带 discipline，报告导出 components 供 clash_check 复检。"""
        objects = [
            FakeObject('B-101', kind='beam', level=1, location=(3.0, 0.15, 2.65), dims=(6.0, 0.3, 0.5)),
            FakeObject('D-201', kind='duct', level=1, location=(2.0, 0.25, 2.65), dims=(2.0, 0.3, 0.3)),
        ]
        self._install(objects)
        gl.LEVEL_TOP_Z = {'1': 0.0}
        report = gl.run()
        clash = next(i for i in report['issues'] if i['kind'] == 'clash')
        self.assertEqual(clash['pair'], 'beam/duct')
        self.assertEqual(clash['level'], '1')
        self.assertIn('location', clash)
        components = {item['id']: item for item in report['components']}
        self.assertEqual(components['B-101']['discipline'], 'structure')
        self.assertEqual(components['D-201']['discipline'], 'hvac')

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


class TestMeshRecord(unittest.TestCase):
    """_mesh_record 拓扑收集（此前 bmesh.new 恒抛异常，Blender 拓扑/法线 0 覆盖）。"""

    def setUp(self):
        self._saved = {n: sys.modules.get(n) for n in ('bpy', 'mathutils', 'bmesh')}
        mu = type('MU', (), {})()
        mu.Vector = Vec
        sys.modules['mathutils'] = mu
        sys.modules['bmesh'] = FakeBMeshModule

    def tearDown(self):
        for name, mod in self._saved.items():
            if mod is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = mod

    def test_closed_mesh_yields_topology_record(self):
        verts = [(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1)]
        edges = [(0, 1), (1, 2), (2, 0), (0, 3), (1, 3), (2, 3)]
        faces = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]
        obj = FakeObject('M1', kind='wall', level=1, location=(0, 0, 0), dims=(1, 1, 1))
        obj.data = FakeMesh('M1')
        obj.data._bmesh = FakeBmesh(verts, edges, faces, volume=0.1, closed=True)
        record = gl._mesh_record(obj)
        self.assertIsNotNone(record)
        self.assertEqual(len(record['faces']), 4)
        self.assertEqual(len(record['points']), 4)
        # 世界坐标：点 (1,0,0) 平移后 x=1000mm
        self.assertAlmostEqual(record['points'][1][0], 1000.0, places=6)
        self.assertAlmostEqual(record['signed_volume'], 0.1, places=9)

    def test_open_mesh_skips_signed_volume(self):
        """玻璃/单面顶棚等开放网格：不送 calc_volume，不再误报 inverted_shell。"""
        verts = [(0, 0, 0), (1, 0, 0), (0, 1, 0)]
        edges = [(0, 1), (1, 2), (2, 0)]
        faces = [[0, 1, 2]]
        obj = FakeObject('GLASS', location=(0, 0, 0), dims=(1, 1, 1))
        obj.data = FakeMesh('GLASS')
        obj.data._bmesh = FakeBmesh(verts, edges, faces, volume=-5.0, closed=False)
        record = gl._mesh_record(obj)
        self.assertIsNotNone(record)
        self.assertIsNone(record['signed_volume'])

    def test_mirrored_negative_scale_volume_sign_flips(self):
        """镜像（负缩放）物体：局部系 calc_volume>0 但法线翻里，体积符号要乘 det。"""
        verts = [(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1)]
        edges = [(0, 1), (1, 2), (2, 0), (0, 3), (1, 3), (2, 3)]
        faces = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]
        obj = FakeObject('MIRROR', location=(0, 0, 0), dims=(1, 1, 1))
        obj.matrix_world = Matrix((0, 0, 0), det=-1.0)
        obj.data = FakeMesh('MIRROR')
        obj.data._bmesh = FakeBmesh(verts, edges, faces, volume=0.1, closed=True)
        record = gl._mesh_record(obj)
        # det<0：镜像翻里，符号必须翻成负，check_topology 才会报 inverted_shell
        self.assertLess(record['signed_volume'], 0)
        issues = __import__('geometry_lint_core', fromlist=['check_topology']).check_topology([record])
        self.assertEqual([i['kind'] for i in issues], ['inverted_shell'])


class TestFloorFallback(unittest.TestCase):
    def setUp(self):
        self._saved = {n: sys.modules.get(n) for n in ('bpy', 'mathutils', 'bmesh')}
        mu = type('MU', (), {})()
        mu.Vector = Vec
        sys.modules['mathutils'] = mu
        sys.modules['bmesh'] = FakeBMeshModule

    def tearDown(self):
        for name, mod in self._saved.items():
            if mod is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = mod

    def test_floor_top_used_when_level_top_z_missing(self):
        """未给 LEVEL_TOP_Z：da_kind=floor 的 max_z 兜底当地坪，悬空检测不至于失效。"""
        objects = [
            FakeObject('FLOOR', kind='floor', level=1, location=(2, 2, -0.05), dims=(4, 3, 0.1)),
            FakeObject('ST1', kind='step', level=1, location=(5, 5, 0.3), dims=(1, 0.3, 0.3)),
        ]
        _install_bmesh_for(objects)
        sys.modules['bpy'] = _stub_bpy(objects)
        gl.LEVEL_TOP_Z = {}
        report = gl.run()
        floating = [i for i in report['issues'] if i['kind'] == 'floating']
        # 楼板顶 = -0.05+0.05 = 0（米）→ 0mm；台阶 min_z 150mm → 悬空 150mm
        self.assertEqual(len(floating), 1)
        self.assertGreater(floating[0]['delta_mm'], 100.0)

    def test_numeric_level_ordering_not_lexicographic(self):
        """层号 '1','2','10' 按数值排序：多层对齐配对 1->2->10，不是 1->10->2。"""
        objects = [
            FakeObject('COL_C', kind='column', level=1, da_id='C',
                       location=(1, 1, 1.4), dims=(0.4, 0.4, 2.8)),
            FakeObject('COL_C10', kind='column', level=10, da_id='C',
                       location=(1.06, 1, 1.4), dims=(0.4, 0.4, 2.8)),
            FakeObject('COL_C2', kind='column', level=2, da_id='C',
                       location=(1, 1, 1.4), dims=(0.4, 0.4, 2.8)),
        ]
        _install_bmesh_for(objects)
        sys.modules['bpy'] = _stub_bpy(objects)
        gl.LEVEL_TOP_Z = {}
        data = gl.collect()
        level_order = [lv['level'] for lv in data['levels']]
        self.assertEqual(level_order, ['1', '2', '10'])


class TestWindowSills(unittest.TestCase):
    """窗底核对：Empty 代理按中心 z − 半高实测；门（sill=0）不核对，不误报。"""

    def setUp(self):
        self._saved = {n: sys.modules.get(n) for n in ('bpy', 'mathutils', 'bmesh')}
        mu = type('MU', (), {})()
        mu.Vector = Vec
        sys.modules['mathutils'] = mu
        sys.modules['bmesh'] = FakeBMeshModule

    def tearDown(self):
        for name, mod in self._saved.items():
            if mod is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = mod

    def _opening(self, name, level, sill_m, height_m, center_z_m):
        obj = FakeObject(name, kind='opening', level=level, da_id=name,
                         location=(1, 1, center_z_m), dims=(1, 1, 1), obj_type='EMPTY')
        obj.da['da_open_sill_m'] = sill_m
        obj.da['da_open_height_m'] = height_m
        return obj

    def _floor(self, level, top_m):
        obj = FakeObject(f'FLOOR_{level}', kind='floor', level=level,
                         location=(2, 2, top_m - 0.05), dims=(4, 3, 0.1))
        return obj

    def test_empty_proxy_window_sill_measured_from_center(self):
        """1F 窗 sill=0.9m、代理中心 z=1.65m、楼板顶 0：实测 900mm 不误报。"""
        objects = [self._floor(1, 0.0), self._opening('N1', 1, 0.9, 1.5, 1.65)]
        _install_bmesh_for(objects)
        sys.modules['bpy'] = _stub_bpy(objects)
        gl.LEVEL_TOP_Z = {'1': 0.0}
        report = gl.run()
        self.assertEqual([i for i in report['issues'] if i['kind'] == 'window_sill'], [])

    def test_wrong_sill_height_reported(self):
        """代理中心装在 2.15m（窗台实测 1400mm）vs 声明 900：报 medium。"""
        objects = [self._floor(1, 0.0), self._opening('N2', 1, 0.9, 1.5, 2.15)]
        _install_bmesh_for(objects)
        sys.modules['bpy'] = _stub_bpy(objects)
        gl.LEVEL_TOP_Z = {'1': 0.0}
        report = gl.run()
        sills = [i for i in report['issues'] if i['kind'] == 'window_sill']
        self.assertEqual(len(sills), 1)
        self.assertAlmostEqual(sills[0]['delta_mm'], 500.0, places=4)

    def test_ground_floor_door_sill_zero_not_flagged(self):
        """门落地 sill=0：不进窗底核对（恒真没有信息量），一层不误报。"""
        objects = [self._floor(1, 0.0), self._opening('D1', 1, 0.0, 2.1, 1.05)]
        _install_bmesh_for(objects)
        sys.modules['bpy'] = _stub_bpy(objects)
        gl.LEVEL_TOP_Z = {'1': 0.0}
        report = gl.run()
        self.assertEqual([i for i in report['issues'] if i['kind'] == 'window_sill'], [])

    def test_second_floor_door_sill_zero_not_flagged_at_level_height(self):
        """二层落地门（曾误报 delta=2800mm）：sill=0 不核对。"""
        objects = [self._floor(2, 2.8), self._opening('D2', 2, 0.0, 2.1, 2.8 + 1.05)]
        _install_bmesh_for(objects)
        sys.modules['bpy'] = _stub_bpy(objects)
        gl.LEVEL_TOP_Z = {'2': 2.8}
        report = gl.run()
        self.assertEqual([i for i in report['issues'] if i['kind'] == 'window_sill'], [])


if __name__ == '__main__':
    unittest.main()
