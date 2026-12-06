# -*- coding: utf-8 -*-
"""plan_to_blender 单位口径单测（不依赖 Blender/bpy）。

跑法：python3 -m unittest test_plan_to_blender（在本目录下）
"""
import unittest

from dimension_assert import compare_dimensions
from plan_to_blender import MM_TO_M, _mm, _storey_height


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

    def test_storey_height_from_walls_and_units(self):
        self.assertEqual(_storey_height({'walls': [{'height': 3000}]}), 3.0)
        self.assertEqual(_storey_height({'units': 'm', 'walls': [{'height': 3.2}]}), 3.2)
        self.assertEqual(_storey_height({}), 3.0)


if __name__ == '__main__':
    unittest.main()
