#!/usr/bin/env python3
"""Deterministic plan -> GLB -> actual mesh measurement, with bounded derived-data repairs."""
import argparse
import copy
import hashlib
import json
import math
import struct
from pathlib import Path

from plan_core import polygon_area, validate_plan
from plan_geom import bbox_of, clip_polygon_to_box
from plan_mesh_cuts import floor_grid, validate_spans
from plan_export_glb import export_plan_or_building_to_glb
from plan_glb_verify import iter_plans, verify_model
from plan_quantity import height_info
from plan_storey import building_elevation_conflicts
import plan_original_check


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False), encoding='utf-8')


def finite(value):
    return type(value) in (float, int) and math.isfinite(value)


def matches_stair_start(room, cut, stairs):
    stair = next((s for s in stairs if s.get('id') and s['id'] == cut.get('stair')), None)
    if not stair or not stair.get('hole') or not any(f.get('steps') for f in stair.get('flights', [])):
        return False
    box = bbox_of(stair['hole'])
    if not math.isclose(polygon_area(stair['hole']), (box[2] - box[0]) * (box[3] - box[1]), abs_tol=1e-6):
        return False
    expected = clip_polygon_to_box(room['polygon'], box)
    actual = cut.get('polygon') or []
    if len(expected) != len(actual) or polygon_area(expected) <= 0:
        return False
    # 裁剪结果的起点与绕向可能不同，浮点运算也会引入微小误差。
    for start, p in enumerate(actual):
        if math.dist(p, expected[0]) <= 1e-6:
            for direction in (1, -1):
                if all(math.dist(q, actual[(start + i * direction) % len(actual)]) <= 1e-6
                       for i, q in enumerate(expected)):
                    return True
    return False


def prepare_source(data):
    data = copy.deepcopy(data)
    repairs, blockers, assumptions = [], [], []
    if not isinstance(data, dict) or data.get('schema') not in ('design-agent/plan@1', 'design-agent/building@1'):
        return data, [], ['只接受 plan@1 或 building@1'], []
    if data.get('units', 'mm') != 'mm':
        return data, [], ['自动建模输入必须统一为毫米；禁止猜单位'], []
    if data.get('schema') == 'design-agent/building@1':
        floors = data.get('floors')
        if not isinstance(floors, list) or not floors:
            return data, [], ['building.json 没有楼层'], []
        if any(not isinstance(f, dict) or not isinstance(f.get('plan'), dict) for f in floors):
            return data, [], ['楼层缺有效 plan 数据'], []
        levels = [str(f.get('level')) for f in floors]
        if len(set(levels)) != len(levels) or 'None' in levels:
            blockers.append('楼层编号缺失或重复')
        if any(not finite(f.get('elevation')) for f in floors):
            return data, [], ['多层数据缺明确标高'], []
        if len({f['elevation'] for f in floors}) != len(floors):
            blockers.append('楼层标高重复，不能将不同楼层叠在同一高度')
        floors.sort(key=lambda f: f['elevation'])
        for conflict in building_elevation_conflicts(data):
            blockers.append(conflict['message'])
    for level, elevation, plan in iter_plans(data):
        prefix = '第 %s 层：' % level
        if plan.get('units', 'mm') != 'mm':
            blockers.append(prefix + '单位不是毫米')
        height = (plan.get('storey') or {}).get('height')
        for field in ('walls', 'openings', 'columns', 'rooms'):
            rows = plan.get(field, [])
            if not isinstance(rows, list):
                blockers.append(prefix + field + ' 必须是数组')
                continue
            seen, unique = {}, []
            for row in rows:
                if not isinstance(row, dict):
                    blockers.append(prefix + field + ' 存在无效构件')
                    continue
                object_id = row.get('id')
                if not isinstance(object_id, str) or not object_id.strip():
                    blockers.append(prefix + field + ' 存在缺编号构件')
                    continue
                if object_id in seen:
                    if row == seen[object_id]:
                        repairs.append(prefix + '移除完全重复的 %s %s' % (field, object_id))
                    else:
                        blockers.append(prefix + '同编号构件定义冲突：' + object_id)
                    continue
                # Compare the original definitions, before filling in inherited fields.
                seen[object_id] = row.copy()
                unique.append(row)
                if field in ('walls', 'columns') and row.get('height') is None and height:
                    row['height'] = height
                    repairs.append(prefix + object_id + ' 继承已有明确层高')
                if (field in ('walls', 'columns') and str(row.get('height_source') or '').strip().lower() == 'storey'
                        and finite(height) and finite(row.get('height')) and abs(float(row['height']) - float(height)) > 1):
                    blockers.append(prefix + object_id + ' 高度 %s mm 与层高 %s mm 不一致（来源 storey），请同步后再验收' % (
                        int(round(float(row['height']))), int(round(float(height)))))
                if field == 'rooms' and len(row.get('polygon') or []) >= 3:
                    if row.get('type') not in ('void', 'stair'):
                        area = abs(polygon_area(row['polygon'])) / 1e6
                        if row.get('column_cuts'):
                            try:
                                area = floor_grid(row, plan['columns'])[3]
                            except (KeyError, TypeError, ValueError, IndexError) as error:
                                blockers.append(prefix + object_id + ' 地面需宿主精确扣减：' + str(error))
                                continue
                        if row.get('stair_cuts'):
                            # 单层梯段从本层起步，楼梯洞只扣上层地面。须能对应到真实梯段。
                            for cut in row['stair_cuts']:
                                if (data['schema'] != 'design-agent/plan@1'
                                        or not matches_stair_start(row, cut, plan.get('stairs', []))):
                                    blockers.append(prefix + object_id + ' 楼梯洞与本层梯段无法核对，须走宿主精确扣减')
                        label_area = row.get('label_area_m2')
                        if isinstance(label_area, (int, float)) and label_area > 0 and abs(area - label_area) > max(0.05, label_area * 0.02):
                            blockers.append(prefix + object_id + ' 轮廓面积与图纸标注冲突，须诊断轮廓，不能改标注')
                        if not isinstance(row.get('area_m2'), (int, float)) or abs(row['area_m2'] - area) > 0.001:
                            row['area_m2'] = area
                            repairs.append(prefix + object_id + ' 按现有轮廓重算派生面积')
                if field == 'openings':
                    if row.get('type') == 'door' and row.get('sill') is None:
                        row['sill'] = 0
                        repairs.append(prefix + object_id + ' 门洞按落地语义补 sill=0')
                    if row.get('type') not in ('door', 'window', 'passage'):
                        blockers.append(prefix + object_id + ' 洞口类型不明确')
                    for key in ('width', 'height', 'offset', 'sill'):
                        value = row.get(key)
                        if not finite(value) or value < 0:
                            blockers.append(prefix + object_id + ' 缺合法的 ' + key)
                    if ((finite(row.get('width')) and row['width'] <= 1)
                            or (finite(row.get('height')) and row['height'] < 100)):
                        blockers.append(prefix + object_id + ' 洞口尺寸不足以生成有效几何')
                    if (finite(height) and finite(row.get('sill')) and finite(row.get('height'))
                            and row['sill'] + row['height'] > float(height) + 1):
                        blockers.append(prefix + object_id + ' 洞口顶超出层高（层高 %s mm），需裁决后重新验收' % int(round(float(height))))
            plan[field] = unique
        if blockers:
            continue
        try:
            blockers.extend(prefix + issue for issue in validate_plan(plan))
        except (KeyError, TypeError, ValueError, OverflowError) as error:
            blockers.append(prefix + '数据不完整：' + str(error))
            continue
        by_wall = {}
        for opening in plan.get('openings', []):
            wall = next((w for w in plan['walls'] if w['id'] == opening.get('wall')), None)
            if wall:
                length = math.dist(wall['start'], wall['end'])
                if opening['offset'] + opening['width'] > length + 0.01 and not wall.get('curve'):
                    blockers.append(prefix + opening['id'] + ' 洞口超出墙长，不能擅改给定尺寸')
                for other in by_wall.setdefault(wall['id'], []):
                    if all(min(opening[k] + opening[d], other[k] + other[d]) > max(opening[k], other[k])
                           for k, d in [('offset', 'width'), ('sill', 'height')]):
                        blockers.append(prefix + opening['id'] + ' 与 ' + other['id'] + ' 洞口重叠')
                by_wall[wall['id']].append(opening)
        for wall in plan.get('walls', []):
            if wall.get('column_spans'):
                try:
                    validate_spans(wall, plan['columns'], plan['openings'])
                except (KeyError, TypeError, ValueError, IndexError) as error:
                    blockers.append(prefix + wall['id'] + ' 无法精确扣柱：' + str(error))
        # The legacy GLB exporter does not cut upper slabs; do not certify stairs through solid slabs.
        if data['schema'] == 'design-agent/building@1' and (plan.get('stairs') or any(
                r.get('type') in ('void', 'stair') for r in plan['rooms'])):
            blockers.append(prefix + '多层楼梯或挑空涉及楼板开洞，需走宿主建模')
        assumptions.extend(prefix + str(note) for note in plan.get('assumptions', []))
        assumptions.extend(prefix + '提取警告：' + str(note) for note in plan.get('warnings', []))
    return data, repairs, list(dict.fromkeys(blockers)), assumptions



def pending_height_confirmations(data):
    """关键尺寸状态统一口径：层高仍为默认值/待确认时只允许预览，正式交付必须阻断。"""
    confirmations = []
    if not isinstance(data, dict) or data.get('schema') not in ('design-agent/plan@1', 'design-agent/building@1'):
        return confirmations
    for level, _elevation, plan in iter_plans(data):
        height, source, status = height_info(plan)
        if height is None:
            confirmations.append('第 %s 层：缺少明确层高，仅可预览，不能正式交付' % level)
        elif status != 'confirmed' or source == 'default':
            confirmations.append(
                '第 %s 层：层高 %s mm 待确认（来源 %s），仅可预览，确认层高后才能正式交付'
                % (level, int(round(float(height))), source)
            )
    return confirmations


def run_pipeline(source, job_dir, verify_only=False):
    source, job_dir = Path(source).resolve(), Path(job_dir).resolve()
    model = job_dir / 'model.glb'
    prepared = job_dir / 'source.plan.json'
    report_path = job_dir / 'modeling' / 'automatic.json'
    contents = source.read_bytes()
    input_hash = hashlib.sha256(contents).hexdigest()
    raw = json.loads(contents.decode('utf-8-sig'),
                     parse_constant=lambda value: (_ for _ in ()).throw(ValueError('非法数值 ' + value)))
    data, repairs, blockers, assumptions = prepare_source(raw)
    pending_confirmations = pending_height_confirmations(data)
    if isinstance(data, dict) and data.get('schema') == 'design-agent/building@1':
        assumptions.extend(str(note) for note in data.get('assumptions', []))
    # 原图独立核对：重新提取原始 DWG/DXF 的洞口基线，拦截从提取结果里删窗/改尺寸等模型与源数据自洽但原图不一致的情况
    original_check = None
    delivery_blockers = []
    if not blockers:
        try:
            original_check = plan_original_check.check_data(data)
            for issue in original_check.get('issues') or []:
                if issue.get('severity') == 'error':
                    message = '原图独立核对：' + str(issue.get('message') or issue.get('kind'))
                    if issue.get('kind') == 'original_unverified':
                        # 已记录原图来源但核对失败：模型仍可预览，正式交付须恢复原图或提供可验证的同版基线
                        delivery_blockers.append(message)
                    else:
                        blockers.append(message)
            for skipped in original_check.get('skipped') or []:
                if skipped.get('blocking'):
                    continue
                assumptions.append('原图独立核对未执行：' + str(skipped.get('reason')))
        except Exception as error:
            if plan_original_check.has_recorded_source(data):
                delivery_blockers.append(
                    '原图独立核对：已记录原图来源但核对过程失败：%s。请恢复原图或提供可验证的同版基线后重新复验' % error
                )
            else:
                assumptions.append('原图独立核对未执行：' + str(error))
    if verify_only:
        previous = json.loads(report_path.read_text(encoding='utf-8'))
        if previous.get('readyToDeliver') is not True or previous.get('blockers') != []:
            blockers.append('上次自动验收未通过，请重新构建')
        if any(previous.get(k) != str(p) for k, p in (
                ('inputPath', source), ('sourcePath', prepared), ('modelPath', model))):
            blockers.append('验收报告与本次源数据或成品路径不一致')
        if (previous.get('inputSha256') != input_hash or previous.get('sourceSha256') != sha256(prepared)
                or data != json.loads(prepared.read_text(encoding='utf-8'))):
            blockers.append('源数据已修改，必须重新自动构建与验收')
        if previous.get('modelSha256') != sha256(model):
            blockers.append('模型在验收后已修改，必须重新自动构建与验收')
    elif not blockers:
        write_json(prepared, data)
        export_plan_or_building_to_glb(prepared, model)
    verified = None
    if not blockers:
        try:
            verified = verify_model(data, model)
            blockers.extend(verified['issues'])
            blockers.extend('%s：%s' % (r['label'], r['status']) for r in verified['results'] if r['status'] != 'pass')
            if not verified['results']:
                blockers.append('没有实际尺寸实测结果')
        except (ValueError, KeyError, TypeError, IndexError, struct.error) as error:
            blockers.append('成品网格实测失败：' + str(error))
    preview_ready = not blockers
    if blockers:
        next_step = 'repair_source_or_use_host'
    elif delivery_blockers:
        next_step = 'restore_original_source'
    elif pending_confirmations:
        next_step = 'confirm_height'
    else:
        next_step = 'deliver'
    if blockers and any('COVERAGE_GAP:' in b or 'UNMAPPED_SUSPECT:' in b for b in blockers):
        # 仅对确实存在图层疑点的任务提示复核底图，不依据天正类名推断某个构件缺失。
        if any('天正（Tangent）自定义对象' in note for note in assumptions):
            next_step = 'review_tangent_source'
            blockers.append('图层覆盖未通过且源图有天正对象读取警告。先核对楼层与图层映射，检查是否有天正“图形导出”的 T3 普通 DWG 副本可重新提取。')
    all_blockers = list(dict.fromkeys(blockers + delivery_blockers + pending_confirmations))
    report = {
        'schema': 'design-agent/automatic-model@1', 'inputPath': str(source),
        'inputSha256': input_hash, 'sourcePath': str(prepared),
        'sourceSha256': sha256(prepared) if prepared.exists() else None,
        'modelPath': str(model), 'modelSha256': sha256(model) if model.exists() else None,
        'readyToDeliver': preview_ready and not pending_confirmations and not delivery_blockers,
        'previewReady': preview_ready,
        'previewOnly': preview_ready and bool(pending_confirmations or delivery_blockers),
        'deliveryBlockers': delivery_blockers,
        'pendingConfirmations': pending_confirmations,
        'blockers': all_blockers,
        'repairs': repairs, 'assumptions': assumptions,
        'scope': '图纸结构白模：按平面数据核对墙体、洞口、柱和房间地面网格；不等于原图识别准确、照片还原、施工深化或视觉验收',
        'nextStep': next_step,
        'checks': len(verified['results']) if verified else 0,
        'triangles': verified['triangles'] if verified else 0,
        **({'originalCheck': {
            'ok': original_check['ok'],
            'status': original_check.get('status'),
            'blocking': bool(original_check.get('unverified')),
            'summary': original_check.get('summary'),
            'issues': original_check.get('issues') or [],
            'unverified': original_check.get('unverified') or [],
            'skipped': original_check.get('skipped') or [],
        }} if original_check else {}),
    }
    if not verify_only:
        if original_check:
            write_json(job_dir / 'acceptance' / 'original-check.json', original_check)
        if verified:
            if assumptions:
                for entry in verified['expectations']:
                    entry['provenance'] = 'estimated'
            write_json(job_dir / 'acceptance' / 'dimensions.json', {'results': verified['results']})
            write_json(job_dir / 'measure.json', verified['measure'])
            write_json(job_dir / 'dimension_source.json', {
                'schema': 'design-agent/dimension-source@1', 'unit': 'mm',
                'dimensions': verified['expectations'], 'storeys': [], 'components': [],
            })
        write_json(report_path, report)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', required=True)
    parser.add_argument('--job-dir', required=True)
    parser.add_argument('--verify-only', action='store_true')
    args = parser.parse_args()
    try:
        report = run_pipeline(args.input, args.job_dir, args.verify_only)
    except (OSError, ValueError, KeyError, TypeError, ArithmeticError, AttributeError, IndexError) as error:
        report = {'readyToDeliver': False, 'blockers': [str(error)], 'nextStep': 'repair_source_or_use_host'}
    print(json.dumps(report, ensure_ascii=False, allow_nan=False))
    raise SystemExit(0 if report['readyToDeliver'] else 1)


if __name__ == '__main__':
    main()
