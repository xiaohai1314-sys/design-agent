# -*- coding: utf-8 -*-
"""摄影测量编排脚本的纯逻辑单测（不执行 COLMAP，只校验命令编排与定标）。

跑法：python3 -m unittest test_colmap_pipeline（在本目录下）
注意：本机/CI 无 COLMAP 时编排的真实执行不在测试范围，SKILL.md 已注明。
"""
import os
import tempfile
import unittest

from colmap_pipeline import build_step_commands, list_photos, pipeline_status, scale_factor


class TestStepCommands(unittest.TestCase):
    def test_full_pipeline_order(self):
        steps = build_step_commands('colmap', '/photos', '/ws')
        names = [s['name'] for s in steps]
        self.assertEqual(names, [
            'feature_extractor', 'exhaustive_matcher', 'mapper',
            'image_undistorter', 'patch_match_stereo', 'stereo_fusion',
            'poisson_mesher',
        ])
        # 每步命令以 colmap 开头且带预期产物
        for s in steps:
            self.assertEqual(s['argv'][0], 'colmap')
            self.assertTrue(s['artifact'].startswith('/ws'))

    def test_skip_dense_stops_at_sparse(self):
        steps = build_step_commands('colmap', '/photos', '/ws', skip_dense=True)
        self.assertEqual(steps[-1]['name'], 'image_undistorter')

    def test_sequential_matcher_and_delaunay(self):
        steps = build_step_commands('colmap', '/photos', '/ws',
                                    matcher='sequential', mesher='delaunay')
        self.assertIn('sequential_matcher', [s['name'] for s in steps])
        self.assertIn('delaunay_mesher', [s['name'] for s in steps])


class TestPhotosAndStatus(unittest.TestCase):
    def test_list_photos_filters_images(self):
        with tempfile.TemporaryDirectory() as d:
            for name in ['a.jpg', 'b.PNG', 'c.txt', 'd.jpeg']:
                open(os.path.join(d, name), 'w').close()
            self.assertEqual(list_photos(d), ['a.jpg', 'b.PNG', 'd.jpeg'])
            self.assertEqual(list_photos(os.path.join(d, 'nope')), [])

    def test_status_reports_missing_artifacts(self):
        with tempfile.TemporaryDirectory() as d:
            status = pipeline_status(d, skip_dense=True)
            self.assertTrue(all(not s['done'] for s in status))
            # 造一个产物后状态翻转
            open(os.path.join(d, 'database.db'), 'w').close()
            status = pipeline_status(d, skip_dense=True)
            self.assertTrue(status[0]['done'])


class TestScaleFactor(unittest.TestCase):
    def test_factor(self):
        # 点云里量到 2.5 单位 = 真实 8400mm → 每单位 3360mm
        self.assertAlmostEqual(scale_factor(8400, 2.5), 3360.0)
        self.assertIsNone(scale_factor(8400, 0))
        self.assertIsNone(scale_factor(0, 2.5))


if __name__ == '__main__':
    unittest.main()
