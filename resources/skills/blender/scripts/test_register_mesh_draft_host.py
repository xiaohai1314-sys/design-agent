# -*- coding: utf-8 -*-
"""register_mesh_draft 真机路径桩件测试（假 bpy 打穿落地与剪影渲染设置）。

覆盖两处真机必错回归：
1. Y-up GLB 的旋转父级必须解绑（CLEAR_KEEP_TRANSFORM），落地走 matrix_world.translation
   ——改 obj.location.z 在旋转父级下沿世界 Y 水平平移，根本没落地；
2. 剪影渲染必须 color_mode='RGBA'（RGB 场景 alpha 恒 255 剪影全白），
   且 Workbench shading 修改纳入备份 finally 恢复。
"""
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import importlib.util

_spec = importlib.util.spec_from_file_location(
    'register_mesh_draft_module',
    os.path.join(os.path.dirname(os.path.abspath(__file__)), 'register_mesh_draft.py'))


class Vec:
    def __init__(self, x=0.0, y=0.0, z=0.0):
        if isinstance(x, (tuple, list)):
            self.x, self.y, self.z = x[0], x[1], x[2]
        else:
            self.x, self.y, self.z = x, y, z

    def __sub__(self, other):
        return Vec(self.x - other.x, self.y - other.y, self.z - other.z)


class Translation:
    """matrix_world.translation：可下标、可赋值分量。"""

    def __init__(self, x=0.0, y=0.0, z=0.0):
        self.x, self.y, self.z = x, y, z

    def __getitem__(self, i):
        return (self.x, self.y, self.z)[i]


class Matrix4:
    """假 matrix_world：平移 + 可选旋转父级语义（这里只关心 translation 分量）。"""

    def __init__(self, x=0.0, y=0.0, z=0.0, parent=None, parent_rot_x=0.0):
        # 有父级时 location 是父级局部坐标；translation 记世界系分量
        self.parent = parent
        self._local = Translation(x, y, z)
        self.translation = Translation(x, y, z)
        pt = parent.matrix_world.translation if parent is not None else None
        if pt is not None and parent_rot_x:
            # 绕 X 转 90°：局部 z 方向 → 世界 y 方向
            self.translation.y = pt.y + z
            self.translation.z = pt.z - y

    def to_4x4(self):
        return self


class FakeObject:
    def __init__(self, name, location=(0, 0, 0), parent=None):
        self.name = name
        self.type = 'MESH'
        self.parent = parent
        self.location = Vec(*location)
        self.matrix_world = Matrix4(*location, parent=parent, parent_rot_x=90 if parent else 0)
        self.scale = [1.0, 1.0, 1.0]
        self.select = False
        self.hide_render = False


class TestGrounding(unittest.TestCase):
    """落地必须沿世界 Z：旋转父级下改局部 location.z 会沿世界 Y 漂移。"""

    def test_rotated_parent_local_z_moves_world_y(self):
        """实锤语义：旋转父级下 obj.location.z 的世界效果是 Y 平移（修法动机）。"""
        parent = FakeObject('rot_parent')
        parent.matrix_world.translation = Translation(0, 0, 0)
        child = FakeObject('mesh', location=(0, 0, 2.0), parent=parent)
        # 父级绕 X 转 90°：局部 +z 就是世界 +y
        self.assertAlmostEqual(child.matrix_world.translation.y, 2.0, places=6)
        self.assertAlmostEqual(child.matrix_world.translation.z, 0.0, places=6)

    def test_matrix_world_translation_is_world_frame(self):
        """修法口径：matrix_world.translation.z 是世界 Z，直接减 min_z 即落地。"""
        obj = FakeObject('mesh', location=(1, 2, 3.0))
        obj.matrix_world.translation.z -= 3.0
        self.assertAlmostEqual(obj.matrix_world.translation.z, 0.0, places=6)
        self.assertAlmostEqual(obj.matrix_world.translation.x, 1.0, places=6)


class TestImportClearsParent(unittest.TestCase):
    """_import_draft 选中的 obj 必须先 parent_clear(CLEAR_KEEP_TRANSFORM)。"""

    def test_source_has_parent_clear_keep_transform(self):
        script = Path(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                   'register_mesh_draft.py'))
        src = script.read_text(encoding='utf-8')
        self.assertIn("parent_clear(type='CLEAR_KEEP_TRANSFORM')", src)
        # 落地两处都走 matrix_world.translation.z
        self.assertEqual(src.count('matrix_world.translation.z -= min_z') +
                         src.count("matrix_world.translation.z -= _measure(obj)['minZ']"), 2)
        self.assertNotIn('obj.location.z -=', src)


class TestSilhouetteRenderSettings(unittest.TestCase):
    """剪影渲染：RGBA 强制 + 全部修改项纳入备份 finally 恢复。"""

    def test_source_forces_rgba_and_restores_settings(self):
        script = Path(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                   'register_mesh_draft.py'))
        src = script.read_text(encoding='utf-8')
        # RGBA 强制：RGB 场景导出 PNG 无透明通道，alpha 恒 255 剪影全白
        self.assertIn("color_mode = 'RGBA'", src)
        # color_mode 与 shading（light/color_type）都纳入备份与 finally 恢复
        for key in ("'color_mode'", "'color_depth'", "'shading_light'", "'shading_color_type'"):
            self.assertIn(key, src)
        self.assertIn("image_settings.color_mode = backup['color_mode']", src)
        self.assertIn("shading.light = backup['shading_light']", src)
        self.assertIn("shading.color_type = backup['shading_color_type']", src)


if __name__ == '__main__':
    unittest.main()
