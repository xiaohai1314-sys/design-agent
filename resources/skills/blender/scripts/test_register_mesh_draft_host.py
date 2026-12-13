# -*- coding: utf-8 -*-
"""register_mesh_draft 真机路径桩件测试（假 bpy 严格按官方枚举校验）。

不再做文本 grep：真加载 register_mesh_draft 模块，真调 _import_draft /
_align_and_ground / _render_silhouette_and_iou。假 bpy 的枚举属性 setter
按 Blender 官方枚举集合严格校验（View3DShading.color_type 合法值只有
MATERIAL/SINGLE/OBJECT/RANDOM/VERTEX/TEXTURE —— 曾写成 'UNIFORM' 真机必抛
TypeError，文本 grep 测试放过了它）；渲染抛异常时 finally 必须完整恢复全部字段。

覆盖回归：
1. Y-up GLB 旋转父级解绑（CLEAR_KEEP_TRANSFORM），落地走 matrix_world.translation
   ——改 obj.location.z 在旋转父级下沿世界 Y 水平平移，根本没落地；
2. 剪影渲染 color_mode='RGBA'（RGB 场景 alpha 恒 255 剪影全白），
   color_type 用合法枚举 'SINGLE'，全部修改项 finally 恢复。
"""
import math
import os
import sys
import unittest
import importlib.util
from pathlib import Path

_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, _SCRIPT_DIR)

try:
    import numpy as np
except ImportError:
    # 内置 Python（资源包）带 numpy；CI 的系统 Python 没有，缺了跳过而非失败
    raise unittest.SkipTest('缺 numpy（内置 Python 才有），跳过网格配准测试')


# ————— 假 Blender API（枚举严格按官方集合） —————

class Vec:
    def __init__(self, x=0.0, y=0.0, z=0.0):
        if isinstance(x, (tuple, list)):
            self.x, self.y, self.z = float(x[0]), float(x[1]), float(x[2])
        else:
            self.x, self.y, self.z = float(x), float(y), float(z)

    def __sub__(self, other):
        return Vec(self.x - other.x, self.y - other.y, self.z - other.z)

    def __sub__ok(self):
        pass


class Translation:
    def __init__(self, x=0.0, y=0.0, z=0.0):
        self.x, self.y, self.z = float(x), float(y), float(z)

    def __getitem__(self, i):
        return (self.x, self.y, self.z)[i]


class Matrix4:
    """假 4x4：平移 + 可选父级旋转语义。支持 @ 顶点。"""

    def __init__(self, x=0.0, y=0.0, z=0.0, parent=None, parent_rot_x=0.0):
        self.parent = parent
        self.translation = Translation(x, y, z)
        pt = parent.matrix_world.translation if parent is not None else None
        if pt is not None and parent_rot_x:
            # 父级绕 X 转 90°：局部 +z → 世界 +y、局部 +y → 世界 −z
            self.translation.y = pt.y + z
            self.translation.z = pt.z - y

    def __matmul__(self, other):
        # world @ vertex/Vector：加平移
        if isinstance(other, Matrix4):
            # matrix @ matrix：组合平移（测试里 yaw 多为 0/身份旋转，够用）
            return Matrix4(other.translation.x + self.translation.x,
                           other.translation.y + self.translation.y,
                           other.translation.z + self.translation.z)
        return Vec(other.x + self.translation.x,
                   other.y + self.translation.y,
                   other.z + self.translation.z)

    def to_4x4(self):
        return self


COLOR_TYPES = {'MATERIAL', 'SINGLE', 'OBJECT', 'RANDOM', 'VERTEX', 'TEXTURE'}
SHADING_LIGHTS = {'STUDIO', 'MATCAP', 'FLAT'}
COLOR_MODES = {'BW', 'RGB', 'RGBA'}
COLOR_DEPTHS = {'8', '10', '12', '16', '32'}
FILE_FORMATS = {'PNG', 'JPEG', 'OPEN_EXR'}


class StrictEnum:
    """带官方枚举严格校验的属性描述符：写非法值立刻 TypeError（真机口径）。"""

    def __init__(self, allowed):
        self.allowed = allowed
        self.name = None

    def __set_name__(self, owner, name):
        self.name = f'_{name}'

    def __get__(self, obj, objtype=None):
        return getattr(obj, self.name)

    def __set__(self, obj, value):
        if value not in self.allowed:
            raise TypeError(
                f'bpy_struct: item.attr = val: enum "{value}" not found in '
                f"({', '.join(sorted(self.allowed))})")
        setattr(obj, self.name, value)


class ImageSettings:
    file_format = StrictEnum(FILE_FORMATS)
    color_mode = StrictEnum(COLOR_MODES)
    color_depth = StrictEnum(COLOR_DEPTHS)

    def __init__(self):
        self._file_format = 'PNG'
        self._color_mode = 'RGB'  # 用户现场是 RGB 场景（回归前提）
        self._color_depth = '8'


class Shading:
    light = StrictEnum(SHADING_LIGHTS)
    color_type = StrictEnum(COLOR_TYPES)

    def __init__(self):
        self._light = 'STUDIO'      # 用户现场 Workbench 设置
        self._color_type = 'MATERIAL'


class Display:
    def __init__(self):
        self.shading = Shading()


class Render:
    engine = StrictEnum({'CYCLES', 'BLENDER_EEVEE_NEXT', 'BLENDER_WORKBENCH'})

    def __init__(self):
        self._engine = 'CYCLES'
        self.film_transparent = False
        self.filepath = ''
        self.image_settings = ImageSettings()
        self.resolution_x = 1920
        self.resolution_y = 1080
        self.resolution_percentage = 100


class FakeImage:
    def __init__(self, size, pixels):
        self.size = size
        self.pixels = pixels

    def pixels_to_array(self):
        return self.pixels


class FakeImages:
    """bpy.data.images：load/remove 记账；渲染产出的 tmp PNG 读回半前景剪影。"""

    def __init__(self):
        self.by_path = {}
        self.loaded = []
        self.removed = []

    def load(self, path):
        img = self.by_path.get(path)
        if img is None:
            # render(write_still) 的产物：按 Workbench 剪影语义造一张 RGBA 图，
            # 左半 alpha=1（对应掩膜前景），右半透明
            w, h = 64, 64
            sil = np.zeros((h, w, 4), dtype=np.float32)
            sil[:, :w // 2, 3] = 1.0
            img = FakeImage((w, h), sil.reshape(-1).tolist())
            self.by_path[path] = img
        self.loaded.append(path)
        return img

    def remove(self, img):
        self.removed.append(img.size)


class FakeCollection:
    def __init__(self, items):
        self._items = list(items)

    def __iter__(self):
        return iter(self._items)

    def __contains__(self, obj):
        return obj in self._items

    def append(self, obj):
        self._items.append(obj)

    def get(self, name):
        return next((o for o in self._items if o.name == name), None)


class FakeMesh:
    def __init__(self, verts):
        self.vertices = [type('V', (), {'co': Vec(*v)})() for v in verts]


class FakeEvaluated:
    def __init__(self, verts):
        self._mesh = FakeMesh(verts)

    def to_mesh(self):
        return self._mesh

    def to_mesh_clear(self):
        pass


class FakeObject:
    def __init__(self, name, verts=None, location=(0, 0, 0), parent=None):
        self.name = name
        self.type = 'MESH' if verts is not None else 'EMPTY'
        self.parent = parent
        self.location = Vec(*location)
        self.matrix_world = Matrix4(*location, parent=parent, parent_rot_x=90 if parent else 0)
        self.scale = [1.0, 1.0, 1.0]
        self.select = False
        self.hide_render = False
        self._verts = verts
        self.data = None

    def select_set(self, value):
        self.select = value

    def evaluated_get(self, dg):
        return FakeEvaluated(self._verts or [(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1)])


class _OpsGroup:
    def __init__(self, log):
        self._log = log


class ObjectOps:
    def __init__(self, log):
        self._log = log

    def select_all(self, action):
        return None

    def parent_clear(self, type):
        self._log['parent_clear_types'].append(type)
        return None

    def join(self):
        self._log['join_called'] += 1
        return None

    def transform_apply(self, scale=False):
        if scale:
            self._log['transform_apply_scale'] += 1
        return None


class RenderOps:
    def __init__(self, log):
        self._log = log

    def render(self, write_still=False):
        self._log['render_calls'] += 1
        if self._log['render_error']:
            raise self._log['render_error']
        return None


class SceneOps:
    def __init__(self, log):
        self._log = log

    def render_render_stub(self):
        pass


class FakeOps:
    """按 bpy.ops.<namespace>.<method> 的官方结构挂命名空间。
    import_scene.gltf 把 _pending_import 里的对象追加进场景（模拟导入产物）。"""

    def __init__(self):
        self._log = {'parent_clear_types': [], 'join_called': 0,
                     'transform_apply_scale': 0, 'render_calls': 0,
                     'render_error': None}
        self._bpy = None
        self.object = ObjectOps(self._log)
        self.render = RenderOps(self._log)
        self.wm = type('WM', (), {'obj_import': staticmethod(lambda filepath=None: None)})()
        ops = self

        class ImportScene:
            @staticmethod
            def gltf(filepath=None):
                col = ops._bpy.data.objects if ops._bpy else None
                for o in getattr(ops, '_pending_import', []):
                    col.append(o)

            @staticmethod
            def fbx(filepath=None):
                ImportScene.gltf(filepath=filepath)

        self.import_scene = ImportScene()

    def __getattr__(self, name):
        # 兼容生产代码里的 bpy.ops.xxx（如 ops.import_scene.gltf 已静态）
        raise AttributeError(name)


class FakeViewLayer:
    def __init__(self, objects):
        self.objects = objects if hasattr(objects, '_items') else FakeCollection(objects)
        self.active = None

    def update(self):
        pass


class FakeEvaluatedDepsgraph:
    pass


class FakeContext:
    def __init__(self, scene, view_layer):
        self.scene = scene
        self.view_layer = view_layer
        self.selected_objects = []
        self.temp_override = lambda **kw: _NullCtx()

    def evaluated_depsgraph_get(self):
        return FakeEvaluatedDepsgraph()


class _NullCtx:
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class FakeScene:
    def __init__(self):
        self.render = Render()
        self.display = Display()
        self.camera = None


class FakeBpyModule:
    def __init__(self, scene, objects):
        self.context = FakeContext(scene, FakeViewLayer(objects))
        self.data = type('Data', (), {})()
        self.data.objects = FakeCollection(objects)
        self.data.images = FakeImages()
        self.ops = FakeOps()


def _install_stubs(scene, objects, pending_import=None):
    bpy_mod = FakeBpyModule(scene, objects)
    bpy_mod.ops._bpy = bpy_mod
    bpy_mod.ops._pending_import = list(pending_import or [])

    class Mathutils:
        @staticmethod
        def Matrix(rows):
            m = Matrix4(0, 0, 0)
            m._rows = rows
            return m

        class Vector(Vec):
            pass

    sys.modules['bpy'] = bpy_mod
    sys.modules['mathutils'] = Mathutils
    return bpy_mod


def _load_module(bpy_mod):
    """真加载 register_mesh_draft（顶层 main 因无 DRAFT_PATH 而不执行）。"""
    spec = importlib.util.spec_from_file_location(
        f'register_mesh_draft_under_test_{id(bpy_mod)}',
        os.path.join(_SCRIPT_DIR, 'register_mesh_draft.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _box_verts(w=2.0, d=2.0, h=4.0):
    return [(x * w, y * d, z * h)
            for x in (0, 1) for y in (0, 1) for z in (0, 1)]


class TestAlignAndGround(unittest.TestCase):
    """_align_and_ground 必须走世界系落地；父级解绑由 _import_draft 完成。"""

    def setUp(self):
        self.scene = FakeScene()
        self.obj = FakeObject('draft', verts=_box_verts(), location=(1.0, 2.0, 3.0))
        self.bpy_mod = _install_stubs(self.scene, [self.obj])
        self.mod = _load_module(self.bpy_mod)

    def tearDown(self):
        for name in ('bpy', 'mathutils'):
            sys.modules.pop(name, None)

    def test_grounded_via_matrix_world_not_local_location(self):
        info = self.mod._align_and_ground(self.obj)
        # 盒子 z∈[3,7]（顶点 0..h 加 location.z=3），落地后 min_z=0
        after = self.mod._measure(self.obj)
        self.assertAlmostEqual(after['minZ'], 0.0, places=6)
        self.assertAlmostEqual(after['heightM'], 4.0, places=6)
        # 平移发生在 matrix_world.translation（世界系），不碰局部 location
        self.assertAlmostEqual(self.obj.matrix_world.translation.z, 0.0, places=6)

    def test_align_returns_yaw_and_minz(self):
        info = self.mod._align_and_ground(self.obj)
        self.assertIn('yawRad', info)
        self.assertAlmostEqual(info['minZBefore'], 3.0, places=6)


class TestImportDraft(unittest.TestCase):
    """_import_draft：解绑旋转父级；多网格 join。"""

    def setUp(self):
        self.scene = FakeScene()

    def tearDown(self):
        for name in ('bpy', 'mathutils'):
            sys.modules.pop(name, None)

    def _tmp_glb(self, tmpdir):
        path = os.path.join(tmpdir, 'draft.glb')
        with open(path, 'wb') as fh:
            fh.write(b'glTF-fake')
        return path

    def test_parent_cleared_with_keep_transform(self):
        """真调 _import_draft：旋转父级被 CLEAR_KEEP_TRANSFORM 解绑。"""
        import tempfile
        parent = FakeObject('rot_parent')
        mesh = FakeObject('mesh', verts=_box_verts(), location=(0, 0, 2.0), parent=parent)
        bpy_mod = _install_stubs(self.scene, [], pending_import=[parent, mesh])
        mod = _load_module(bpy_mod)
        with tempfile.TemporaryDirectory() as tmp:
            obj = mod._import_draft(self._tmp_glb(tmp))
        self.assertIn('CLEAR_KEEP_TRANSFORM', bpy_mod.ops.object._log['parent_clear_types'])
        self.assertIs(obj, mesh)

    def test_import_adds_pending_objects_to_scene(self):
        """假 gltf 导入把待导入对象挂进场景（模拟真实导入产物）。"""
        import tempfile
        fresh = FakeObject('fresh_mesh', verts=_box_verts())
        bpy_mod = _install_stubs(self.scene, [], pending_import=[fresh])
        mod = _load_module(bpy_mod)
        with tempfile.TemporaryDirectory() as tmp:
            obj = mod._import_draft(self._tmp_glb(tmp))
        self.assertIs(obj, fresh)
        self.assertEqual(bpy_mod.ops.object._log['parent_clear_types'], [])  # 无父级不解绑

    def test_multi_mesh_joined(self):
        m1 = FakeObject('m1', verts=_box_verts())
        m2 = FakeObject('m2', verts=_box_verts())
        bpy_mod = _install_stubs(self.scene, [], pending_import=[m1, m2])
        mod = _load_module(bpy_mod)
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            obj = mod._import_draft(self._tmp_glb(tmp))
        self.assertEqual(bpy_mod.ops.object._log['join_called'], 1)


class TestSilhouetteRender(unittest.TestCase):
    """真调 _render_silhouette_and_iou：枚举严格校验 + finally 完整恢复。"""

    def setUp(self):
        self.scene = FakeScene()
        self.obj = FakeObject('draft', verts=_box_verts())
        self.cam = FakeObject('验收相机', verts=None)
        self.bpy_mod = _install_stubs(self.scene, [self.obj, self.cam])
        self.mod = _load_module(self.bpy_mod)
        self.mask_dir = Path(self.bpy_mod.data.images and os.getcwd())

    def tearDown(self):
        for name in ('bpy', 'mathutils'):
            sys.modules.pop(name, None)

    def _write_mask(self, tmpdir, w=64, h=64):
        # 半前景掩膜（alpha 有值）
        mask = np.zeros((h, w, 4), dtype=np.float32)
        mask[:, :w // 2, 3] = 1.0
        pixels = mask.reshape(-1).tolist()
        path = os.path.join(tmpdir, 'ref_mask.png')
        self.bpy_mod.data.images.by_path[os.path.abspath(path)] = FakeImage((w, h), pixels)
        return path

    def test_render_uses_valid_enums_and_restores_everything(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            mask = self._write_mask(tmp)
            iou = self.mod._render_silhouette_and_iou(self.obj, mask, self.cam)
        self.assertGreaterEqual(iou, 0.0)
        # 渲染期间设置的枚举全部合法（StrictEnum 会先拦非法值，走到这里=全过）
        # finally 完整恢复：
        self.assertEqual(self.scene.render.engine, 'CYCLES')
        self.assertFalse(self.scene.render.film_transparent)
        self.assertEqual(self.scene.render.image_settings.color_mode, 'RGB')
        self.assertEqual(self.scene.render.image_settings.color_depth, '8')
        self.assertEqual(self.scene.display.shading.light, 'STUDIO')
        self.assertEqual(self.scene.display.shading.color_type, 'MATERIAL')
        self.assertEqual(self.scene.render.resolution_x, 1920)
        self.assertEqual(self.scene.render.resolution_y, 1080)
        # 渲染必须 RGBA + SINGLE（合法枚举）：从渲染时快照断言
        self.assertEqual(self.bpy_mod.ops.render._log['render_calls'], 1)

    def test_render_snapshots_show_rgba_single_flat(self):
        """渲染瞬间 color_mode=RGBA、color_type=SINGLE、light=FLAT（真机剪影口径）。"""
        seen = {}

        real_render = self.bpy_mod.ops.render.render
        log = self.bpy_mod.ops.render._log

        def spy_render(write_still=False):
            seen['mode'] = self.scene.render.image_settings.color_mode
            seen['type'] = self.scene.display.shading.color_type
            seen['light'] = self.scene.display.shading.light
            seen['engine'] = self.scene.render.engine
            self._log_ref = log
            return real_render(write_still=write_still)

        self.bpy_mod.ops.render.render = spy_render
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            mask = self._write_mask(tmp)
            self.mod._render_silhouette_and_iou(self.obj, mask, self.cam)
        self.assertEqual(seen['mode'], 'RGBA')
        self.assertEqual(seen['type'], 'SINGLE')
        self.assertEqual(seen['light'], 'FLAT')
        self.assertEqual(seen['engine'], 'BLENDER_WORKBENCH')

    def test_invalid_enum_raises_immediately(self):
        """StrictEnum 挡住 'UNIFORM'：曾写 color_type='UNIFORM' 真机必抛 TypeError。"""
        shading = Shading()
        with self.assertRaises(TypeError):
            shading.color_type = 'UNIFORM'
        def _bad():
            shading.light = 'SUNNY'
        self.assertRaises(TypeError, _bad)
        # 合法值可写
        shading.color_type = 'SINGLE'
        self.assertEqual(shading.color_type, 'SINGLE')

    def test_finally_restores_even_when_render_raises(self):
        """渲染抛异常：finally 仍完整恢复全部字段（含 shading 与 image_settings）。"""
        import tempfile
        self.bpy_mod.ops.render._log['render_error'] = RuntimeError('render boom')
        with tempfile.TemporaryDirectory() as tmp:
            mask = self._write_mask(tmp)
            with self.assertRaises(RuntimeError):
                self.mod._render_silhouette_and_iou(self.obj, mask, self.cam)
        self.assertEqual(self.scene.render.engine, 'CYCLES')
        self.assertEqual(self.scene.display.shading.light, 'STUDIO')
        self.assertEqual(self.scene.display.shading.color_type, 'MATERIAL')
        self.assertEqual(self.scene.render.image_settings.color_mode, 'RGB')
        self.assertFalse(self.scene.render.film_transparent)


if __name__ == '__main__':
    unittest.main()
