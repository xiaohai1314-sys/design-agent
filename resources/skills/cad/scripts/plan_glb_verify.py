#!/usr/bin/env python3
"""Read actual exported GLB vertex buffers; never copy source dimensions as measurements."""
import json
import math
import struct
from bisect import bisect_left
from collections import Counter
from pathlib import Path

from plan_curve import expand_curved_walls


def read_meshes(path):
    raw = Path(path).read_bytes()
    if len(raw) < 28 or raw[:4] != b'glTF':
        raise ValueError('不是有效的 GLB 文件')
    version, size = struct.unpack_from('<II', raw, 4)
    if version != 2 or size != len(raw):
        raise ValueError('GLB 版本或文件长度不正确')
    json_len, kind = struct.unpack_from('<II', raw, 12)
    if kind != 0x4E4F534A:
        raise ValueError('GLB 缺 JSON 块')
    doc = json.loads(raw[20:20 + json_len])
    # This exporter emits one untransformed root node per mesh. Unreferenced
    # or transformed buffers are not measurements of the displayed scene.
    nodes = doc.get('nodes', [])
    indices = list(range(len(doc.get('meshes', []))))
    if (doc.get('scene') != 0 or not doc.get('scenes')
            or sorted(doc['scenes'][0].get('nodes', [])) != indices
            or sorted(n.get('mesh', -1) for n in nodes) != indices
            or any(set(n) - {'name', 'mesh'} for n in nodes)):
        raise ValueError('GLB 场景存在缺失、重复或变换过的网格节点')
    pos = 20 + json_len
    bin_len, kind = struct.unpack_from('<II', raw, pos)
    binary = raw[pos + 8:pos + 8 + bin_len]
    if kind != 0x004E4942 or len(binary) != bin_len:
        raise ValueError('GLB 二进制块损坏')
    meta = doc.get('extras', {}).get('designAgent', {})
    origin = meta.get('originMm')
    if not isinstance(origin, list) or len(origin) != 3:
        raise ValueError('GLB 缺少构件测量坐标基准')
    meshes = {}
    for mesh in doc.get('meshes', []):
        if mesh['name'] in meshes:
            raise ValueError('GLB 存在重名网格')
        triangles = []
        for primitive in mesh.get('primitives', []):
            accessor = doc['accessors'][primitive['attributes']['POSITION']]
            view = doc['bufferViews'][accessor['bufferView']]
            if (accessor['componentType'] != 5126 or accessor['type'] != 'VEC3'
                    or primitive.get('mode', 4) != 4 or 'indices' in primitive):
                raise ValueError('不支持的自动建模顶点布局')
            count = accessor['count']
            offset = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
            stride = view.get('byteStride', 12)
            if count <= 0 or count % 3 or offset + (count - 1) * stride + 12 > len(binary):
                raise ValueError('GLB 顶点范围损坏')
            vertices = []
            for i in range(count):
                x, y, z = struct.unpack_from('<fff', binary, offset + i * stride)
                if not all(math.isfinite(v) for v in (x, y, z)):
                    raise ValueError('模型存在非有限坐标')
                vertices.append((x * 1000 + origin[0], -z * 1000 + origin[1], y * 1000))
            triangles.extend(tuple(vertices[i:i + 3]) for i in range(0, count, 3))
        meshes[mesh['name']] = triangles
    if not any(meshes.values()):
        raise ValueError('模型没有实际三角面')
    return doc, meshes, meta


def sub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0])


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def span(points, axis):
    values = [dot(p, axis) for p in points]
    return max(values) - min(values) if values else None


def polygon_area_xy(poly):
    if not isinstance(poly, list) or len(poly) < 3:
        return 0.0
    area = 0.0
    for i in range(len(poly)):
        try:
            x1, y1 = float(poly[i][0]), float(poly[i][1])
            x2, y2 = float(poly[(i + 1) % len(poly)][0]), float(poly[(i + 1) % len(poly)][1])
        except (TypeError, ValueError, IndexError):
            return 0.0
        area += x1 * y2 - x2 * y1
    return abs(area) / 2.0


def empty_span(triangles, origin, direction, sample, lower, upper):
    """Find the actual wall-free interval containing sample using triangle/ray intersections."""
    hits = [lower, upper]
    crossings = []
    for a, b, c in triangles:
        edge1, edge2 = sub(b, a), sub(c, a)
        h = cross(direction, edge2)
        det = dot(edge1, h)
        if abs(det) < 1e-8:
            continue
        inv = 1.0 / det
        s = sub(origin, a)
        u = inv * dot(s, h)
        q = cross(s, edge1)
        v = inv * dot(direction, q)
        if u < -1e-7 or v < -1e-7 or u + v > 1 + 1e-7:
            continue
        distance = inv * dot(edge2, q)
        if distance > sample + 0.01:
            crossings.append((distance, 1 if det > 0 else -1))
        if lower - 0.01 <= distance <= upper + 0.01:
            hits.append(max(lower, min(upper, distance)))
    values = []
    for hit in sorted(hits):
        if not values or hit - values[-1] > 0.01:
            values.append(hit)
    lo = max((h for h in values if h <= sample), default=lower)
    hi = min((h for h in values if h >= sample), default=upper)
    # 相邻墙段共面处，一次穿出和一次穿入相抵。只按距离去重会误判奇偶性。
    # 同一面两片三角形的共享边只能记一次。
    last = {}
    winding = 0
    for distance, sign in sorted(crossings):
        if sign not in last or distance - last[sign] > 0.01:
            winding += sign
            last[sign] = distance
    return None if winding else (lo, hi)


def cut_floor_error(room, columns, triangles, z_base):
    """从网格还原各格的上下表面，检查孔内无面、外缘与洞边封闭。"""
    from plan_mesh_cuts import floor_grid
    xs, ys, cells, _ = floor_grid(room, columns)
    axes = (xs, ys, [z_base, z_base + 20])
    error = 0.0
    faces = Counter()
    edges = Counter()
    for tri in triangles:
        indices = []
        for vertex in tri:
            key = []
            for axis, value in zip(axes, vertex):
                i = bisect_left(axis, value)
                if i == len(axis) or (i and value - axis[i - 1] < axis[i] - value):
                    i -= 1
                error = max(error, abs(axis[i] - value))
                key.append(i)
            indices.append(tuple(key))
        for a, b in zip(indices, indices[1:] + indices[:1]):
            edges[a, b] += 1
        lo = tuple(map(min, zip(*indices)))
        hi = tuple(map(max, zip(*indices)))
        if sorted(b - a for a, b in zip(lo, hi)) != [0, 1, 1]:
            return None
        faces[lo, hi] += 1
    if any(n != 1 or edges[b, a] != 1 for (a, b), n in edges.items()):
        return None
    expected = Counter()
    for i, j in cells:
        for k in (0, 1):
            expected[(i, j, k), (i + 1, j + 1, k)] += 2
            if (i + 2 * k - 1, j) not in cells:
                expected[(i + k, j, 0), (i + k, j + 1, 1)] += 2
            if (i, j + 2 * k - 1) not in cells:
                expected[(i, j + k, 0), (i + 1, j + k, 1)] += 2
    return error if faces == expected else None


def iter_plans(data):
    if data.get('schema') == 'design-agent/building@1':
        for index, floor in enumerate(data['floors']):
            yield str(floor.get('level', index + 1)), float(floor['elevation']), floor['plan']
    else:
        yield str(data.get('level', 1)), 0.0, data


def verify_model(data, model_path):
    doc, meshes, meta = read_meshes(model_path)
    records = {}
    for obj in meta.get('objects', []):
        key = (str(obj['level']), obj['kind'], str(obj['id']))
        if key in records:
            raise ValueError('模型构件编号重复：%s' % (key,))
        grouped = {}
        for material, (start, end) in obj.get('ranges', {}).items():
            triangles = meshes.get(material, [])
            if not 0 <= start < end <= len(triangles):
                raise ValueError('构件三角面范围损坏')
            grouped[material] = triangles[start:end]
        records[key] = grouped
    results, expectations, issues = [], [], []
    measurements = {'status': 'ok', 'floors': []}

    def check(key, label, expected, measured, tolerance=5.0):
        deviation = None if measured is None else measured - expected
        status = 'missing' if measured is None else ('pass' if abs(deviation) <= tolerance else 'fail')
        results.append({'id': key, 'label': label, 'expected_mm': expected,
                        'measured_mm': measured, 'deviation_mm': deviation,
                        'tolerance_mm': tolerance, 'status': status})
        expectations.append({'id': key, 'label': label, 'expectedMm': expected,
                             'toleranceMm': tolerance, 'provenance': 'given'})

    for level, z_base, plan in iter_plans(data):
        walls, openings = expand_curved_walls(plan['walls'], plan.get('openings', []))
        measured_floor = {'level': level, 'walls': [], 'openings': [], 'columns': [], 'rooms': []}
        wall_geometry = {}
        column_mesh = [tri for col in plan.get('columns', [])
                       for tri in records.get((level, 'column', str(col['id'])), {}).get('DA_Column', [])]
        structural_points = []
        for wall in walls:
            wall_id = str(wall['id'])
            key = '%s:wall:%s' % (level, wall_id)
            tris = records.get((level, 'wall', wall_id), {}).get('DA_Wall', [])
            points = [p for tri in tris for p in tri]
            dx = wall['end'][0] - wall['start'][0]
            dy = wall['end'][1] - wall['start'][1]
            length = math.hypot(dx, dy)
            direction = (dx / length, dy / length, 0)
            normal = (-direction[1], direction[0], 0)
            dims = [span(points, axis) for axis in (direction, normal, (0, 0, 1))]
            # 墙端被柱占用时，实际墙网格比设计轴线短。另验每个缺口，防止把短墙误当作扣柱。
            cuts = wall.get('column_spans') or []
            left = cuts[0][1] if cuts and cuts[0][0] == 0 else 0
            right = cuts[-1][0] if cuts and cuts[-1][1] == length else length
            for i, (a, b) in enumerate(cuts):
                origin = (*wall['start'], z_base + wall['height'] * 0.973)
                gap = empty_span(tris, origin, direction, (a + b) / 2, 0, length)
                for k, target in enumerate((a, b)):
                    check('%s:cut:%s:%s' % (key, i, k), '墙 %s 扣柱 %s 边界 %s' % (wall_id, i, k),
                          target, gap[k] if gap else None, 0.5)
            for name, target, actual in zip(('length', 'thickness', 'height'),
                                            (right - left, wall['thickness'], wall['height']), dims):
                check(key + ':' + name, '墙 %s %s' % (wall_id, name), target, actual)
            for name, axis, target in (
                    ('along_origin', direction, dot((*wall['start'], z_base), direction) + left),
                    ('normal_origin', normal, dot((*wall['start'], z_base), normal)),
                    ('base_z', (0, 0, 1), z_base)):
                values = [dot(point, axis) for point in points]
                measured = None if not values else ((min(values) + max(values)) / 2
                           if name == 'normal_origin' else min(values))
                check(key + ':' + name, '墙 %s %s' % (wall_id, name), target, measured)
            structural_points.extend(points)
            volume = sum(dot(a, cross(b, c)) / 6 for a, b, c in tris) / 1e9
            measured_floor['walls'].append({'id': wall_id, 'length': dims[0] or 0,
                                           'thickness': dims[1] or 0, 'height': dims[2] or 0,
                                           'volume_m3': abs(volume)})
            if cuts:
                measured_floor['walls'][-1]['length_basis'] = 'wall_mesh'
            wall_geometry[wall_id] = (wall, direction, tris)
        counts = Counter(o['id'] for o in openings)
        for opening in openings:
            wall, direction, tris = wall_geometry[str(opening['wall'])]
            width, height = float(opening['width']), float(opening['height'])
            offset, sill = float(opening['offset']), float(opening.get('sill', 0))
            sx, sy = wall['start']
            along = (sx, sy, z_base + sill + height * 0.413)
            # 紧贴柱边的门窗以真实柱面为洞口边界，不能把墙的扣柱空段量进净宽。
            solids = tris + column_mesh if wall.get('column_spans') else tris
            gap = empty_span(solids, along, direction, offset + width * 0.371,
                             0, math.dist(wall['start'], wall['end']))
            up = (sx + direction[0] * (offset + width * 0.371),
                  sy + direction[1] * (offset + width * 0.371), z_base)
            vertical = empty_span(solids, up, (0, 0, 1), sill + height * 0.413, 0, wall['height'])
            actual = {'width': gap[1] - gap[0] if gap else None,
                      'offset': gap[0] if gap else None,
                      'height': vertical[1] - vertical[0] if vertical else None,
                      'sill': vertical[0] if vertical else None}
            part = opening['id'] if counts[opening['id']] == 1 else '%s:%s' % (opening['id'], opening['wall'])
            for name, target in (('width', width), ('offset', offset), ('height', height), ('sill', sill)):
                check('%s:opening:%s:%s' % (level, part, name),
                      '洞口 %s %s' % (opening['id'], name), target, actual[name])
            measured_floor['openings'].append({'id': opening['id'], 'wall': opening['wall'], **actual})
        for column in plan.get('columns', []):
            tris = records.get((level, 'column', str(column['id'])), {}).get('DA_Column', [])
            points = [p for tri in tris for p in tri]
            measured = {'id': column['id']}
            for name, axis in (('width', (1, 0, 0)), ('depth', (0, 1, 0)), ('height', (0, 0, 1))):
                value = span(points, axis)
                check('%s:column:%s:%s' % (level, column['id'], name),
                      '柱 %s %s' % (column['id'], name), column[name], value)
                measured[name] = value or 0
            measured_floor['columns'].append(measured)
            for name, index, target in (('center_x', 0, column['center'][0]),
                                        ('center_y', 1, column['center'][1]), ('base_z', 2, z_base)):
                values = [point[index] for point in points]
                value = None if not values else (min(values) if name == 'base_z' else (min(values) + max(values)) / 2)
                check('%s:column:%s:%s' % (level, column['id'], name),
                      '柱 %s %s' % (column['id'], name), target, value)
            structural_points.extend(points)
        for stair in plan.get('stairs', []):
            sid = str(stair.get('id'))
            risers, riser_height = stair.get('risers'), stair.get('riser_height')
            storey_height = (plan.get('storey') or {}).get('height')
            flights = stair.get('flights') if isinstance(stair.get('flights'), list) else []
            steps = [step for flight in flights if isinstance(flight, dict) for step in (flight.get('steps') or []) if isinstance(step, dict)]
            landings = [landing for landing in (stair.get('landings') or []) if isinstance(landing, dict)]
            numeric = lambda value: isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))
            info_ok = (
                numeric(risers) and float(risers) > 0
                and numeric(riser_height) and float(riser_height) > 0
                and numeric(storey_height) and float(storey_height) > 0
                and bool(steps)
            )
            check('%s:stair:%s:structure' % (level, sid), '楼梯 %s 级数/级高/踏步信息完整' % sid,
                  1, 1 if info_ok else None, 0)
            tris = records.get((level, 'stair', sid), {}).get('DA_Stair', [])
            points = [point for tri in tris for point in tri]
            check('%s:stair:%s:mesh_present' % (level, sid), '楼梯 %s 成品网格存在' % sid,
                  1, 1 if points else None, 0)
            if not info_ok:
                continue
            risers = int(round(float(risers)))
            riser_height = float(riser_height)
            storey_height = float(storey_height)
            check('%s:stair:%s:total_rise' % (level, sid), '楼梯 %s 总升高（级数×级高）' % sid,
                  storey_height, float(risers) * riser_height, 3.0)
            stair_type = stair.get('type')
            if stair_type not in ('double', 'straight'):
                stair_type = 'double' if len(flights) >= 2 else 'straight'
            if stair_type == 'double':
                if risers % 2:
                    check('%s:stair:%s:risers_even' % (level, sid), '楼梯 %s 双跑级数为偶数' % sid, 1, 0, 0)
                per = risers // 2
                expected_flights = 2
                expected_counts = [max(0, per - 1), max(0, per - 1)]
                expected_tops = [riser_height * i for i in range(1, per)] + [riser_height * i for i in range(per + 1, risers)]
            else:
                expected_flights = 1
                expected_counts = [max(0, risers - 1)]
                expected_tops = [riser_height * i for i in range(1, risers)]
            check('%s:stair:%s:flight_count' % (level, sid), '楼梯 %s 梯段数量' % sid,
                  expected_flights, len(flights), 0)
            check('%s:stair:%s:step_count' % (level, sid), '楼梯 %s 踏步总数' % sid,
                  sum(expected_counts), len(steps), 0)
            offset = 0
            for flight_index in range(expected_flights):
                actual_steps = []
                if flight_index < len(flights) and isinstance(flights[flight_index], dict):
                    actual_steps = [step for step in (flights[flight_index].get('steps') or []) if isinstance(step, dict)]
                expected_count = expected_counts[flight_index]
                check('%s:stair:%s:flight%s_count' % (level, sid, flight_index + 1),
                      '楼梯 %s 第 %d 跑踏步数' % (sid, flight_index + 1), expected_count, len(actual_steps), 0)
                expected_slice = expected_tops[offset:offset + expected_count]
                offset += expected_count
                if expected_slice and len(actual_steps) == len(expected_slice):
                    deviation = max(abs(float(step.get('z1', 0)) - expected) for step, expected in zip(actual_steps, expected_slice))
                    measured = round(deviation, 1)
                else:
                    measured = None
                check('%s:stair:%s:flight%s_sequence' % (level, sid, flight_index + 1),
                      '楼梯 %s 第 %d 跑步高序列' % (sid, flight_index + 1), 0, measured, 2.0)
            invalid_steps = [
                step for step in steps
                if polygon_area_xy(step.get('polygon')) < 100.0
                or float(step.get('z1', 0)) <= float(step.get('z0', 0)) + 1.0
            ]
            check('%s:stair:%s:steps_valid' % (level, sid), '楼梯 %s 踏步几何有效' % sid,
                  1, 1 if not invalid_steps else 0, 0)
            if stair_type == 'double':
                per = risers // 2
                expected_landing_top = riser_height * per
                landing_top = float(landings[0].get('z1', 0)) if landings else None
                check('%s:stair:%s:landing_count' % (level, sid), '楼梯 %s 中间平台数量' % sid,
                      1, len(landings), 0)
                check('%s:stair:%s:landing_top' % (level, sid), '楼梯 %s 中间平台标高' % sid,
                      expected_landing_top, landing_top, 3.0)
                landing_valid = bool(landings) and all(
                    polygon_area_xy(landing.get('polygon')) >= 100.0
                    and float(landing.get('z1', 0)) > float(landing.get('z0', 0)) + 1.0
                    for landing in landings
                )
                check('%s:stair:%s:landing_valid' % (level, sid), '楼梯 %s 中间平台几何有效' % sid,
                      1, 1 if landing_valid else 0, 0)
            last_top = max(float(step.get('z1', 0)) for step in steps)
            check('%s:stair:%s:last_step' % (level, sid), '楼梯 %s 末级踏步距楼面' % sid,
                  storey_height, last_top + riser_height, 3.0)
            if points:
                check('%s:stair:%s:mesh_last_step' % (level, sid), '楼梯 %s 成品网格最高踏步' % sid,
                      last_top, max(point[2] for point in points) - z_base, 2.0)
                expected_levels = [float(step.get('z1', 0)) for step in steps] + [float(landing.get('z1', 0)) for landing in landings]
                horizontal_levels = []
                for a, b, c in tris:
                    if abs(a[2] - b[2]) <= 0.5 and abs(b[2] - c[2]) <= 0.5:
                        horizontal_levels.append(a[2] - z_base)
                matched = sum(1 for top in expected_levels if any(abs(face - top) <= 1.0 for face in horizontal_levels))
                check('%s:stair:%s:mesh_top_faces' % (level, sid), '楼梯 %s 成品网格踏面/平台顶面' % sid,
                      len(expected_levels), matched, 0)
        for room in plan.get('rooms', []):
            if room.get('type') in ('void', 'stair'):
                continue
            grouped = records.get((level, 'room', str(room['id'])), {})
            triangles = grouped.get('DA_Floor', []) + grouped.get('DA_FloorTile', [])
            area = sum(max(0, cross(sub(b, a), sub(c, a))[2]) / 2 for a, b, c in triangles) / 1e6
            points = [p for triangle in triangles for p in triangle]
            polygon = room['polygon']
            footprint_error = None
            if room.get('column_cuts'):
                footprint_error = cut_floor_error(room, plan['columns'], triangles, z_base)
            elif points and polygon:
                footprint_error = max(
                    max(min(math.dist(p[:2], q[:2]) for q in points) for p in polygon),
                    max(min(math.dist(p[:2], q[:2]) for q in polygon) for p in points))
            check('%s:room:%s:footprint' % (level, room['id']),
                  '房间 %s 地面轮廓定位偏差' % room['id'], 0, footprint_error, 0.5 if room.get('column_cuts') else 5.0)
            check('%s:room:%s:base_z' % (level, room['id']),
                  '房间 %s 地面标高' % room['id'], z_base, min((p[2] for p in points), default=None))
            target = float(room['area_m2'])
            if not triangles or abs(area - target) > max(0.05, target * 0.02):
                issues.append('第 %s 层房间 %s 地面面积：源 %.3f㎡ / 网格 %.3f㎡' %
                              (level, room['id'], target, area))
            measured_floor['rooms'].append({'id': room['id'], 'name': room.get('name', ''), 'area_m2': area})
        if structural_points:
            measured_floor['bounds_mm'] = {
                'width': span(structural_points, (1, 0, 0)),
                'depth': span(structural_points, (0, 1, 0)),
            }
        measurements['floors'].append(measured_floor)
    from plan_verify import compare
    compare_input = measurements if data.get('schema') == 'design-agent/building@1' else measurements['floors'][0]
    _, comparison_issues = compare(data, compare_input, strict_coverage=True)
    issues.extend(comparison_issues)
    for material, triangles in meshes.items():
        if any(math.sqrt(dot(cross(sub(b, a), sub(c, a)), cross(sub(b, a), sub(c, a)))) < 0.001
               for a, b, c in triangles):
            issues.append('材质 %s 含退化三角面' % material)
    return {'results': results, 'expectations': expectations, 'measure': compare_input,
            'issues': list(dict.fromkeys(issues)), 'triangles': sum(len(t) for t in meshes.values())}
