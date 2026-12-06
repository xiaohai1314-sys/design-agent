# -*- coding: utf-8 -*-
"""plan_to_blender 单位口径单测（不依赖 Blender/bpy）。

跑法：python3 -m unittest test_plan_to_blender（在本目录下）
"""
import unittest

from dimension_assert import compare_dimensions
from plan_to_blender import MM_TO_M, _floor_center, _member_height, _mm, _storey_height


class TestBlenderUnitScale(unittest.TestCase):
    def test_mm_to_scene_meters(self):
        self.assertEqual(_mm(3000, 'mm'), 3.0)
        self.assertEqual(_mm(3, 'm'), 3.0)
        self.assertEqual(_mm(300, 'cm'), 3.0)
        self.assertAlmostEqual(MM_TO_M, 0.001)

    def test_storey_height_matches_dimension_assert_mm(self):
        # 3000mm 层高在场景里是 3.0 米，dimension_assert 读 dimensions *1000 应还原 3000mm
        plan = {'storey': {'height': 3000, 'units': 'mm'}}
        scene_h = _storey_height(plan)
        self.assertEqual(scene_h, 3.0)
        measured_mm = scene_h / MM_TO_M
        results = compare_dimensions(
            {'storey_h': measured_mm},
            [{'id': 'storey_h', 'label': '层高', 'expected_mm': 3000}],
        )
        self.assertEqual(results[0]['status'], 'pass')
        self.assertEqual(results[0]['deviation_mm'], 0.0)

    def test_wall_height_uses_inherited_meters_without_second_conversion(self):
        # 墙未指定 height 时继承 _storey_height() 的米值，不能再乘 MM_TO_M
        height = _storey_height({'storey': {'height': 3000}})
        self.assertEqual(_member_height(None, height, 'mm'), 3.0)
        self.assertEqual(_member_height(3200, height, 'mm'), 3.2)

    def test_floor_center_zero_min_is_not_treated_as_missing(self):
        # min_x=0 是合法的建筑原点；or width/2 会把它当 falsy，中心错半个建筑宽
        bounds = {'min_x': 0, 'min_y': 0, 'width': 10000, 'depth': 8000}
        self.assertEqual(_floor_center(bounds['min_x'], 10.0, 'mm'), 5.0)
        self.assertEqual(_floor_center(bounds['min_y'], 8.0, 'mm'), 4.0)
        self.assertEqual(_floor_center(None, 10.0, 'mm'), 5.0)

    def test_storey_height_from_walls_and_units(self):
        self.assertEqual(_storey_height({'walls': [{'height': 3000}]}), 3.0)
        self.assertEqual(_storey_height({'units': 'm', 'walls': [{'height': 3.2}]}), 3.2)
        self.assertEqual(_storey_height({}), 3.0)
        # 顶层 building.json 声明 units=m，单层 floor.plan 省略 units 时必须继承
        self.assertEqual(_storey_height({}, 'm'), 3.0)
        self.assertEqual(_storey_height({'storey': {'height': 3.2}}, 'm'), 3.2)


if __name__ == '__main__':
    unittest.main()
