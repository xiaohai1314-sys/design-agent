#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""尺寸数据文件加载器（数据源唯一，精度三缺口第 1 项）。

规格 design-agent/dimension-source@1，口径以运行时
src/runtime/tools/dimensionSource.ts 为准：一份 dimension_source.json =
基准（原点/标高基准）+ 楼层表 + 关键尺寸表 + 组件参数区，建模任务的
尺寸只许有这一个源头——组件参数与断言期望都从它读，要改尺寸先改文件。

本模块只做加载与转换（不依赖 bpy），供 dimension_assert.py 与
parametric_components.py 共用：
- load_dimension_source(path)：读文件 + 校验（schema / 单位非毫米 /
  重复 id / 必填字段），带病文件直接报错，不许凑合用；
- expectations_for_assert(data)：转成 dimension_assert 的 EXPECTATIONS
  （measure 规格透传为 source；measure.host 与本宿主不符时不带 source，
  该项在断言里会报 missing，不伪造实测口径）；
- component_params(data, name)：按条目名取 {component, params, origin}。
"""
from __future__ import annotations

import json

SCHEMA = 'design-agent/dimension-source@1'
PROVENANCES = ('given', 'measured', 'estimated')


def _is_number(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def validate_dimension_source(data) -> list:
    """返回问题清单（空 = 合法）。与 TS 侧 parseDimensionSource 同一组规则。"""
    errors = []
    if not isinstance(data, dict):
        return ['尺寸数据文件必须是 JSON 对象']
    if data.get('schema') != SCHEMA:
        errors.append(f"schema 必须是 {SCHEMA}，实际 {data.get('schema')!r}")
    if data.get('unit') is not None and data.get('unit') != 'mm':
        errors.append(f"单位必须为 mm，实际 {data.get('unit')!r}（不做静默换算，先换成毫米再落文件）")
    datum = data.get('datum')
    if datum is not None:
        if not isinstance(datum, dict):
            errors.append('datum 必须是对象')
        else:
            origin = datum.get('origin', [0, 0, 0])
            if (not isinstance(origin, (list, tuple)) or len(origin) != 3
                    or not all(_is_number(v) for v in origin)):
                errors.append('datum.origin 必须是 [x, y, z] 三个有限数（毫米）')
            if not _is_number(datum.get('elevationBaseMm', 0)):
                errors.append('datum.elevationBaseMm 必须是有限数（毫米）')
    seen = set()
    for i, s in enumerate(data.get('storeys') or []):
        if not isinstance(s, dict) or not s.get('name'):
            errors.append(f'storeys[{i}].name 缺失或为空')
            continue
        if s['name'] in seen:
            errors.append(f"楼层名重复：{s['name']}")
        seen.add(s['name'])
        if not _is_number(s.get('heightMm')) or s['heightMm'] <= 0:
            errors.append(f"storeys[{i}]（{s['name']}）.heightMm 必须是正数（毫米）")
        if not _is_number(s.get('elevationMm')):
            errors.append(f"storeys[{i}]（{s['name']}）.elevationMm 必须是有限数（毫米）")
    seen = set()
    for i, d in enumerate(data.get('dimensions') or []):
        if not isinstance(d, dict) or not d.get('id'):
            errors.append(f'dimensions[{i}].id 缺失或为空')
            continue
        if d['id'] in seen:
            errors.append(f"尺寸 id 重复：{d['id']}")
        seen.add(d['id'])
        if not _is_number(d.get('expectedMm')):
            errors.append(f"dimensions[{i}]（{d['id']}）.expectedMm 必须是有限数（毫米）")
        tol = d.get('toleranceMm')
        if tol is not None and (not _is_number(tol) or tol <= 0):
            errors.append(f"dimensions[{i}]（{d['id']}）.toleranceMm 必须是正数（毫米）")
        prov = d.get('provenance')
        if prov is not None and prov not in PROVENANCES:
            errors.append(f"dimensions[{i}]（{d['id']}）.provenance 必须是 given / measured / estimated 之一")
    seen = set()
    for i, c in enumerate(data.get('components') or []):
        if not isinstance(c, dict) or not c.get('name'):
            errors.append(f'components[{i}].name 缺失或为空')
            continue
        if c['name'] in seen:
            errors.append(f"组件条目名重复：{c['name']}")
        seen.add(c['name'])
        if not isinstance(c.get('params'), dict):
            errors.append(f"components[{i}]（{c['name']}）.params 必须是对象")
    return errors


def load_dimension_source(path) -> dict:
    with open(path, 'r', encoding='utf-8') as fh:
        data = json.load(fh)
    errors = validate_dimension_source(data)
    if errors:
        raise ValueError('尺寸数据文件校验失败：' + '；'.join(errors))
    return data


def expectations_for_assert(data) -> list:
    """数据文件的关键尺寸表 → dimension_assert 的 EXPECTATIONS（snake_case）。"""
    out = []
    for d in data.get('dimensions') or []:
        exp = {'id': d['id'], 'label': d.get('label') or d['id'],
               'expected_mm': float(d['expectedMm'])}
        if d.get('toleranceMm') is not None:
            exp['tolerance_mm'] = float(d['toleranceMm'])
        measure = d.get('measure')
        if isinstance(measure, dict):
            host = measure.get('host')
            if host is None or host == 'blender':
                exp['source'] = {k: v for k, v in measure.items() if k != 'host'}
        out.append(exp)
    return out


def expectations_from_file(path) -> list:
    return expectations_for_assert(load_dimension_source(path))


def component_params(data, name) -> dict:
    """按条目名取组件参数；找不到报错，不许退回现编参数。"""
    for c in data.get('components') or []:
        if c.get('name') == name:
            result = {'component': c.get('component'), 'params': dict(c.get('params') or {})}
            if c.get('origin') is not None:
                result['origin'] = tuple(float(v) for v in c['origin'])
            return result
    names = [c.get('name') for c in data.get('components') or []]
    raise ValueError(f'尺寸数据文件里没有组件条目「{name}」（现有：{names}）')


def component_params_from_file(path, name) -> dict:
    return component_params(load_dimension_source(path), name)
