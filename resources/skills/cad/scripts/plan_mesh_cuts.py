"""按 plan 明示的柱区段、扣柱轮廓生成白模几何，单位 mm。"""
import math
from itertools import pairwise

from plan_geom import bbox_of, clip_polygon_to_box, point_in_polygon, polygon_area


def column_box(column):
    x, y = column['center']
    a, b = column['width'] / 2, column['depth'] / 2
    return x - a, y - b, x + a, y + b


def validate_spans(wall, columns, openings):
    """只允许柱子实际覆盖墙厚和墙高的整段扣减。"""
    start, end = wall['start'], wall['end']
    if wall.get('curve') or (start[0] != end[0] and start[1] != end[1]):
        raise ValueError('斜墙或弧墙扣柱需宿主建模')
    axis = 0 if start[0] != end[0] else 1
    sign = 1 if end[axis] > start[axis] else -1
    length = abs(end[axis] - start[axis])
    offset, half = start[1 - axis], wall['thickness'] / 2
    covered = []
    for col in columns:
        box = column_box(col)
        if (col['height'] < wall['height'] or box[1 - axis] > offset - half
                or box[3 - axis] < offset + half):
            continue
        lo, hi = sorted(sign * (box[i] - start[axis]) for i in (axis, axis + 2))
        if hi > 0 and lo < length:
            covered.append((max(lo, 0), min(hi, length)))
    merged = []
    for a, b in sorted(covered):
        if merged and a <= merged[-1][1]:
            merged[-1][1] = max(b, merged[-1][1])
        else:
            merged.append([a, b])
    if merged != wall['column_spans'] or merged == [[0, length]]:
        raise ValueError('扣柱区段与实际柱截面不符或覆盖整墙')
    for a, b in merged:
        for op in openings:
            if op['wall'] == wall['id'] and op['offset'] < b and op['offset'] + op['width'] > a:
                raise ValueError('扣柱区段与洞口 %s 重叠' % op['id'])


def floor_grid(room, columns):
    """按所有边界分格。只保留房间内、柱子外的单元，导出时相邻单元间不封面。"""
    outer = room['polygon']
    cuts = [cut['polygon'] for cut in room['column_cuts']]
    rings = [outer, *cuts]
    for ring in rings:
        if (len(ring) < 4 or not polygon_area(ring)
                or any(a[0] != b[0] and a[1] != b[1] for a, b in zip(ring, ring[1:] + ring[:1]))):
            raise ValueError('仅支持正交扣柱轮廓')
    for cut in cuts:
        x0, y0, x1, y1 = bbox_of(cut)
        if not any(x <= x0 and y <= y0 and u >= x1 and v >= y1 and
                   math.isclose(polygon_area(clip_polygon_to_box(outer, (x, y, u, v))),
                                polygon_area(cut), abs_tol=0.01)
                   for x, y, u, v in map(column_box, columns)):
            raise ValueError('扣柱轮廓与实际柱截面不符')
    xs, ys = [sorted({p[i] for ring in rings for p in ring}) for i in (0, 1)]
    if (len(xs) - 1) * (len(ys) - 1) * sum(map(len, rings)) > 5000000:
        raise ValueError('扣柱轮廓过于复杂')
    cells = set()
    area = 0.0
    for i, (x0, x1) in enumerate(pairwise(xs)):
        for j, (y0, y1) in enumerate(pairwise(ys)):
            mid = ((x0 + x1) / 2, (y0 + y1) / 2)
            inside = point_in_polygon(mid, outer)
            hits = sum(point_in_polygon(mid, poly) for poly in cuts)
            if hits > 1 or (hits and not inside):
                raise ValueError('扣柱轮廓重叠或越界')
            if inside and not hits:
                cells.add((i, j))
                area += (x1 - x0) * (y1 - y0)
    target = polygon_area(outer) - sum(map(polygon_area, cuts))
    if not cells or not math.isclose(area, target, abs_tol=0.01):
        raise ValueError('扣柱后净面积与轮廓不符')
    return xs, ys, cells, area / 1e6
