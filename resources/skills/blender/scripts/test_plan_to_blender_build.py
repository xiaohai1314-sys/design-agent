# -*- coding: utf-8 -*-
"""plan_to_blender.build 的 FakeBpy 桩件测试（不依赖 Blender/bpy）。

覆盖三类真实回归：
1. build() 全链路跑通（曾因 _add_floor 引用未定义变量 built 100% NameError）；
2. floor_polygons 多环时两间房隔内墙两块楼板都建出来（曾因 2D/3D 契约混装全被过滤成空）；
3. 有 roof.outline 时楼板仍然建（环必须包在列表里）。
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


class FakeBmesh:
    """带 8 个 ±0.5 顶点的假网格：build() 的缩放会真实作用在 co 上，
    to_mesh 把最终尺寸写进 mesh.da_dims，供断言墙厚不被单位放大。"""

    def __init__(self):
        self.verts = [type('V', (), {'co': Vec(sx * 0.5, sy * 0.5, sz * 0.5)})()
                      for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)]
        self._mesh = None

    def free(self):
        pass

    def to_mesh(self, mesh):
        xs = [v.co.x for v in self.verts]
        ys = [v.co.y for v in self.verts]
        zs = [v.co.z for v in self.verts]
        mesh.da_dims = (max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs))

    class ops:  # noqa: N801
        @staticmethod
        def create_cube(bm, size=1.0):
            pass


class FakeBMeshModule:
    class ops:  # noqa: N801
        @staticmethod
        def create_cube(bm, size=1.0):
            pass

    @staticmethod
    def new():
        return FakeBmesh()


class FakeMesh:
    def __init__(self, name):
        self.name = name
        self.materials = []
        self.da_dims = (1.0, 1.0, 1.0)  # to_mesh 写入最终顶点尺寸


class FakeMaterial:
    def __init__(self, name):
        self.name = name
        self.use_nodes = False
        # _material 里 use_nodes=True 后会找 Principled BSDF；没有就跳过
        self.node_tree = type('NT', (), {'nodes': type('Nodes', (), {'get': lambda self_, k: None})()})()


class FakeNamedCollection:
    """materials / meshes 风格的集合：get/new 按 name，factory 决定建什么。"""

    def __init__(self, factory):
        self._items = []
        self._factory = factory

    def __iter__(self):
        return iter(self._items)

    def get(self, name):
        return next((o for o in self._items if o.name == name), None)

    def new(self, name, data=None):
        obj = self._factory(name)
        self._items.append(obj)
        return obj


class FakeModifier:
    def __init__(self, name):
        self.name = name
        self.operation = None
        self.object = None
        self.solver = None


class FakeObject:
    def __init__(self, name, mesh=None):
        self.name = name
        self.data = mesh if mesh is not None else FakeMesh(name)
        self._location = Vec(0, 0, 0)
        self.rotation_euler = [0.0, 0.0, 0.0]
        self.da = {}
        self.bound_box = [Vec(-0.5, -0.5, -0.5), Vec(0.5, 0.5, 0.5)]
        self.matrix_world = None
        self.display_type = 'TEXTURED'
        self.select = False
        self.modifiers = type('Mods', (), {
            'new': lambda self_, name, type: FakeModifier(name),
        })()

    @property
    def location(self):
        return self._location

    @location.setter
    def location(self, value):
        self._location = Vec(*value)

    def get(self, key, default=None):
        return self.da.get(key, default)

    def __getitem__(self, key):
        return self.da[key]

    def __setitem__(self, key, value):
        self.da[key] = value

    def select_set(self, value):
        self.select = value


class FakeSceneObjects:
    def __init__(self, scene):
        self.scene = scene

    def __iter__(self):
        return iter(self.scene.objects)

    def link(self, obj):
        self.scene.objects.append(obj)

    def get(self, name):
        return next((o for o in self.scene.objects if o.name == name), None)

    def remove(self, obj, do_unlink=False):
        if obj in self.scene.objects:
            self.scene.objects.remove(obj)

    def new(self, name, mesh=None):
        obj = FakeObject(name, mesh)
        if mesh is None:
            obj.data = None  # Empty：无几何体
        return obj


class FakeScene:
    def __init__(self):
        self.objects = []
        self.collections = []

    def reset(self):
        self.objects = []
        self.collections = []


class FakeCollection:
    def __init__(self, name, scene):
        self.name = name
        self.scene = scene
        self.objects = FakeSceneObjects(scene)
        self.children = []

    def objects_link_guard(self):
        pass


class FakeCollections:
    def __init__(self, scene):
        self.scene = scene

    def __iter__(self):
        return iter(self.scene.collections)

    def get(self, name):
        return next((c for c in self.scene.collections if c.name == name), None)

    def new(self, name):
        col = FakeCollection(name, self.scene)
        self.scene.collections.append(col)
        return col

    def link(self, col):
        pass


class BpyStub:
    """覆盖 build() 会触到的 bpy 面。data.objects / collections 都汇到 scene.objects。"""

    def __init__(self):
        self.scene = FakeScene()
        self.boolean_fail = False
        self.materials = FakeNamedCollection(lambda n: FakeMaterial(n))
        self.meshes = FakeNamedCollection(lambda n: FakeMesh(n))
        self.collections = FakeCollections(self.scene)
        self.objects = FakeSceneObjects(self.scene)
        root_children = FakeCollections(self.scene)

        class Data:
            pass

        d = Data()
        d.objects, d.collections, d.materials, d.meshes = (
            self.objects, self.collections, self.materials, self.meshes)
        self.data = d
        self._root_children = root_children

        class RootCol:
            children = root_children

        self._root_col = RootCol()

        class OpsObject:
            @staticmethod
            def select_all(action):
                return None

            @staticmethod
            def modifier_apply(modifier):
                if self.boolean_fail:
                    raise RuntimeError('boolean failed')
                return None

        class Ops:
            object = OpsObject()

        self.ops = Ops()

        class VL:
            pass

        vl = VL()
        vl.objects = self.objects
        vl.active = None

        class Ctx:
            view_layer = vl

        class SceneCtx:
            collection = self._root_col

        Ctx.scene = SceneCtx()

        self.context = Ctx()

    def root_collection(self):
        return self._root_col


def MathutilsStub():
    class _M:
        @staticmethod
        def Vector(v):
            return Vec(v[0], v[1], v[2])

    return _M()


def _plan_with_rooms(n_rooms: int, roof_outline=None, units='mm'):
    """n 间并排房间，中间隔 200mm 墙；roof_outline 可选（2D 点列）。"""
    rooms = []
    walls = []
    for i in range(n_rooms):
        x0 = i * 4200.0
        rooms.append({'id': f'R{i + 1}', 'name': f'房{i + 1}',
                      'polygon': [[x0, 0], [x0 + 4000, 0], [x0 + 4000, 3000], [x0, 3000]],
                      'area_m2': 12.0})
        walls.append({'id': f'W{i + 1}', 'start': [x0, 0], 'end': [x0 + 4000, 0],
                      'thickness': 200, 'height': 2800})
    plan = {'schema': 'design-agent/plan@1', 'level': 1, 'units': units,
            'storey': {'height': 2800},
            'walls': walls, 'openings': [], 'columns': [], 'rooms': rooms,
            'stairs': [], 'bounds': {'min_x': 0, 'min_y': 0,
                                     'width': n_rooms * 4200 - 200, 'depth': 3000}}
    if roof_outline:
        plan['roof'] = {'outline': roof_outline}
    return plan


class TestBlenderBuild(unittest.TestCase):
    def setUp(self):
        self.stub = BpyStub()
        self._saved = {name: sys.modules.get(name) for name in ('bpy', 'mathutils', 'bmesh')}
        sys.modules['bpy'] = self.stub
        sys.modules['mathutils'] = MathutilsStub()
        sys.modules['bmesh'] = FakeBMeshModule()
        self._volume = ptb._mesh_volume_m3
        ptb._mesh_volume_m3 = lambda obj: 0.0

    def tearDown(self):
        for name, mod in self._saved.items():
            if mod is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = mod
        ptb._mesh_volume_m3 = self._volume

    def _write_plan(self, plan):
        tmp = tempfile.mkdtemp()
        path = Path(tmp) / 'plan.json'
        path.write_text(json.dumps(plan), encoding='utf-8')
        ptb.PLAN_JSON = str(path)
        return path

    def test_build_completes_and_creates_wall_floor_room(self):
        """曾因 _add_floor 引用未定义变量 built，任何带楼板的 build() 100% NameError。"""
        self._write_plan(_plan_with_rooms(1))
        stats = ptb.build()
        self.assertEqual(stats['levels'], 1)
        self.assertEqual(stats['walls'], 1)
        self.assertEqual(stats['floors'], 1)
        self.assertEqual(stats['rooms'], 1)
        kinds = [o.da.get('da_kind') for o in self.stub.scene.objects]
        self.assertIn('wall', kinds)
        self.assertIn('floor', kinds)
        self.assertIn('room', kinds)

    def test_floor_polygons_multi_ring_keeps_both_rooms(self):
        """两间房隔 200mm 内墙：floor_polygons 两环都要建楼板（曾全被过滤成空）。"""
        self._write_plan(_plan_with_rooms(2))
        stats = ptb.build()
        floors = [o for o in self.stub.scene.objects if o.da.get('da_kind') == 'floor']
        self.assertEqual(stats['floors'], 1)  # build 的 floors 按层计数
        self.assertEqual(len(floors), 2)      # 实际楼板对象按环逐条带，两间房都要有
        max_x = max(o.location.x for o in floors)
        # 第二间房中心 x = (4200+8200)/2 mm = 6200mm = 6.2m
        self.assertGreater(max_x, 6.0)

    def test_roof_outline_ring_still_yields_floor(self):
        """有 roof.outline 时 floor_polygons=[[环]]；曾把 2D 点当环过滤成空导致 0 楼板。"""
        outline = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]]
        self._write_plan(_plan_with_rooms(1, roof_outline=outline))
        stats = ptb.build()
        self.assertEqual(stats['floors'], 1)
        floors = [o for o in self.stub.scene.objects if o.da.get('da_kind') == 'floor']
        self.assertTrue(floors)

    def test_floor_da_level_is_original_floor_number(self):
        """楼板 da_level 必须是 building.json 原始层号，与墙/柱同口径。"""
        plan = {'floors': [
            {'level': 1, 'plan': _plan_with_rooms(1)},
            {'level': 5, 'plan': _plan_with_rooms(1)},
        ]}
        self._write_plan(plan)
        ptb.build()
        level5 = [o for o in self.stub.scene.objects if o.da.get('da_kind') == 'floor'
                  and str(o.da.get('da_level')) == '5']
        self.assertTrue(level5)

    def test_l_shape_multi_row_strips_have_unique_names(self):
        """L 形楼板拆多条扫描行：条带序号必须跨行递增，不能每行重置成 FLOOR_1_1。"""
        plan = _plan_with_rooms(1, roof_outline=[[0, 0], [4000, 0], [4000, 3000], [2000, 3000], [2000, 1500], [0, 1500]])
        self._write_plan(plan)
        stats = ptb.build()
        names = sorted(o.name for o in self.stub.scene.objects
                       if o.da.get('da_kind') == 'floor')
        self.assertEqual(stats['floors'], 1)
        self.assertEqual(len(names), 2)
        self.assertEqual(names[0], 'FLOOR_1_1')
        self.assertEqual(names[1], 'FLOOR_1_2')

    def test_m_unit_wall_defaults_not_inflated(self):
        """units='m' 时缺省墙厚 200mm=0.2m，不能被 _mm 再放大。"""
        plan = _plan_with_rooms(1, units='m')
        for w in plan['walls']:
            w.pop('thickness', None)  # 走缺省 200mm 常量路径
        # fixture 默认按 mm 给坐标，m 单位下改写成米
        w = plan['walls'][0]
        w['start'], w['end'] = [0.0, 0.0], [4.0, 0.0]
        plan['rooms'][0]['polygon'] = [[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]]
        self._write_plan(plan)
        ptb.build()
        wall = next(o for o in self.stub.scene.objects if o.da.get('da_kind') == 'wall')
        # 墙沿 x 轴 4m 长：厚度在 y 向，来自缺省 200mm 常量
        self.assertAlmostEqual(wall.data.da_dims[1], 0.2, places=6)
        self.assertAlmostEqual(wall.data.da_dims[0], 4.0, places=6)


    def test_wall_opening_success_creates_proxy(self):
        """布尔成功时洞口计入 stats 并建 da_kind=opening 代理，供 measure 回读。"""
        plan = _plan_with_rooms(1)
        plan['openings'] = [{'id': 'O1', 'wall': 'W1', 'type': 'door',
                             'offset': 1000, 'width': 900, 'height': 2100}]
        self._write_plan(plan)
        stats = ptb.build()
        self.assertEqual(stats['openings'], 1)
        self.assertEqual(stats['failedOpenings'], 0)
        kinds = [o.da.get('da_kind') for o in self.stub.scene.objects]
        self.assertIn('opening', kinds)

    def test_wall_opening_boolean_failure_counted(self):
        plan = _plan_with_rooms(1)
        plan['openings'] = [{'id': 'O1', 'wall': 'W1', 'type': 'door',
                             'offset': 1000, 'width': 900, 'height': 2100}]
        self._write_plan(plan)
        self.stub.boolean_fail = True
        stats = ptb.build()
        self.assertEqual(stats['openings'], 0)
        self.assertEqual(stats['failedOpenings'], 1)
        kinds = [o.da.get('da_kind') for o in self.stub.scene.objects]
        self.assertNotIn('opening', kinds)

    def test_floor_hole_boolean_failure_is_counted(self):
        """楼板洞布尔失败不能静默：failedFloorHoles 必须计数，否则楼梯洞没挖出来也一路绿灯。"""
        plan = _plan_with_rooms(1)
        plan['rooms'][0]['column_cuts'] = [
            {'polygon': [[1000, 1000], [1400, 1000], [1400, 1400], [1000, 1400]]}
        ]
        self._write_plan(plan)
        self.stub.boolean_fail = True
        stats = ptb.build()
        self.assertEqual(stats['failedFloorHoles'], 1)

    def test_floor_hole_boolean_success_not_counted(self):
        plan = _plan_with_rooms(1)
        plan['rooms'][0]['column_cuts'] = [
            {'polygon': [[1000, 1000], [1400, 1000], [1400, 1400], [1000, 1400]]}
        ]
        self._write_plan(plan)
        stats = ptb.build()
        self.assertEqual(stats['failedFloorHoles'], 0)


if __name__ == '__main__':
    unittest.main()
