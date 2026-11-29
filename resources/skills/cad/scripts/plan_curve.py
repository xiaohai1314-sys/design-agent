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
    """把弧归一成逆时针增角区间 [t0, t0 + |sweep|]（弧度，t0 在 [0, 2π)）。"""
    sweep = abs(arc["sweep"])
    if sweep >= 2 * math.pi - 1e-6:
        return 0.0, 2 * math.pi
    # 顺时针弧（sweep < 0）从 a0 递减到 a1，实际覆盖的逆时针增角区间起点应是 a1
    base = arc["a0"] if arc["sweep"] >= 0 else arc["a1"]
    t0 = base % (2 * math.pi)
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

        # 中心线取两条弧的中间半径，统一规整为逆时针递增角区间 [t0, t1]（direction = 1）
        interval_a = _angle_interval(arc)
        interval_b = _angle_interval(other)
        shift = max(
            (-2 * math.pi, 0.0, 2 * math.pi),
            key=lambda s: min(interval_a[1], interval_b[1] + s) - max(interval_a[0], interval_b[0] + s),
        )
        t0 = max(interval_a[0], interval_b[0] + shift)
        t1 = t0 + overlap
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
                "direction": 1,
                "thickness": gap,
                "length": radius_mid * overlap,
                "openings": [],
            }
        )

    unpaired = [arcs[i][0] for i in range(len(arcs)) if i not in used]
    return pieces, unpaired


def expand_curved_walls(walls, openings=None, step_deg=5.0):
    """把带 curve 的弧形墙按弧线采样成若干段直墙，并把弧形墙上的门窗按弧长区间映射到对应弦段。

    建模（GLB）和核对（plan_verify）必须用同一套展开规则，否则模型里的墙 id、洞口宽度会和
    plan.json 对不上：弧墙 W3 在模型里是 W3-1…W3-n，一个洞口也会被拆到多段弦上。
    SketchUp 侧是 plan_builder_floor.rb 的 expand_curved_walls，步长与 id 规则必须和这里一致。
    """
    out_walls = []
    openings = list(openings or [])
    by_wall = {}
    for o in openings:
        by_wall.setdefault(o.get("wall"), []).append(o)
    expanded_openings = []
    curved_ids = set()

    for w in walls:
        curve = w.get("curve")
        if not isinstance(curve, dict):
            out_walls.append(w)
            continue
        try:
            cx, cy = float(curve["center"][0]), float(curve["center"][1])
            radius = float(curve["radius"])
            a0 = math.radians(float(curve["start_angle"]))
            a1 = math.radians(float(curve["end_angle"]))
        except (KeyError, TypeError, ValueError, IndexError):
            out_walls.append(w)
            continue
        wid = w.get("id", "W")
        curved_ids.add(wid)
        direction = -1 if int(curve.get("direction", 1) or 1) < 0 else 1
        sweep = abs(a1 - a0)
        if sweep < 1e-6:
            sweep = 2 * math.pi
        steps = max(2, int(math.ceil(math.degrees(sweep) / max(1.0, step_deg))))
        points = []
        for i in range(steps + 1):
            angle = a0 + direction * sweep * i / steps
            points.append((cx + radius * math.cos(angle), cy + radius * math.sin(angle)))
        seg_arc = radius * sweep / steps
        wall_ops = by_wall.get(wid, [])
        for i in range(steps):
            seg_id = "%s-%d" % (wid, i + 1)
            p0, p1 = points[i], points[i + 1]
            chord_len = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
            out_walls.append(
                {
                    "id": seg_id,
                    "start": [p0[0], p0[1]],
                    "end": [p1[0], p1[1]],
                    "thickness": w.get("thickness", 200),
                    "height": w.get("height"),
                }
            )
            seg_s0 = i * seg_arc
            seg_s1 = (i + 1) * seg_arc
            scale = chord_len / seg_arc if seg_arc > 1e-6 else 1.0
            for o in wall_ops:
                os0 = float(o.get("offset", 0.0))
                os1 = os0 + float(o.get("width", 0.0))
                ov0 = max(seg_s0, os0)
                ov1 = min(seg_s1, os1)
                if ov1 - ov0 > 5.0:
                    mapped = dict(o)
                    mapped["wall"] = seg_id
                    mapped["offset"] = (ov0 - seg_s0) * scale
                    mapped["width"] = (ov1 - ov0) * scale
                    expanded_openings.append(mapped)

    for o in openings:
        if o.get("wall") not in curved_ids:
            expanded_openings.append(o)
    return out_walls, expanded_openings


def sample_arc_points(cp, step_deg=6.0):
    """按角度步长对弧形墙中心线采样，返回 [(x, y), ...]（含起止点）。"""
    cx, cy = cp["center"]
    radius = float(cp["radius"])
    a0, a1 = float(cp["a0"]), float(cp["a1"])
    direction = -1 if int(cp.get("direction", 1) or 1) < 0 else 1
    sweep = abs(a1 - a0)
    if sweep < 1e-6:
        sweep = 2 * math.pi
    steps = max(2, int(math.ceil(math.degrees(sweep) / max(1.0, step_deg))))
    return [
        (cx + radius * math.cos(a0 + direction * sweep * i / steps), cy + radius * math.sin(a0 + direction * sweep * i / steps))
        for i in range(steps + 1)
    ]


def curved_wall_topo_segments(curved_pieces, step_deg=8.0):
    """将弧形墙采样为与直线墙同结构的拓扑墙段（base={d,n,offset}），用于房间泛洪面积与建筑外轮廓计算。"""
    segs = []
    for cp in curved_pieces:
        pts = sample_arc_points(cp, step_deg=step_deg)
        for p0, p1 in zip(pts, pts[1:]):
            seg_len = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
            if seg_len < 10.0:
                continue
            d = ((p1[0] - p0[0]) / seg_len, (p1[1] - p0[1]) / seg_len)
            n = (-d[1], d[0])
            t0 = p0[0] * d[0] + p0[1] * d[1]
            t1 = p1[0] * d[0] + p1[1] * d[1]
            offset = p0[0] * n[0] + p0[1] * n[1]
            segs.append(
                {
                    "base": {"d": d, "n": n, "offset": offset},
                    "t0": t0,
                    "t1": t1,
                    "thickness": cp["thickness"],
                    "openings": [],
                }
            )
    return segs


def _angle_in_arc(theta, a0, a1, pad_rad):
    """把角 theta 平移 2π 落入 [a0 - pad_rad, a1 + pad_rad]，失败返回 None。"""
    for shift in (-2 * math.pi, 0.0, 2 * math.pi):
        ang = (theta % (2 * math.pi)) + shift
        if a0 - pad_rad <= ang <= a1 + pad_rad:
            return ang
    return None


def attach_openings_to_curved_walls(unplaced_openings, curved_pieces, cfg):
    """把未落到直线墙上的门窗候选按半径与角度投影挂到弧形墙上，返回仍未落位的候选。"""
    if not unplaced_openings or not curved_pieces:
        return list(unplaced_openings)
    tol = cfg["tolerance"]
    still_unplaced = []

    for o in unplaced_openings:
        pts = o.get("points") or []
        if not pts and o.get("bbox"):
            x0, y0, x1, y1 = o["bbox"]
            pts = [(x0, y0), (x1, y0), (x1, y1), (x0, y1), ((x0 + x1) / 2.0, (y0 + y1) / 2.0)]
        if not pts:
            still_unplaced.append(o)
            continue

        best = None
        for idx, cp in enumerate(curved_pieces):
            cx, cy = cp["center"]
            radius = float(cp["radius"])
            half = cp["thickness"] / 2.0
            rad_tol = half + max(tol, 45.0)
            a0, a1 = float(cp["a0"]), float(cp["a1"])
            pad_rad = max(tol, cp["thickness"], 150.0) / max(radius, 1.0)

            in_angles = []
            for px, py in pts:
                dist_r = math.hypot(px - cx, py - cy)
                if abs(dist_r - radius) > rad_tol:
                    continue
                ang = _angle_in_arc(math.atan2(py - cy, px - cx), a0, a1, pad_rad)
                if ang is not None:
                    in_angles.append(ang)
            if len(in_angles) < 2:
                continue

            lo = max(a0, min(in_angles))
            hi = min(a1, max(in_angles))
            arc_width = (hi - lo) * radius
            if arc_width < 200.0 or arc_width > cp["length"] + 1.0:
                continue
            score = len(in_angles) / len(pts)
            if score < 0.25:
                continue
            if best is None or score > best[0]:
                best = (score, idx, lo, hi, arc_width)

        if best is None:
            still_unplaced.append(o)
            continue

        _, idx, lo, hi, arc_width = best
        cp = curved_pieces[idx]
        cx, cy = cp["center"]
        radius = float(cp["radius"])
        mid_ang = (lo + hi) / 2.0
        cp.setdefault("openings", []).append(
            {
                "kind": o["kind"],
                "offset": (lo - cp["a0"]) * radius,
                "width": arc_width,
                "has_arc": bool(o.get("has_arc")),
                "center": (cx + radius * math.cos(mid_ang), cy + radius * math.sin(mid_ang)),
                "bbox": o.get("bbox"),
            }
        )

    return still_unplaced
