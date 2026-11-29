#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""弧形墙识别：把墙层上的弧线（ARC / CIRCLE / 圆弧多段线）两两配对，得到带厚度的弧形墙。

plan_wall.pair_wall_lines 只处理直线：两条平行线、间距在墙厚范围内才成对。
弧形墙的同心弧线是逐点弯曲的，离散成短直线后既不平移也不平行，会被整体丢掉。
这里用最小二乘把每条弧线拟合回圆心/半径，同心且半径差在墙厚范围内的两条弧线配成一段弧形墙，
输出中心线圆弧（圆心、半径、起止角、方向），下游按弦长采样即可建墙。
"""
import math

MIN_SWEEP_DEG = 12.0
MAX_FIT_ERROR_RATIO = 0.02
MIN_ARC_LENGTH = 300.0


def _solve3(m, v):
    """3x3 线性方程组（高斯消元，部分主元）。返回 None 表示奇异。"""
    a = [list(row) + [v[i]] for i, row in enumerate(m)]
    for col in range(3):
        pivot = max(range(col, 3), key=lambda r: abs(a[r][col]))
        if abs(a[pivot][col]) < 1e-12:
            return None
        a[col], a[pivot] = a[pivot], a[col]
        pv = a[col][col]
        for r in range(col + 1, 3):
            factor = a[r][col] / pv
            if factor == 0:
                continue
            for c in range(col, 4):
                a[r][c] -= factor * a[col][c]
    out = [0.0, 0.0, 0.0]
    for r in range(2, -1, -1):
        total = a[r][3] - sum(a[r][c] * out[c] for c in range(r + 1, 3))
        out[r] = total / a[r][r]
    return out


def fit_circle(points):
    """最小二乘拟合圆：x²+y² + Dx + Ey + F = 0。返回 (cx, cy, r, max_error) 或 None。"""
    if len(points) < 3:
        return None
    sx = sy = sxx = syy = sxy = sxz = syz = sz = 0.0
    for x, y in points:
        z = x * x + y * y
        sx += x
        sy += y
        sxx += x * x
        syy += y * y
        sxy += x * y
        sxz += x * z
        syz += y * z
        sz += z
    n = float(len(points))
    solved = _solve3(
        [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]],
        [-sxz, -syz, -sz],
    )
    if not solved:
        return None
    d, e, f = solved
    cx, cy = -d / 2.0, -e / 2.0
    r2 = cx * cx + cy * cy - f
    if r2 <= 0:
        return None
    r = math.sqrt(r2)
    if r > 1e7:
        return None
    max_err = max(abs(math.hypot(x - cx, y - cy) - r) for x, y in points)
    return cx, cy, r, max_err


def arc_from_record(record, cfg):
    """把一条墙层记录识别成圆弧；不是圆弧返回 None。"""
    points = record.get("points") or []
    if len(points) < 4:
        return None
    closed = bool(record.get("closed"))
    kind = str(record.get("type") or "").upper()
    if kind in ("LINE", "SOLID", "TRACE", "3DFACE", "HATCH"):
        return None
    # 圆弧图元离散后点很密；普通多段线（矩形、折线）点数少，四点多段线甚至能拟合出外接圆，
    # 这里用点数把「离散的圆弧」和「折线」区分开
    if kind not in ("ARC", "CIRCLE", "ELLIPSE") and len(points) < 8:
        return None
    length = float(record.get("length") or 0.0)
    if length <= 0:
        length = sum(math.dist(points[i], points[i + 1]) for i in range(len(points) - 1))
    if length < MIN_ARC_LENGTH:
        return None

    fitted = fit_circle(points)
    if not fitted:
        return None
    cx, cy, radius, max_err = fitted
    if radius < 300.0 or max_err > max(2.0, radius * MAX_FIT_ERROR_RATIO):
        return None

    # 角度展开：逐点累计，得到有向扫角
    angles = [math.atan2(y - cy, x - cx) for x, y in points]
    sweep = 0.0
    for prev, cur in zip(angles, angles[1:]):
        delta = cur - prev
        while delta > math.pi:
            delta -= 2 * math.pi
        while delta < -math.pi:
            delta += 2 * math.pi
        sweep += delta
    if closed and abs(sweep) < math.pi * 1.5:
        # 闭合的圆按整圈算；闭合的短弧按展开角算
        sweep = math.copysign(2 * math.pi, sweep or 1.0)
    sweep_deg = abs(math.degrees(sweep))
    if sweep_deg < MIN_SWEEP_DEG or sweep_deg > 360.5:
        return None

    a0 = math.atan2(points[0][1] - cy, points[0][0] - cx)
    a1 = a0 + sweep
    return {
        "center": (cx, cy),
        "radius": radius,
        "start": points[0],
        "end": points[-1],
        "a0": a0,
        "a1": a1,
        "sweep": sweep,
        "direction": 1 if sweep >= 0 else -1,
        "length": length,
    }


def _angle_interval(arc):
    """把弧归一成 [t0, t0 + |sweep|]（弧度，t0 在 [0, 2π)）。"""
    sweep = abs(arc["sweep"])
    if sweep >= 2 * math.pi - 1e-6:
        return 0.0, 2 * math.pi
    t0 = arc["a0"] % (2 * math.pi)
    return t0, t0 + sweep


def _interval_overlap(a, b):
    """两段角度区间的重叠长度（弧度）。b 会平移整圈与 a 对齐后再比较。"""
    a0, a1 = a
    best = 0.0
    for shift in (-2 * math.pi, 0.0, 2 * math.pi):
        b0, b1 = b[0] + shift, b[1] + shift
        overlap = min(a1, b1) - max(a0, b0)
        if overlap > best:
            best = overlap
    return best


def pair_curved_walls(records, cfg):
    """同心且半径差在墙厚范围内的弧线两两配对，返回 (弧形墙中心线段, 未配对的弧线记录)。"""
    tmin, tmax, tol = cfg["min_wall_thickness"], cfg["max_wall_thickness"], cfg["tolerance"]
    arcs = []
    for record in records:
        arc = arc_from_record(record, cfg)
        if arc:
            arcs.append((record, arc))

    used = set()
    pieces = []
    for i, (_, arc) in enumerate(arcs):
        if i in used:
            continue
        best = None
        for j in range(i + 1, len(arcs)):
            if j in used:
                continue
            other = arcs[j][1]
            if math.dist(arc["center"], other["center"]) > max(30.0, tol * 10):
                continue
            gap = abs(arc["radius"] - other["radius"])
            if gap < tmin - tol or gap > tmax + tol:
                continue
            overlap = _interval_overlap(_angle_interval(arc), _angle_interval(other))
            if math.degrees(overlap) < MIN_SWEEP_DEG:
                continue
            if best is None or gap < best[0]:
                best = (gap, j, other, overlap)
        if not best:
            continue
        gap, j, other, overlap = best
        used.add(i)
        used.add(j)

        # 中心线取两条弧的中间半径，只保留两者都覆盖的角度区间
        interval_a = _angle_interval(arc)
        interval_b = _angle_interval(other)
        shift = max((-2 * math.pi, 0.0, 2 * math.pi), key=lambda s: min(interval_a[1], interval_b[1] + s) - max(interval_a[0], interval_b[0] + s))
        t0 = max(interval_a[0], interval_b[0] + shift)
        t1 = t0 + overlap
        direction = arc["direction"] if arc["direction"] == other["direction"] else arc["direction"]
        radius_mid = (arc["radius"] + other["radius"]) / 2.0
        cx, cy = (arc["center"][0] + other["center"][0]) / 2.0, (arc["center"][1] + other["center"][1]) / 2.0
        p0 = (cx + radius_mid * math.cos(t0), cy + radius_mid * math.sin(t0))
        p1 = (cx + radius_mid * math.cos(t1), cy + radius_mid * math.sin(t1))
        pieces.append(
            {
                "center": (cx, cy),
                "radius": radius_mid,
                "start": p0,
                "end": p1,
                "a0": t0,
                "a1": t1,
                "direction": direction,
                "thickness": gap,
                "length": radius_mid * overlap,
            }
        )

    unpaired = [arcs[i][0] for i in range(len(arcs)) if i not in used]
    return pieces, unpaired
