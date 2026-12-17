#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""geometry_lint_core 纯函数测试（P3-2 几何体检核心，不依赖任何宿主 API）。

跑法：python -m unittest discover -s resources/skills/cad/scripts -p test_geometry_lint_core.py
"""
import math
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from geometry_lint_core import (  # noqa: E402
    aabb_overlap_volume, check_clash, check_support, check_topology,
    check_vertical_alignment, lint, DEFAULT_FORBIDDEN_PAIRS,
)


def box(x0, y0, z0, x1, y1, z1):
    return {'min_x': x0, 'min_y': y0, 'min_z': z0,
            'max_x': x1, 'max_y': y1, 'max_z': z1}


class TestClash(unittest.TestCase):
    def test_stair_through_wall_reports_pair_with_volume(self):
        """楼梯踏步穿墙：报精确冲突对与重叠体积。"""
        wall = {'id': 'W1', 'kind': 'wall', 'box': box(0, -100, 0, 3000, 100, 2800)}
        stair = {'id': 'S1', 'kind': 'stair', 'box': box(500, -50, 0, 1500, 50, 1200)}
        issues = check_clash([wall, stair])
        self.assertEqual(len(issues), 1)
        issue = issues[0]
        self.assertEqual(issue['pair'], 'stair/wall')
        self.assertEqual(issue['a'], 'W1')
        self.assertEqual(issue['b'], 'S1')
        # 重叠区 x[500,1500] y[-50,50] z[0,1200] = 1000×100×1200
        self.assertEqual(issue['overlap_mm3'], 120000000.0)
        self.assertAlmostEqual(issue['overlap_m3'], 0.12, places=4)

    def test_wall_corner_overlap_is_not_a_clash(self):
        """墙角搭接不在非法配对表里；家具贴墙但不入墙也不报。"""
        w1 = {'id': 'W1', 'kind': 'wall', 'box': box(0, 0, 0, 3000, 200, 2800)}
        w2 = {'id': 'W2', 'kind': 'wall', 'box': box(2800, 0, 0, 3000, 3000, 2800)}
        f1 = {'id': 'F1', 'kind': 'furniture', 'box': box(400, 300, 0, 600, 500, 700)}
        f2 = {'id': 'F2', 'kind': 'furniture', 'box': box(450, 350, 0, 700, 550, 700)}
        self.assertEqual(check_clash([w1, w2, f1, f2]), [])

    def test_mep_beam_duct_and_pipe_opening(self):
        """跨专业碰撞：梁与风管、管线与洞口，带楼层/坐标/视图。"""
        beam = {'id': 'B-101', 'kind': 'beam', 'level': '1F',
                'box': box(0, 0, 2400, 6000, 300, 2900)}
        duct = {'id': 'D-201', 'kind': 'duct', 'level': '1F',
                'box': box(1000, 100, 2500, 3000, 400, 2800)}
        pipe = {'id': 'P-301', 'kind': 'pipe', 'level': '1F',
                'box': box(3000, 950, 2550, 3800, 1050, 2650)}
        opening = {'id': 'O-401', 'kind': 'opening', 'level': '1F',
                   'box': box(3000, 900, 2500, 3800, 1200, 2800)}
        issues = check_clash([beam, duct, pipe, opening])
        pairs = sorted(i['pair'] for i in issues)
        self.assertEqual(pairs, ['beam/duct', 'opening/pipe'])
        bd = next(i for i in issues if i['pair'] == 'beam/duct')
        self.assertEqual(bd['level'], '1F')
        self.assertEqual(bd['location']['x'], 2000.0)
        self.assertEqual(bd['view']['level'], '1F')
        self.assertEqual(bd['view']['center'], [2000.0, 200.0, 2650.0])
        self.assertIn('B-101', bd['view']['label'])

    def test_touching_faces_below_threshold_do_not_report(self):
        """布尔差集后公共面贴触（重叠体积≈0）不算穿插。"""
        wall = {'id': 'W1', 'kind': 'wall', 'box': box(0, 0, 0, 3000, 100, 2800)}
        column = {'id': 'C1', 'kind': 'column', 'box': box(1000, 100, 0, 1400, 500, 2800)}
        self.assertEqual(check_clash([wall, column]), [])


class TestSupport(unittest.TestCase):
    def test_floating_step_reported_with_delta(self):
        """台阶悬空 300mm：报 floating；落地的柱不报。"""
        floors = [{'level': '1', 'top_z': 0.0}]
        step = {'id': 'ST1', 'kind': 'step', 'level': '1', 'min_z': 300.0}
        column = {'id': 'C1', 'kind': 'column', 'level': '1', 'min_z': 2.0}
        issues = check_support([step, column], floors)
        self.assertEqual(len(issues), 1)
        self.assertEqual(issues[0]['id'], 'ST1')
        self.assertEqual(issues[0]['delta_mm'], 300.0)

    def test_second_floor_member_supported_by_level_top(self):
        """二层柱落在一层楼板顶面（2800）：不算悬空。"""
        floors = [{'level': '1', 'top_z': 0.0}, {'level': '2', 'top_z': 2800.0}]
        column = {'id': 'C2', 'kind': 'column', 'level': '2', 'min_z': 2802.0}
        self.assertEqual(check_support([column], floors), [])

    def test_no_floor_data_skips_check(self):
        """宿主没给地坪数据时不猜：不算悬空。"""
        step = {'id': 'ST1', 'kind': 'step', 'min_z': 999.0}
        self.assertEqual(check_support([step], []), [])

    def test_missing_level_falls_back_to_nearest_support(self):
        floors = [{'level': '1', 'top_z': 0.0}, {'level': '2', 'top_z': 2800.0}]
        near_ground = {'id': 'D1', 'kind': 'door', 'min_z': 3.0}
        floating = {'id': 'D2', 'kind': 'door', 'min_z': 1400.0}
        issues = check_support([near_ground, floating], floors)
        self.assertEqual([i['id'] for i in issues], ['D2'])


class TestTopology(unittest.TestCase):
    def _tetrahedron(self):
        # 单位四面体（朝外）：4 面 4 顶点
        pts = [(0, 0, 0), (100, 0, 0), (0, 100, 0), (0, 0, 100)]
        faces = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]
        return pts, faces

    def test_clean_tetrahedron_passes(self):
        pts, faces = self._tetrahedron()
        mesh = {'id': 'M1', 'points': pts, 'faces': faces}
        self.assertEqual(check_topology([mesh]), [])

    def test_flipped_face_detected_by_edge_orientation(self):
        """局部翻转一个面片：共享边两侧同向遍历 → flipped_normal（带符号体积仍 >0，证明
        calc_volume 检不出局部翻转）。"""
        pts, faces = self._tetrahedron()
        flipped = [faces[0], list(reversed(faces[1])), faces[2], faces[3]]
        mesh = {'id': 'M1', 'points': pts, 'faces': flipped}
        issues = check_topology([mesh])
        kinds = [i['kind'] for i in issues]
        self.assertIn('flipped_normal', kinds)
        # 三角面有 3 条边，翻转后与三个邻居共享的 3 条边全部同向
        self.assertEqual(kinds.count('flipped_normal'), 3)

    def test_inverted_shell_detected_by_signed_volume(self):
        """整体反转：所有面反向 → 带符号体积 <0（逐边一致性仍互逆，只有体积能判）。"""
        pts, faces = self._tetrahedron()
        inverted = [list(reversed(f)) for f in faces]
        volume = -166666.6667  # 100³/6 的负值
        mesh = {'id': 'M1', 'points': pts, 'faces': inverted, 'signed_volume': volume}
        issues = check_topology([mesh])
        self.assertEqual([i['kind'] for i in issues], ['inverted_shell'])
        self.assertLess(issues[0]['signed_volume'], 0)

    def test_non_manifold_and_duplicate_and_degenerate(self):
        pts, faces = self._tetrahedron()
        mesh = {'id': 'M1', 'points': pts,
                'faces': faces + [faces[0], [0, 0, 1]]}
        issues = check_topology([mesh])
        kinds = [i['kind'] for i in issues]
        self.assertIn('non_manifold_edge', kinds)
        self.assertIn('duplicate_face', kinds)
        self.assertIn('degenerate_face', kinds)


class TestVerticalAlignment(unittest.TestCase):
    def test_column_offset_over_20mm_warns(self):
        levels = [
            {'level': '1', 'columns': {'C1': [1000.0, 1000.0]}},
            {'level': '2', 'columns': {'C1': [1000.0, 1030.0]}},
        ]
        issues = check_vertical_alignment(levels)
        self.assertEqual(len(issues), 1)
        self.assertEqual(issues[0]['kind'], 'column_offset')
        self.assertEqual(issues[0]['offset_mm'], 30.0)

    def test_outline_shift_warns(self):
        levels = [
            {'level': '1', 'outline_centroid': [2000.0, 1500.0], 'columns': {}},
            {'level': '2', 'outline_centroid': [2060.0, 1500.0], 'columns': {}},
        ]
        issues = check_vertical_alignment(levels)
        self.assertEqual([i['kind'] for i in issues], ['outline_shift'])
        self.assertEqual(issues[0]['shift_mm'], 60.0)

    def test_within_tolerance_passes(self):
        levels = [
            {'level': '1', 'outline_centroid': [2000.0, 1500.0],
             'columns': {'C1': [1000.0, 1000.0]}},
            {'level': '2', 'outline_centroid': [2010.0, 1500.0],
             'columns': {'C1': [1005.0, 1005.0]}},
        ]
        self.assertEqual(check_vertical_alignment(levels), [])


class TestLintEntry(unittest.TestCase):
    def test_lint_summary_counts_and_passed(self):
        report = lint(
            [{'id': 'S1', 'kind': 'stair', 'box': box(0, 0, 0, 1000, 100, 1000)},
             {'id': 'W1', 'kind': 'wall', 'box': box(0, -100, 0, 2000, 100, 2800)},
             {'id': 'ST1', 'kind': 'step', 'level': '1', 'min_z': 300.0}],
            floors=[{'level': '1', 'top_z': 0.0}],
        )
        self.assertFalse(report['passed'])
        self.assertEqual(report['high_count'], 2)
        kinds = sorted(i['kind'] for i in report['issues'])
        self.assertEqual(kinds, ['clash', 'floating'])

    def test_lint_clean_model_passes(self):
        pts = [(0, 0, 0), (100, 0, 0), (0, 100, 0), (0, 0, 100)]
        faces = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]
        report = lint(
            [{'id': 'C1', 'kind': 'column', 'level': '1', 'min_z': 1.0,
              'box': box(0, 0, 0, 400, 400, 2800)}],
            floors=[{'level': '1', 'top_z': 0.0}],
            meshes=[{'id': 'M1', 'points': pts, 'faces': faces}],
            levels=[{'level': '1', 'columns': {'C1': [200.0, 200.0]}},
                    {'level': '2', 'columns': {'C1': [205.0, 200.0]}}],
        )
        self.assertTrue(report['passed'])
        self.assertEqual(report['issue_count'], 0)
        self.assertEqual(report['schema'], 'design-agent/geometry-lint@1')


if __name__ == '__main__':
    unittest.main()
