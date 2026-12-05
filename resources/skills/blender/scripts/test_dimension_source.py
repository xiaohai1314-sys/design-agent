# -*- coding: utf-8 -*-
"""dimension_source 加载/转换的纯逻辑单测（不依赖 Blender/bpy）。

跑法：python3 -m unittest test_dimension_source（在本目录下）
或：  python3 test_dimension_source.py
"""
import json
import os
import tempfile
import unittest

from dimension_source import (
    component_params,
    expectations_for_assert,
    load_dimension_source,
    validate_dimension_source,
)

SAMPLE = {
    'schema': 'design-agent/dimension-source@1',
    'project': '示例',
    'unit': 'mm',
    'datum': {'origin': [0, 0, 0], 'elevationBaseMm': 0},
    'storeys': [{'name': 'L1', 'heightMm': 3600, 'elevationMm': 0}],
    'dimensions': [
        {'id': 'storey_h', 'label': '层高', 'expectedMm': 3600, 'toleranceMm': 10,
         'provenance': 'given',
         'measure': {'kind': 'object_dim', 'object': '墙体_南侧_01', 'axis': 'z'}},
        {'id': 'bay_x', 'label': '开间', 'expectedMm': 8400, 'provenance': 'estimated'},
        {'id': 'su_only', 'label': 'SU 测点', 'expectedMm': 100,
         'measure': {'kind': 'group_dim', 'name': '组1', 'host': 'sketchup'}},
    ],
    'components': [
        {'name': '主楼梯', 'component': 'stair',
         'params': {'floor_h': 3600, 'kind': 'double'}, 'origin': [100, 200, 0]},
    ],
}


class TestValidate(unittest.TestCase):
    def test_sample_is_valid(self):
        self.assertEqual(validate_dimension_source(SAMPLE), [])

    def test_wrong_schema_and_unit(self):
        errors = validate_dimension_source({'schema': 'x@0', 'unit': 'm'})
        self.assertTrue(any('schema' in e for e in errors))
        self.assertTrue(any('单位必须为 mm' in e for e in errors))

    def test_duplicate_dimension_id(self):
        bad = dict(SAMPLE)
        bad['dimensions'] = SAMPLE['dimensions'] + [{'id': 'storey_h', 'expectedMm': 1}]
        errors = validate_dimension_source(bad)
        self.assertTrue(any('尺寸 id 重复：storey_h' in e for e in errors))

    def test_missing_expected_mm(self):
        errors = validate_dimension_source(
            {'schema': 'design-agent/dimension-source@1',
             'dimensions': [{'id': 'x'}]})
        self.assertTrue(any('expectedMm' in e for e in errors))


class TestConvert(unittest.TestCase):
    def test_expectations_for_assert(self):
        exps = expectations_for_assert(SAMPLE)
        self.assertEqual(exps[0], {
            'id': 'storey_h', 'label': '层高', 'expected_mm': 3600.0, 'tolerance_mm': 10.0,
            'source': {'kind': 'object_dim', 'object': '墙体_南侧_01', 'axis': 'z'}})
        self.assertNotIn('source', exps[1])
        # measure.host 是 sketchup 的条目在 Blender 侧不带 source（会报 missing，不伪造）
        self.assertNotIn('source', exps[2])

    def test_component_params(self):
        entry = component_params(SAMPLE, '主楼梯')
        self.assertEqual(entry['component'], 'stair')
        self.assertEqual(entry['params']['floor_h'], 3600)
        self.assertEqual(entry['origin'], (100.0, 200.0, 0.0))
        with self.assertRaises(ValueError):
            component_params(SAMPLE, '不存在')


class TestLoadFile(unittest.TestCase):
    def test_roundtrip_and_bad_file(self):
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, 'dimension_source.json')
            with open(path, 'w', encoding='utf-8') as fh:
                json.dump(SAMPLE, fh, ensure_ascii=False)
            data = load_dimension_source(path)
            self.assertEqual(data['project'], '示例')
            with open(path, 'w', encoding='utf-8') as fh:
                json.dump({'schema': 'nope'}, fh)
            with self.assertRaises(ValueError):
                load_dimension_source(path)


if __name__ == '__main__':
    unittest.main()
