import copy
import hashlib
import json
import struct
import tempfile
import unittest
from pathlib import Path

from plan_export_glb import export_plan_or_building_to_glb
from plan_glb_verify import verify_model
from plan_model_pipeline import prepare_source, run_pipeline


def example_plan():
    return {
        'schema': 'design-agent/plan@1', 'units': 'mm', 'storey': {'height': 3000},
        'walls': [
            {'id': 'W1', 'start': [0, 0], 'end': [6000, 0], 'height': 3000, 'thickness': 200},
            {'id': 'W2', 'start': [6000, 0], 'end': [6000, 4000], 'height': 3000, 'thickness': 200},
            {'id': 'W3', 'start': [6000, 4000], 'end': [0, 4000], 'height': 3000, 'thickness': 200},
            {'id': 'W4', 'start': [0, 4000], 'end': [0, 0], 'height': 3000, 'thickness': 200},
        ],
        'openings': [
            {'id': 'D1', 'wall': 'W1', 'type': 'door', 'offset': 700, 'width': 900, 'height': 2100, 'sill': 0},
            {'id': 'C1', 'wall': 'W1', 'type': 'window', 'offset': 3000, 'width': 1500, 'height': 1200, 'sill': 900},
        ],
        'columns': [{'id': 'C0', 'center': [2000, 2000], 'width': 400, 'depth': 300, 'height': 3000}],
        'rooms': [{'id': 'R1', 'name': '客厅', 'polygon': [[100, 100], [5900, 100], [5900, 3900], [100, 3900]], 'area_m2': 22.04}],
    }


def change_positions(path, transform):
    raw = bytearray(path.read_bytes())
    json_len = struct.unpack_from('<I', raw, 12)[0]
    doc = json.loads(raw[20:20 + json_len])
    binary_start = 20 + json_len + 8
    for mesh in doc['meshes']:
        for primitive in mesh['primitives']:
            acc = doc['accessors'][primitive['attributes']['POSITION']]
            view = doc['bufferViews'][acc['bufferView']]
            offset = binary_start + view.get('byteOffset', 0)
            for index in range(acc['count']):
                pos = offset + index * 12
                point = struct.unpack_from('<fff', raw, pos)
                struct.pack_into('<fff', raw, pos, *transform(mesh['name'], point))
    path.write_bytes(raw)


class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / 'input.plan.json'
        self.job = self.root / 'result'
        self.plan = example_plan()

    def write(self, plan=None):
        self.source.write_text(json.dumps(plan or self.plan), encoding='utf-8')

    def test_pending_default_height_is_preview_only_until_confirmed(self):
        self.plan['storey'] = {'height': 2800, 'height_source': 'default', 'height_status': 'pending'}
        self.write()
        result = run_pipeline(self.source, self.job)
        self.assertFalse(result['readyToDeliver'])
        self.assertTrue(result['previewReady'])
        self.assertTrue(result['previewOnly'])
        self.assertEqual(result['nextStep'], 'confirm_height')
        self.assertTrue(any('层高' in item and '仅可预览' in item for item in result['pendingConfirmations']))
        self.assertTrue((self.job / 'model.glb').exists())
        confirmed = copy.deepcopy(self.plan)
        confirmed['storey'] = {'height': 2800, 'height_source': 'user', 'height_status': 'confirmed'}
        self.write(confirmed)
        rebuilt = run_pipeline(self.source, self.root / 'confirmed')
        self.assertTrue(rebuilt['readyToDeliver'], rebuilt['blockers'])
        self.assertFalse(rebuilt['previewOnly'])
        self.assertEqual(rebuilt['pendingConfirmations'], [])

    def test_build_actual_mesh_and_revalidate(self):
        self.write()
        result = run_pipeline(self.source, self.job)
        self.assertTrue(result['readyToDeliver'], result['blockers'])
        self.assertGreater(result['checks'], 20)
        self.assertGreater(result['triangles'], 100)
        self.assertTrue(run_pipeline(self.source, self.job, True)['readyToDeliver'])

    def test_repairs_derived_data_without_modifying_original(self):
        self.plan['rooms'][0]['area_m2'] = 999
        del self.plan['walls'][0]['height']
        self.plan['walls'].append(copy.deepcopy(self.plan['walls'][1]))
        self.write()
        before = self.source.read_bytes()
        result = run_pipeline(self.source, self.job)
        self.assertTrue(result['readyToDeliver'], result['blockers'])
        self.assertEqual(self.source.read_bytes(), before)
        self.assertEqual(len(result['repairs']), 3)

    def test_conflicting_ids_block_without_build(self):
        self.plan['walls'].append({**self.plan['walls'][0], 'height': 4500})
        self.write()
        report = run_pipeline(self.source, self.job)
        self.assertFalse(report['readyToDeliver'])
        self.assertFalse((self.job / 'model.glb').exists())

    def test_identical_records_are_deduplicated_before_inheriting_height(self):
        del self.plan['walls'][0]['height']
        self.plan['walls'].append(copy.deepcopy(self.plan['walls'][0]))
        data, repairs, blockers, _ = prepare_source(self.plan)
        self.assertFalse(blockers)
        self.assertEqual(len(data['walls']), 4)
        self.assertEqual(len(repairs), 2)

    def test_missing_schema_or_null_width_returns_diagnostics(self):
        self.write({'walls': []})
        self.assertFalse(run_pipeline(self.source, self.job)['readyToDeliver'])
        self.plan['openings'][0]['width'] = None
        self.write()
        self.assertIn('width', str(run_pipeline(self.source, self.job)['blockers']))

    def test_overlapping_openings_are_not_certified(self):
        self.plan['openings'][1]['offset'] = 1000
        self.write()
        self.assertIn('洞口重叠', str(run_pipeline(self.source, self.job)['blockers']))

    def test_coincident_floors_and_upper_void_are_not_certified(self):
        other = copy.deepcopy(self.plan)
        data = {'schema': 'design-agent/building@1', 'floors': [
            {'level': 1, 'elevation': 0, 'plan': self.plan},
            {'level': 2, 'elevation': 0, 'plan': other}]}
        self.assertIn('标高重复', str(prepare_source(data)[2]))
        data['floors'][1]['elevation'] = 3000
        other['rooms'][0]['type'] = 'void'
        self.assertIn('挑空', str(prepare_source(data)[2]))

    def test_verification_checks_prepared_data_against_fresh_source(self):
        self.write()
        report = run_pipeline(self.source, self.job)
        self.plan['walls'][0]['height'] += 500
        self.write()
        report['inputSha256'] = hashlib.sha256(self.source.read_bytes()).hexdigest()
        (self.job / 'modeling/automatic.json').write_text(json.dumps(report), encoding='utf-8')
        self.assertIn('源数据', str(run_pipeline(self.source, self.job, True)['blockers']))

    def test_hidden_mesh_is_not_measured_as_visible_geometry(self):
        self.write()
        run_pipeline(self.source, self.job)
        path = self.job / 'model.glb'
        raw = path.read_bytes()
        size = struct.unpack_from('<I', raw, 12)[0]
        doc = json.loads(raw[20:20 + size])
        doc['scenes'][0]['nodes'] = []
        payload = json.dumps(doc, separators=(',', ':')).encode()
        self.assertLessEqual(len(payload), size)
        path.write_bytes(raw[:20] + payload.ljust(size) + raw[20 + size:])
        with self.assertRaisesRegex(ValueError, '场景'):
            verify_model(self.plan, path)

    def test_missing_hard_dimensions_block(self):
        del self.plan['openings'][1]['height']
        self.write()
        self.assertFalse(run_pipeline(self.source, self.job)['readyToDeliver'])

    def test_invalid_units_block(self):
        self.plan['units'] = 'm'
        self.write()
        self.assertFalse(run_pipeline(self.source, self.job)['readyToDeliver'])

    def test_label_area_conflict_is_not_repaired_away(self):
        self.plan['rooms'][0]['label_area_m2'] = 99
        self.write()
        result = run_pipeline(self.source, self.job)
        self.assertFalse(result['readyToDeliver'])
        self.assertTrue(any('标注冲突' in issue for issue in result['blockers']))

    def test_column_cut_preserves_net_area_and_detects_shifted_void(self):
        room = self.plan['rooms'][0]
        room['column_cuts'] = [{'polygon': [[1800, 1850], [2200, 1850], [2200, 2150], [1800, 2150]]}]
        room['label_area_m2'] = 21.92
        self.write()
        report = run_pipeline(self.source, self.job)
        self.assertTrue(report['readyToDeliver'], report['blockers'])
        self.assertTrue(run_pipeline(self.source, self.job, True)['readyToDeliver'])
        model = self.job / 'model.glb'
        prepared = json.loads((self.job / 'source.plan.json').read_text(encoding='utf8'))
        self.assertAlmostEqual(prepared['rooms'][0]['area_m2'], 21.92)
        self.assertAlmostEqual(verify_model(prepared, model)['measure']['rooms'][0]['area_m2'], 21.92, places=4)
        # 只移动柱洞两边，保持外框、柱洞宽度和地面净面积不变。
        from plan_glb_verify import read_meshes
        origin = read_meshes(model)[2]['originMm'][0]
        def shift(name, p):
            if name == 'DA_Floor' and round(p[0] * 1000 + origin) in (1800, 2200):
                return p[0] + 0.1, p[1], p[2]
            return p
        change_positions(model, shift)
        retest = verify_model(prepared, model)
        self.assertAlmostEqual(retest['measure']['rooms'][0]['area_m2'], 21.92, places=4)
        self.assertTrue(any(r['id'].endswith(':footprint') and r['status'] == 'fail' for r in retest['results']))

    def test_column_at_wall_end_and_window_jamb(self):
        wall = self.plan['walls'][0]
        wall['column_spans'] = [[0, 400], [2600, 3000]]
        self.plan['columns'] = [
            {'id': 'A', 'center': [200, 0], 'width': 400, 'depth': 400, 'height': 3000},
            {'id': 'B', 'center': [2800, 0], 'width': 400, 'depth': 400, 'height': 3000},
        ]
        self.plan['rooms'][0]['column_cuts'] = [
            {'polygon': [[100, 100], [400, 100], [400, 200], [100, 200]]},
            {'polygon': [[2600, 100], [3000, 100], [3000, 200], [2600, 200]]},
        ]
        self.write()
        report = run_pipeline(self.source, self.job)
        self.assertTrue(report['readyToDeliver'], report['blockers'])
        measure = json.loads((self.job / 'measure.json').read_text(encoding='utf8'))
        self.assertAlmostEqual(measure['rooms'][0]['area_m2'], 21.97, places=4)
        self.assertAlmostEqual(measure['walls'][0]['length'], 5600, places=2)
        self.assertAlmostEqual(measure['walls'][0]['volume_m3'], 2.382, places=4)
        self.assertAlmostEqual(measure['openings'][1]['width'], 1500, places=2)
        self.assertTrue(run_pipeline(self.source, self.job, True)['readyToDeliver'])

    def test_invalid_column_spans_and_overlap_are_blocked(self):
        self.plan['walls'][0]['column_spans'] = [[700, 1100]]
        self.write()
        self.assertIn('柱截面不符', str(run_pipeline(self.source, self.job)['blockers']))
        self.plan['columns'][0]['center'] = [900, 0]
        self.write()
        self.assertIn('与洞口 D1 重叠', str(run_pipeline(self.source, self.job)['blockers']))

    def test_repeated_floor_cut_blocked(self):
        self.plan['rooms'][0]['column_cuts'] = [
            {'polygon': [[1800, 1850], [2200, 1850], [2200, 2150], [1800, 2150]]}] * 2
        self.write()
        self.assertIn('重叠', str(run_pipeline(self.source, self.job)['blockers']))

    def test_single_storey_stair_starts_on_intact_floor(self):
        hole = [[100, 100], [1500, 100], [1500, 2600], [100, 2600]]
        self.plan['stairs'] = [{'id': 'S', 'type': 'straight', 'box': hole, 'hole': hole,
                                'risers': 2, 'riser_height': 1500, 'tread': 250,
                                'flights': [{'steps': [{'polygon': hole, 'z0': 0, 'z1': 1500}]}]}]
        self.plan['rooms'][0]['stair_cuts'] = [{'stair': 'S', 'polygon': hole}]
        self.write()
        report = run_pipeline(self.source, self.job)
        self.assertTrue(report['readyToDeliver'], report['blockers'])
        measure = json.loads((self.job / 'measure.json').read_text(encoding='utf8'))
        self.assertAlmostEqual(measure['rooms'][0]['area_m2'], 22.04, places=4)
        building = {'schema': 'design-agent/building@1', 'floors': [
            {'level': i, 'elevation': (i - 1) * 3000, 'plan': self.plan} for i in (1, 2)]}
        self.write(building)
        self.assertFalse(run_pipeline(self.source, self.job)['readyToDeliver'])

    def test_end_opening_submillimetre_overlap_keeps_original_width(self):
        from plan_wall import merge_collinear
        from plan_core import DEFAULTS
        wall = {'t0': 0, 't1': 4200, 'thickness': 200}
        for delta in (-0.1, 0, 0.1, 0.000001):
            start = wall['t1'] - delta
            opening = {'piece': 0, 'kind': 'door', 't0': start, 't1': start + 900}
            result = merge_collinear([wall], [opening], DEFAULTS)[0]
            actual = result['openings'][0]
            self.assertAlmostEqual(actual['t1'] - actual['t0'], 900)
            self.assertAlmostEqual(result['t1'], start + 900)
        # 大幅越过墙端的普通相交洞口仍按原墙范围裁剪，不任意延长。
        opening = {'piece': 0, 'kind': 'window', 't0': 3500, 't1': 4400}
        result = merge_collinear([wall], [opening], DEFAULTS)[0]
        self.assertEqual(result['openings'][0]['t1'], 4200)

    def test_unmatched_stair_cut_blocked(self):
        self.plan['rooms'][0]['stair_cuts'] = [{'stair': 'S1', 'polygon': [[100, 100], [200, 100], [200, 200]]}]
        self.write()
        self.assertIn('楼梯洞', str(run_pipeline(self.source, self.job)['blockers']))

    def test_unsupported_floor_holes_do_not_get_silently_certified(self):
        self.plan['rooms'][0]['column_cuts'] = [{'polygon': [[500, 500], [600, 500], [600, 600]]}]
        self.write()
        result = run_pipeline(self.source, self.job)
        self.assertFalse(result['readyToDeliver'])
        self.assertTrue(any('精确扣减' in issue for issue in result['blockers']))

    def test_column_position_drift_is_detected_even_when_dimensions_unchanged(self):
        self.write()
        run_pipeline(self.source, self.job)
        model = self.job / 'model.glb'
        change_positions(model, lambda name, p: (p[0] + 0.25, p[1], p[2]) if name == 'DA_Column' else p)
        measured = verify_model(self.plan, model)
        result = next(r for r in measured['results'] if r['id'] == '1:column:C0:center_x')
        self.assertEqual(result['status'], 'fail')

    def test_room_footprint_drift_is_detected_even_when_area_unchanged(self):
        self.write()
        run_pipeline(self.source, self.job)
        model = self.job / 'model.glb'
        change_positions(model, lambda name, p: (p[0] + 0.25, p[1], p[2]) if name == 'DA_Floor' else p)
        measured = verify_model(self.plan, model)
        result = next(r for r in measured['results'] if r['id'] == '1:room:R1:footprint')
        self.assertEqual(result['status'], 'fail')

    def test_stale_input_or_model_blocks_delivery(self):
        self.write()
        self.assertTrue(run_pipeline(self.source, self.job)['readyToDeliver'])
        self.plan['walls'][0]['height'] += 100
        self.write()
        report = run_pipeline(self.source, self.job, True)
        self.assertFalse(report['readyToDeliver'])
        self.assertTrue(any('源数据' in value for value in report['blockers']))

    def test_actual_vertex_corruption_is_detected_independent_of_metadata(self):
        self.write()
        run_pipeline(self.source, self.job)
        model = self.job / 'model.glb'
        change_positions(model, lambda name, p: (p[0], p[1] * 1.2, p[2]) if name == 'DA_Wall' else p)
        measured = verify_model(self.plan, model)
        self.assertTrue(any(r['status'] == 'fail' and r['id'].endswith(':height') for r in measured['results']))
        self.assertFalse(run_pipeline(self.source, self.job, True)['readyToDeliver'])

    def test_opening_measurement_reads_wall_void_not_declared_size(self):
        self.write()
        run_pipeline(self.source, self.job)
        model = self.job / 'model.glb'
        # Move the actual right edge of the door cutout 100mm; metadata remains unchanged.
        change_positions(model, lambda name, p: (p[0] + 0.1, p[1], p[2])
                         if name == 'DA_Wall' and abs(p[0] + 1.4) < 0.001 else p)
        measured = verify_model(self.plan, model)
        result = next(r for r in measured['results'] if r['id'] == '1:opening:D1:width')
        self.assertEqual(result['status'], 'fail')
        self.assertAlmostEqual(result['measured_mm'], 1000, places=2)

    def test_removed_wall_mesh_is_not_certified(self):
        self.write()
        run_pipeline(self.source, self.job)
        model = self.job / 'model.glb'
        change_positions(model, lambda name, p: (0, 0, 0) if name == 'DA_Wall' else p)
        measured = verify_model(self.plan, model)
        self.assertTrue(measured['issues'])
        self.assertTrue(any(r['status'] != 'pass' for r in measured['results']))

    def test_slanted_walls_measure_along_local_direction(self):
        angle = 0.4
        import math
        for field in ('walls',):
            for wall in self.plan[field]:
                for key in ('start', 'end'):
                    x, y = wall[key]
                    wall[key] = [x * math.cos(angle) - y * math.sin(angle), x * math.sin(angle) + y * math.cos(angle)]
        self.plan['rooms'] = []
        self.plan['columns'] = []
        self.write()
        result = run_pipeline(self.source, self.job)
        self.assertTrue(result['readyToDeliver'], result['blockers'])

    def test_multi_floor_repeated_ids_are_distinguished(self):
        other = copy.deepcopy(self.plan)
        building = {'schema': 'design-agent/building@1', 'units': 'mm', 'floors': [
            {'level': 2, 'elevation': 3000, 'height': 3000, 'plan': other},
            {'level': -1, 'elevation': 0, 'height': 3000, 'plan': self.plan}]}
        self.write(building)
        result = run_pipeline(self.source, self.job)
        self.assertTrue(result['readyToDeliver'], result['blockers'])
        self.assertGreater(result['checks'], 40)


if __name__ == '__main__':
    unittest.main()
