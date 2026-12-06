# -*- coding: utf-8 -*-
"""dimension_assert.compare_dimensions 的纯逻辑单测（不依赖 Blender/bpy）。

跑法：python3 -m unittest test_dimension_assert（在本目录下）
或：  python3 test_dimension_assert.py
从仓库根目录直接跑模块路径时也需要找到同目录的 dimension_assert。
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from dimension_assert import assert_passed, compare_dimensions


class TestCompareDimensions(unittest.TestCase):
    def test_pass_within_default_tolerance(self):
        results = compare_dimensions(
            {'wall_len': 8405},
            [{'id': 'wall_len', 'label': '南墙长', 'expected_mm': 8400}],
        )
        self.assertEqual(results[0]['status'], 'pass')
        self.assertEqual(results[0]['deviation_mm'], 5.0)
        self.assertTrue(assert_passed(results))

    def test_fail_beyond_tolerance(self):
        results = compare_dimensions(
            {'storey_h': 3150},
            [{'id': 'storey_h', 'label': '层高', 'expected_mm': 3000, 'tolerance_mm': 20}],
        )
        self.assertEqual(results[0]['status'], 'fail')
        self.assertEqual(results[0]['deviation_mm'], 150.0)
        self.assertFalse(assert_passed(results))

    def test_empty_results_are_not_pass(self):
        self.assertFalse(assert_passed([]))

    def test_missing_is_not_pass(self):
        results = compare_dimensions(
            {},
            [{'id': 'win_w', 'label': '窗宽', 'expected_mm': 1500}],
        )
        self.assertEqual(results[0]['status'], 'missing')
        self.assertIsNone(results[0]['measured_mm'])
        self.assertFalse(assert_passed(results))


if __name__ == '__main__':
    unittest.main()
