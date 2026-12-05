# -*- coding: utf-8 -*-
"""参数化组件布局数学的纯逻辑单测（不依赖 Blender/bpy）。

跑法：python3 -m unittest test_components_layout（在本目录下）
"""
import unittest

from components_layout import (
    curtain_wall_layout,
    door_layout,
    railing_layout,
    snap_angle,
    snap_height,
    snap_length,
    snap_params,
    snap_point,
    stair_layout,
    window_layout,
)


class TestDoor(unittest.TestCase):
    def test_single_with_frame_overall(self):
        r = door_layout(opening_w=900, opening_h=2100)
        self.assertEqual(r['key_dims']['overall_w'], 900 + 2 * 90)
        self.assertEqual(r['key_dims']['overall_h'], 2100 + 90)
        self.assertEqual(r['key_dims']['leaf_count'], 1)
        names = [p['name'] for p in r['parts']]
        self.assertIn('门扇_1', names)
        self.assertIn('门套顶梁', names)

    def test_double_leaf(self):
        r = door_layout(opening_w=1500, double=True, with_frame=False)
        self.assertEqual(r['key_dims']['leaf_count'], 2)
        self.assertEqual(r['key_dims']['overall_w'], 1500)


class TestWindow(unittest.TestCase):
    def test_floor_forces_zero_sill(self):
        r = window_layout(kind='floor', height=2400, sill=900)
        self.assertEqual(r['key_dims']['sill'], 0)

    def test_sliding_has_two_sashes(self):
        r = window_layout(kind='sliding')
        names = [p['name'] for p in r['parts']]
        self.assertIn('推拉扇框_1', names)
        self.assertIn('推拉扇框_2', names)


class TestStair(unittest.TestCase):
    def test_risers_recomputed_from_floor_height(self):
        r = stair_layout(floor_h=3000, max_riser=175)
        # ceil(3000/175) = 18 级，实际步高 166.7 <= 175
        self.assertEqual(r['key_dims']['risers'], 18)
        self.assertLessEqual(r['key_dims']['riser_h'], 175)
        # 直跑踏步数 = 级数 - 1（最后一级是楼面）
        steps = [p for p in r['parts'] if '踏步' in p['name']]
        self.assertEqual(len(steps), 17)
        # 最高一级踏步顶 = 层高 - 一级步高（最后一级即楼面，不另建踏步）
        top = max(p['center'][2] + p['size'][2] / 2 for p in steps)
        self.assertAlmostEqual(top, 3000 - r['key_dims']['riser_h'], places=1)

    def test_double_run_has_landing(self):
        r = stair_layout(floor_h=3300, kind='double')
        names = [p['name'] for p in r['parts']]
        self.assertIn('休息平台', names)
        self.assertEqual(r['key_dims']['flight1_risers'] + r['key_dims']['flight2_risers'],
                         r['key_dims']['risers'])

    def test_quarter_landing(self):
        # 层高 3600 → 21 级，自动分配 11 + 10
        r = stair_layout(floor_h=3600, kind='quarter')
        kd = r['key_dims']
        self.assertEqual(kd['risers'], 21)
        self.assertEqual(kd['flight1_risers'] + kd['flight2_risers'], 21)
        names = [p['name'] for p in r['parts']]
        self.assertIn('休息平台', names)
        f2 = [p for p in r['parts'] if p['name'].startswith('梯段二_踏步')]
        self.assertEqual(len(f2), kd['flight2_risers'])
        # 左转（默认）：第二段向 +Y 展开，最高一级踏步顶 = 层高
        self.assertTrue(all(p['center'][1] > 0 for p in f2))
        top = max(p['center'][2] + p['size'][2] / 2 for p in f2)
        self.assertAlmostEqual(top, 3600, places=1)
        self.assertGreater(kd['overall_w'], 0)
        self.assertGreater(kd['total_run'], 0)

    def test_quarter_right_turn_mirrors_flight2(self):
        r = stair_layout(floor_h=3600, kind='quarter', direction='right')
        f2 = [p for p in r['parts'] if p['name'].startswith('梯段二_踏步')]
        self.assertTrue(f2)
        self.assertTrue(all(p['center'][1] < 0 for p in f2))
        self.assertEqual(r['key_dims']['direction'], 'right')

    def test_quarter_explicit_risers(self):
        r = stair_layout(floor_h=3600, kind='quarter', risers1=8)
        self.assertEqual(r['key_dims']['flight1_risers'], 8)
        self.assertEqual(r['key_dims']['flight2_risers'], 21 - 8)

    def test_quarter_winder(self):
        # 21 级：扇形 3 级 + 两段均分（9 + 3 + 9）
        r = stair_layout(floor_h=3600, kind='quarter', turn='winder')
        kd = r['key_dims']
        winders = [p for p in r['parts'] if '扇形踏步' in p['name']]
        self.assertEqual(len(winders), 3)
        self.assertTrue(all('rot' in p for p in winders))
        self.assertFalse(any(p['name'].startswith('休息平台') for p in r['parts']))
        self.assertEqual(kd['flight1_risers'] + kd['winder_risers'] + kd['flight2_risers'],
                         kd['risers'])

    def test_double_winder(self):
        # 层高 3300 → 19 级：8 + 扇形 3 + 8
        r = stair_layout(floor_h=3300, kind='double', turn='winder')
        kd = r['key_dims']
        winders = [p for p in r['parts'] if '扇形踏步' in p['name']]
        self.assertEqual(len(winders), 3)
        self.assertNotIn('休息平台', [p['name'] for p in r['parts']])
        self.assertEqual(kd['flight1_risers'] + kd['winder_risers'] + kd['flight2_risers'],
                         kd['risers'])

    def test_three_run(self):
        # 层高 3600 → 21 级，三段均分 7 + 7 + 7，两个休息平台
        r = stair_layout(floor_h=3600, kind='three')
        kd = r['key_dims']
        names = [p['name'] for p in r['parts']]
        self.assertIn('休息平台_1', names)
        self.assertIn('休息平台_2', names)
        self.assertEqual(kd['flight1_risers'] + kd['flight2_risers'] + kd['flight3_risers'],
                         kd['risers'])
        f3 = [p for p in r['parts'] if p['name'].startswith('梯段三_踏步')]
        self.assertEqual(len(f3), kd['flight3_risers'])
        top = max(p['center'][2] + p['size'][2] / 2 for p in f3)
        self.assertAlmostEqual(top, 3600, places=1)

    def test_spiral(self):
        r = stair_layout(floor_h=3000, kind='spiral')
        kd = r['key_dims']
        steps = [p for p in r['parts'] if p['name'].startswith('螺旋踏步')]
        self.assertEqual(len(steps), kd['risers'])
        self.assertIn('中心柱', [p['name'] for p in r['parts']])
        # 设计口径：外径 2200、总转角 360；实测包围盒含踏步切向搭接与扶手，略大于设计值
        self.assertEqual(kd['overall_w'], 2200.0)
        self.assertAlmostEqual(kd['total_angle'], 360.0, places=1)
        self.assertAlmostEqual(kd['step_angle'] * kd['risers'], kd['total_angle'], places=1)
        self.assertAlmostEqual(r['bbox'][0], 2200, delta=30)
        self.assertAlmostEqual(r['bbox'][2], 3000 + 900, places=1)

    def test_spiral_step_angle_override(self):
        r = stair_layout(floor_h=3000, kind='spiral', step_angle=15)
        self.assertAlmostEqual(r['key_dims']['total_angle'], 15 * r['key_dims']['risers'],
                               places=1)

    def test_curved(self):
        r = stair_layout(floor_h=3000, kind='curved')
        kd = r['key_dims']
        steps = [p for p in r['parts'] if p['name'].startswith('弧形踏步')]
        self.assertEqual(len(steps), kd['risers'])
        self.assertEqual(kd['inner_r'], 2400)
        self.assertEqual(kd['outer_r'], 2400 + 1050)
        self.assertAlmostEqual(kd['step_angle'] * kd['risers'], kd['total_angle'], delta=0.2)
        # 包围盒含外圈扶手：z 向 = 层高 + 扶手高（与直跑含扶手口径一致）
        self.assertAlmostEqual(r['bbox'][2], 3000 + 900, places=1)

    def test_scissor(self):
        # 层高 3300 → 19 级；两部双跑并排，间隔 200，总宽 = 2*(2*550+100)+200
        r = stair_layout(floor_h=3300, kind='scissor')
        kd = r['key_dims']
        self.assertEqual(kd['stair_a_risers'], kd['risers'])
        self.assertEqual(kd['stair_b_risers'], kd['risers'])
        self.assertEqual(kd['a_flight1_risers'] + kd['a_flight2_risers'], kd['risers'])
        self.assertEqual(kd['b_flight1_risers'] + kd['b_flight2_risers'], kd['risers'])
        self.assertAlmostEqual(kd['overall_w'], 2 * (2 * 550 + 100) + 200)
        self.assertAlmostEqual(r['bbox'][1], kd['overall_w'], places=1)
        a1 = [p for p in r['parts'] if p['name'].startswith('甲梯_梯段一_踏步')]
        b1 = [p for p in r['parts'] if p['name'].startswith('乙梯_梯段一_踏步')]
        self.assertTrue(a1 and b1)
        # 甲梯第一段向 +X 上行，乙梯镜像、向 -X 上行（交错）
        self.assertLess(a1[0]['center'][0], a1[-1]['center'][0])
        self.assertGreater(b1[0]['center'][0], b1[-1]['center'][0])


class TestRailing(unittest.TestCase):
    def test_clear_spacing_within_limit(self):
        r = railing_layout(length=3000, clear=105, picket=15)
        self.assertLessEqual(r['key_dims']['actual_clear'], 105)
        # 节距 120 → 25 段 → 26 根立杆
        self.assertEqual(r['key_dims']['picket_count'], 26)

    def test_short_run(self):
        r = railing_layout(length=500, clear=105, picket=15)
        self.assertLessEqual(r['key_dims']['actual_clear'], 105)


class TestCurtainWall(unittest.TestCase):
    def test_bays_and_panels(self):
        r = curtain_wall_layout(width=3600, height=3300, bay=1200, row_h=1650)
        self.assertEqual(r['key_dims']['bays'], 3)
        self.assertEqual(r['key_dims']['rows'], 2)
        self.assertEqual(r['key_dims']['panel_count'], 6)
        self.assertAlmostEqual(r['key_dims']['actual_bay'], 1200)


class TestSnap(unittest.TestCase):
    def test_length_half_up(self):
        self.assertEqual(snap_length(2997), 3000.0)
        self.assertEqual(snap_length(2950), 3000.0)  # 半数向上
        self.assertEqual(snap_length(2949), 2900.0)
        self.assertEqual(snap_length(3000), 3000.0)

    def test_height_and_bay_modulus(self):
        self.assertEqual(snap_height(3650), 3700.0)
        self.assertEqual(snap_length(8350, 300), 8400.0)

    def test_angle_normalized(self):
        self.assertEqual(snap_angle(100), 90.0)
        self.assertEqual(snap_angle(170), 180.0)
        self.assertEqual(snap_angle(359), 0.0)
        self.assertEqual(snap_angle(-10), 0.0)

    def test_point(self):
        self.assertEqual(snap_point((2997, 105, -40)), (3000.0, 100.0, 0.0))

    def test_disabled_passthrough(self):
        self.assertEqual(snap_length(2997, enabled=False), 2997.0)
        out, changes = snap_params('stair', {'floor_h': 3650}, {'enabled': False})
        self.assertEqual(out['floor_h'], 3650)
        self.assertEqual(changes, [])

    def test_snap_params_reports_changes_and_skips_unruled(self):
        out, changes = snap_params(
            'stair', {'floor_h': 3650, 'tread': 263, 'kind': 'double', 'with_handrail': True})
        self.assertEqual(out['floor_h'], 3700.0)
        self.assertEqual(out['tread'], 263)  # 构造标准值不在规则里，不吸附
        self.assertEqual(out['kind'], 'double')
        self.assertEqual(len(changes), 1)
        self.assertEqual(changes[0]['param'], 'floor_h')
        self.assertEqual(changes[0]['from'], 3650.0)
        self.assertEqual(changes[0]['to'], 3700.0)
        self.assertEqual(changes[0]['modulus'], 100.0)

    def test_snap_params_on_grid_no_changes(self):
        _out, changes = snap_params('door', {'opening_w': 900, 'opening_h': 2100})
        self.assertEqual(changes, [])

    def test_railing_uses_bay_300(self):
        out, changes = snap_params('railing', {'length': 4250})
        self.assertEqual(out['length'], 4200.0)
        self.assertEqual(changes[0]['modulus'], 300.0)

    def test_snap_params_ignores_bool_values(self):
        # with_handrail 是 bool（Python 里是 int 子类），不能被当数值吸附
        out, changes = snap_params('stair', {'floor_h': 3600, 'with_handrail': True})
        self.assertEqual(out['with_handrail'], True)
        self.assertEqual(changes, [])


if __name__ == '__main__':
    unittest.main()
