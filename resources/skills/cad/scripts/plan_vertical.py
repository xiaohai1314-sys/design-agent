#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""竖向构件：楼梯（踏步、平台、梯井栏杆）、阳台栏杆、屋面板与女儿墙。

都从 plan_core 已经识别好的墙体推出来，图上只用来定位：
- 楼梯：STAIR 图层上的踏步线给出位置和跑向，梯间范围取两侧墙与端墙的内皮；踏步按层高重新排，
  不照抄图上的踏步数（首层平面只剖到第一跑、顶层只画「下」，各层画法不同）。
- 阳台栏杆：阳台 / 露台类房间轮廓上没有墙的边。
- 屋面：墙体外皮围成的外轮廓，女儿墙沿外轮廓内侧。

坐标与 build_plan 内部一致（原图坐标），由 build_plan 统一换算到 plan 坐标。
z 一律相对本层楼面。
"""
import math
import re

from plan_geom import bbox_of, clip_polygon_to_box, group_records, polygon_area, segments_of
from plan_column import piece_point
from plan_room import merge_collinear_points, simplify_closed

BALCONY_RE = re.compile(r"阳台|露台|平台|外廊|晒台", re.I)
VOID_RE = re.compile(r"上空|挑空|吹拔|中庭上空|^void$", re.I)

VERTICAL_DEFAULTS = {
    "max_riser": 175.0,  # 踏步高上限（GB 50352 公共建筑 ≤ 175，住宅 ≤ 175）
    "default_tread": 280.0,  # 图上量不到踏步宽时用
    "min_flight_width": 900.0,  # 两跑都至少这么宽才按双跑排
    "well_width": 160.0,  # 梯井宽（图上量不到时）
    "min_landing": 1200.0,  # 中间平台最小深度（同时不小于梯段宽）
    "stair_slab": 150.0,  # 梯段板厚（每级踏步下挂的厚度）
    "landing_slab": 120.0,
    "railing_height": 1050.0,  # 临空栏杆高（GB 50352：≥ 1050；中小学 ≥ 1100，可用 options 改）
    "railing_style": "picket",  # 栏杆默认样式：picket（立杆）| solid（实心栏板）| glass（玻璃护栏）| louver（百叶）
    "roof_thickness": 120.0,
    "parapet_height": 1200.0,  # 女儿墙高（从屋面板顶算起）
    "parapet_thickness": None,  # None = 取所在外墙的墙厚
}


def _cfg(cfg):
    out = dict(VERTICAL_DEFAULTS)
    out.update({k: v for k, v in (cfg or {}).items() if k in VERTICAL_DEFAULTS and v is not None})
    return out


def _horizontal(wall):
    return abs(wall["base"]["d"][0]) > 0.999


def _vertical(wall):
    return abs(wall["base"]["d"][1]) > 0.999


def _wall_line(wall):
    """正交墙 → (方向 'h'/'v', 位置, 起, 止, 半厚)。斜墙返回 None。"""
    a, b = piece_point(wall["base"], wall["t0"]), piece_point(wall["base"], wall["t1"])
    half = wall["thickness"] / 2.0
    if _horizontal(wall):
        return "h", a[1], min(a[0], b[0]), max(a[0], b[0]), half
    if _vertical(wall):
        return "v", a[0], min(a[1], b[1]), max(a[1], b[1]), half
    return None


# ---------------------------------------------------------------------------
# 楼梯
# ---------------------------------------------------------------------------


def _tread_lines(records):
    """一组楼梯图元里找踏步线：一组互相平行、等距（220–360）的长线。返回 (方向, 位置列表, 横向范围) 或 None。"""
    by_dir = {"h": [], "v": []}
    for rec in records:
        for a, b in segments_of(rec):
            dx, dy = b[0] - a[0], b[1] - a[1]
            length = math.hypot(dx, dy)
            if length < 600:
                continue
            if abs(dy) <= length * 0.01:
                by_dir["h"].append((a[1], min(a[0], b[0]), max(a[0], b[0])))
            elif abs(dx) <= length * 0.01:
                by_dir["v"].append((a[0], min(a[1], b[1]), max(a[1], b[1])))
    best = None
    for key, items in by_dir.items():
        positions = sorted(p for p, _, _ in items)
        unique = []
        for p in positions:
            if not unique or p - unique[-1] > 20:
                unique.append(p)
        gaps = [b - a for a, b in zip(unique, unique[1:]) if 220 <= b - a <= 360]
        if len(gaps) >= 3 and (best is None or len(gaps) > best[3]):
            lo = min(s for _, s, _ in items)
            hi = max(e for _, _, e in items)
            gaps.sort()
            best = (key, unique, (lo, hi), len(gaps), gaps[len(gaps) // 2])
    return best


def _nearest_face(walls, orient, center, along, side, span=None, limit=8000.0):
    """从 center（横向坐标）往 side（+1/-1）找最近的、在 along 处有墙的平行墙内皮。

    orient：要找的墙的方向（'v' 找竖墙定左右边界，'h' 找横墙定前后边界）；
    along：墙在这个位置要有（竖墙看 y，横墙看 x）；span=(a,b) 时墙要盖住这一整段。
    返回 (内皮位置, 墙) 或 (None, None)。
    """
    best = (None, None)
    for wall in walls:
        line = _wall_line(wall)
        if not line or line[0] != orient:
            continue
        _, pos, lo, hi, half = line
        if span:
            if lo > span[0] + 1 or hi < span[1] - 1:
                continue
        elif not (lo - 1 <= along <= hi + 1):
            continue
        face = pos - half * side
        gap = (face - center) * side
        if 0 < gap <= limit and (best[0] is None or gap < (best[0] - center) * side):
            best = (face, wall)
    return best


def _has_entry_opening(wall, span):
    for o in wall.get("openings", []):
        if o.get("kind") in ("door", "passage"):
            a, b = piece_point(wall["base"], o["t0"]), piece_point(wall["base"], o["t1"])
            lo, hi = (min(a[0], b[0]), max(a[0], b[0])) if _horizontal(wall) else (min(a[1], b[1]), max(a[1], b[1]))
            if min(hi, span[1]) - max(lo, span[0]) > 300:
                return True
    return False


def _rect(run_axis, c0, c1, r0, r1):
    """横向 [c0,c1] × 跑向 [r0,r1] → 四个角点（原图坐标，逆时针）。"""
    if run_axis == "y":
        pts = [(c0, r0), (c1, r0), (c1, r1), (c0, r1)]
    else:
        pts = [(r0, c0), (r1, c0), (r1, c1), (r0, c1)]
    if polygon_area(pts) < 0:
        pts.reverse()
    return pts


def _pt3(run_axis, c, rr, z):
    return (c, rr, z) if run_axis == "y" else (rr, c, z)


def layout_stair(run_axis, left, right, entry, far, direction, tread, storey, cfg=None, sid="S1", kind=None):
    """按梯间范围排踏步。left/right 是横向两侧内皮，far 是中间平台（双跑）或梯段尽头（直跑）那头的内皮，
    entry 是入口那头（None 时按梯段长度推算），direction=+1 表示沿坐标增大方向上楼。
    kind 给 "double" / "straight" 时强制跑数（人工审核改了单双跑），否则按净宽判断。返回 (stair, warnings)。"""
    vc = _cfg(cfg)
    warnings = []
    width = right - left
    risers = int(math.ceil(storey / vc["max_riser"] - 1e-9))
    double = width >= 2 * vc["min_flight_width"] + vc["well_width"] if kind is None else kind == "double"
    if double and risers % 2:
        risers += 1
    riser = storey / risers
    stair = {"id": sid, "type": "double" if double else "straight", "run_axis": run_axis, "direction": direction,
             "box": None, "hole": None, "risers": risers, "riser_height": riser, "tread": tread,
             "flights": [], "landings": [], "railings": []}
    slab = vc["stair_slab"]

    def steps(c0, c1, start, count, z0, sign):
        out = []
        for i in range(count):
            a = start + sign * i * tread
            b = start + sign * (i + 1) * tread
            top = z0 + (i + 1) * riser
            out.append({"polygon": _rect(run_axis, c0, c1, min(a, b), max(a, b)), "z0": max(0.0, top - riser - slab), "z1": top})
        return out

    if double:
        fw = (width - vc["well_width"]) / 2.0
        per = risers // 2
        run = (per - 1) * tread
        landing = max(fw, vc["min_landing"])
        turn = far - direction * landing  # 梯段与中间平台的交界
        start = turn - direction * run  # 第一跑起步 / 第二跑到达上层
        if entry is not None and (start - entry) * direction < fw:
            warnings.append("%s：按层高 %.0f 排 %d 级（每级 %.0f×%.0f）后，入口一侧只剩 %.0f mm，小于梯段宽 %.0f" % (sid, storey, risers, riser, tread, (start - entry) * direction, fw))
        if entry is None:
            entry = start - direction * fw
        # 第一跑在左、第二跑在右（相对跑向）；方向反了左右互换，保证还是逆时针上
        up, down = ((left, left + fw), (right - fw, right)) if direction > 0 else ((right - fw, right), (left, left + fw))
        stair["flights"].append({"steps": steps(up[0], up[1], start, per - 1, 0.0, direction)})
        stair["landings"].append({"polygon": _rect(run_axis, left, right, min(turn, far), max(turn, far)), "z0": per * riser - vc["landing_slab"], "z1": per * riser})
        stair["flights"].append({"steps": steps(down[0], down[1], turn, per - 1, per * riser, -direction)})
        well = (left + fw, right - fw)
        rail_h = vc["railing_height"]
        # 梯井两侧的扶手沿踏步前缘斜着走；中间平台在梯井端头横一段；上层到达处护住第一跑上空
        for c, z_a, z_b, r_a, r_b in (
            (well[0] if direction > 0 else well[1], riser, per * riser, start, turn),
            (well[1] if direction > 0 else well[0], per * riser + riser, storey, turn, start),
        ):
            stair["railings"].append({"points": [_pt3(run_axis, c, r_a, z_a), _pt3(run_axis, c, r_b, z_b)], "height": rail_h})
        stair["railings"].append({"points": [_pt3(run_axis, well[0], turn, per * riser), _pt3(run_axis, well[1], turn, per * riser)], "height": rail_h})
        stair["railings"].append({"points": [_pt3(run_axis, up[0], start, storey), _pt3(run_axis, up[1], start, storey)], "height": rail_h, "upper": True})
        stair["hole"] = _rect(run_axis, left, right, min(start, far), max(start, far))
    else:
        run = (risers - 1) * tread
        if entry is None:
            # 没给入口时反推：梯段 + 一个入口平台正好占满到 far，顶步落在 far 那头
            entry = far - direction * (run + min(width, vc["min_landing"]))
        start = entry + direction * min(width, vc["min_landing"])
        end = start + direction * run
        if (far - end) * direction < 0:
            warnings.append("%s：直跑梯按层高 %.0f 需要 %.0f mm 长，梯间放不下" % (sid, storey, run))
        stair["flights"].append({"steps": steps(left, right, start, risers - 1, 0.0, direction)})
        stair["hole"] = _rect(run_axis, left, right, min(start, end), max(start, end))
    stair["box"] = _rect(run_axis, left, right, min(entry, far), max(entry, far))
    return stair, warnings


def stair_frame(stair):
    """plan.json 里的楼梯 → (run_axis, left, right, entry, far, direction)，供重排踏步用。"""
    box = stair["box"]
    xs = [p[0] for p in box]
    ys = [p[1] for p in box]
    run_axis = stair.get("run_axis", "y")
    direction = 1 if stair.get("direction", 1) >= 0 else -1
    (c0, c1), (r0, r1) = ((min(xs), max(xs)), (min(ys), max(ys))) if run_axis == "y" else ((min(ys), max(ys)), (min(xs), max(xs)))
    entry, far = (r0, r1) if direction > 0 else (r1, r0)
    return run_axis, c0, c1, entry, far, direction


def relayout_stair(stair, storey, cfg=None, kind=None, flip=False):
    """按 plan.json 里楼梯的外框重新排踏步：人工改了单双跑（kind）、上楼方向（flip）或层高时用。"""
    run_axis, left, right, entry, far, direction = stair_frame(stair)
    if flip:
        entry, far, direction = far, entry, -direction
    tread = float(stair.get("tread") or _cfg(cfg)["default_tread"])
    out, warnings = layout_stair(run_axis, left, right, entry, far, direction, tread, storey, cfg, sid=stair.get("id", "S1"), kind=kind or stair.get("type"))
    return out, warnings


def find_stairs(stair_records, walls, storey, cfg=None):
    """返回 (stairs, warnings)。stairs 里坐标为原图坐标，z 相对本层楼面。"""
    vc = _cfg(cfg)
    stairs, warnings = [], []
    for group in group_records(stair_records, 300.0):
        found = _tread_lines(group["records"])
        if not found:
            continue
        tread_dir, positions, (lo, hi), _, spacing = found
        # 踏步线横着（h）→ 往 y 方向跑；竖着 → 往 x 方向跑
        run_axis = "y" if tread_dir == "h" else "x"
        side_orient = "v" if run_axis == "y" else "h"
        cross_orient = "h" if run_axis == "y" else "v"
        c_mid = (lo + hi) / 2.0
        r_mid = (positions[0] + positions[-1]) / 2.0
        left, _ = _nearest_face(walls, side_orient, c_mid, r_mid, -1)
        right, _ = _nearest_face(walls, side_orient, c_mid, r_mid, +1)
        if left is None or right is None:
            warnings.append("楼梯（踏步线范围 %.0f–%.0f）两侧没找到墙，没有生成楼梯" % (lo, hi))
            continue
        span = (left, right)
        back, back_wall = _nearest_face(walls, cross_orient, r_mid, None, -1, span=span)
        front, front_wall = _nearest_face(walls, cross_orient, r_mid, None, +1, span=span)
        if back is None and front is None:
            warnings.append("楼梯（%.0f–%.0f）两端都没有端墙，定不了中间平台在哪头，没有生成楼梯" % (left, right))
            continue
        # 中间平台靠端墙；两头都有墙时，有门 / 过道的那头是入口
        if back is None or (front is not None and back_wall is not None and _has_entry_opening(back_wall, span) and not _has_entry_opening(front_wall, span)):
            far, direction = front, +1
        elif front is None or (_has_entry_opening(front_wall, span) and not _has_entry_opening(back_wall, span)):
            far, direction = back, -1
        else:
            # 两头都是实墙：踏步线更靠近哪头，哪头就是中间平台
            far, direction = (front, +1) if abs(front - r_mid) <= abs(back - r_mid) else (back, -1)
        entry = back if direction > 0 else front
        tread = min(max(spacing, 250.0), 320.0) if spacing else vc["default_tread"]
        stair, layout_warnings = layout_stair(run_axis, left, right, entry, far, direction, tread, storey, cfg, sid="S%d" % (len(stairs) + 1))
        warnings.extend(layout_warnings)
        stairs.append(stair)
    return stairs, warnings


# ---------------------------------------------------------------------------
# 阳台栏杆
# ---------------------------------------------------------------------------


def _edge_has_wall(a, b, walls, tol):
    """这条轴对齐的边是不是压在墙上（斜边一律返回 False）。"""
    horizontal = abs(a[1] - b[1]) < 1e-6
    if not horizontal and abs(a[0] - b[0]) >= 1e-6:
        return False
    mid = ((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0)
    for wall in walls:
        line = _wall_line(wall)
        if not line or (line[0] == "h") != horizontal:
            continue
        _, pos, lo, hi, half = line
        across = mid[1] if horizontal else mid[0]
        along = mid[0] if horizontal else mid[1]
        if abs(across - pos) <= half + tol and lo - tol <= along <= hi + tol:
            return True
    return False


def _uncovered_edge_spans(a, b, walls, tol):
    """轴对齐边 (a, b) 扣掉所有压在它上面的墙段后，剩下的无墙区间列表 [(p0, p1), ...]。"""
    horizontal = abs(a[1] - b[1]) < 1e-6
    if not horizontal and abs(a[0] - b[0]) >= 1e-6:
        return []
    across = a[1] if horizontal else a[0]
    s0, s1 = (a[0], b[0]) if horizontal else (a[1], b[1])
    lo_e, hi_e = min(s0, s1), max(s0, s1)
    spans = [(lo_e, hi_e)]
    for wall in walls:
        line = _wall_line(wall)
        if not line or (line[0] == "h") != horizontal:
            continue
        _, pos, lo, hi, half = line
        if abs(across - pos) > half + tol:
            continue
        c0, c1 = lo - tol, hi + tol
        next_spans = []
        for x0, x1 in spans:
            if c1 <= x0 or c0 >= x1:
                next_spans.append((x0, x1))
            else:
                if c0 > x0:
                    next_spans.append((x0, c0))
                if c1 < x1:
                    next_spans.append((c1, x1))
        spans = next_spans
    out = []
    for x0, x1 in spans:
        if x1 - x0 < 300:
            continue
        if horizontal:
            out.append(((x0, across), (x1, across)) if s0 <= s1 else ((x1, across), (x0, across)))
        else:
            out.append(((across, x0), (across, x1)) if s0 <= s1 else ((across, x1), (across, x0)))
    return out


def balcony_railings(rooms, walls, cfg=None, tol=60.0):
    """阳台 / 露台类房间及室内挑空区（void）轮廓上没有墙的边（或半截无墙段）装栏杆。rooms 是 build_plan 内部的房间（原图坐标）。"""
    vc = _cfg(cfg)
    out = []
    seen = set()
    for room in rooms:
        name = room.get("name") or ""
        is_void = room.get("type") == "void" or bool(VOID_RE.search(name))
        is_balcony = bool(BALCONY_RE.search(name))
        if not is_balcony and not is_void:
            continue
        style = "glass" if is_void and vc["railing_style"] == "picket" else vc["railing_style"]
        poly = room["polygon"]
        for k, a in enumerate(poly):
            b = poly[(k + 1) % len(poly)]
            if math.dist(a, b) < 300:
                continue
            for sa, sb in _uncovered_edge_spans(a, b, walls, tol):
                edge_key = tuple(sorted(((round(sa[0] / 20), round(sa[1] / 20)), (round(sb[0] / 20), round(sb[1] / 20)))))
                if edge_key in seen:
                    continue
                seen.add(edge_key)
                item = {"room": room.get("name"), "points": [(sa[0], sa[1], 0.0), (sb[0], sb[1], 0.0)], "height": vc["railing_height"]}
                if style != "picket":
                    item["style"] = style
                out.append(item)
    return out


def railings_from_layer(records, walls=None, cfg=None, min_length=300.0, max_gap=300.0, wall_tol=60.0):
    """栏杆 / 阳台图层上的线：成对的平行线（栏板两侧）取中线，落单的线直接当栏杆。z 相对本层楼面。

    阳台轮廓常和栏杆画在同一个图层：压在墙上的边要跳过，否则会在墙里再立一道栏杆。
    """
    vc = _cfg(cfg)
    segs = []
    for rec in records:
        for a, b in segments_of(rec):
            if math.dist(a, b) < min_length:
                continue
            if walls and _edge_has_wall(tuple(a), tuple(b), walls, wall_tol):
                continue
            segs.append((tuple(a), tuple(b)))
    used = [False] * len(segs)
    out = []
    for i, (a, b) in enumerate(segs):
        if used[i]:
            continue
        length = math.dist(a, b)
        d = ((b[0] - a[0]) / length, (b[1] - a[1]) / length)
        n = (-d[1], d[0])
        best = None
        for j in range(i + 1, len(segs)):
            if used[j]:
                continue
            c, e = segs[j]
            l2 = math.dist(c, e)
            d2 = ((e[0] - c[0]) / l2, (e[1] - c[1]) / l2)
            if abs(d[0] * d2[0] + d[1] * d2[1]) < 0.999:
                continue
            gap = abs((c[0] - a[0]) * n[0] + (c[1] - a[1]) * n[1])
            if not (10.0 <= gap <= max_gap):
                continue
            t = sorted(((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) for p in (c, e))
            lo, hi = max(0.0, t[0]), min(length, t[1])
            if hi - lo < min_length * 0.5:
                continue
            if best is None or gap < best[0]:
                best = (gap, j, lo, hi, (c[0] - a[0]) * n[0] + (c[1] - a[1]) * n[1])
        if best:
            gap, j, lo, hi, off = best
            used[i] = used[j] = True
            mid = off / 2.0
            p0 = (a[0] + d[0] * lo + n[0] * mid, a[1] + d[1] * lo + n[1] * mid, 0.0)
            p1 = (a[0] + d[0] * hi + n[0] * mid, a[1] + d[1] * hi + n[1] * mid, 0.0)
            thickness = round(gap, 1) if gap >= 80.0 else None
        else:
            used[i] = True
            p0, p1 = (a[0], a[1], 0.0), (b[0], b[1], 0.0)
            thickness = None
        item = {"room": None, "points": [p0, p1], "height": vc["railing_height"]}
        if vc["railing_style"] != "picket":
            item["style"] = vc["railing_style"]
        if thickness:
            item["thickness"] = thickness
        out.append(item)
    return out


# ---------------------------------------------------------------------------
# 屋面
# ---------------------------------------------------------------------------


def building_outline(walls, cell=None, max_cells=600000):
    """墙体外皮围成的外轮廓：把墙栅格化，从图外泛洪，碰不到的格子就是建筑；描边后贴到墙外皮。

    墙段按「到中心线的距离 ≤ 半墙厚」栅格化，弧形墙采样出的弦段和斜墙同样计入；
    只认正交墙的话，弧形外墙会在轮廓上留一道口子，泛洪直接漏出去，屋面板跟着出错。
    """
    if not walls:
        return None
    segs, boxes = [], []
    for wall in walls:
        a = piece_point(wall["base"], wall["t0"])
        b = piece_point(wall["base"], wall["t1"])
        half = wall["thickness"] / 2.0
        if math.dist(a, b) < 1e-6:
            continue
        segs.append((a[0], a[1], b[0], b[1], half))
        line = _wall_line(wall)
        if line:
            o, pos, lo, hi, _half = line
            # 沿墙方向不外扩：extend_wall_ends 已经把 L / T 交接的墙端补到了对方外皮，再扩会在外角鼓出一块
            boxes.append((lo, pos - half, hi, pos + half) if o == "h" else (pos - half, lo, pos + half, hi))
    if not segs:
        return None
    x0 = min(min(s[0], s[2]) - s[4] for s in segs)
    y0 = min(min(s[1], s[3]) - s[4] for s in segs)
    x1 = max(max(s[0], s[2]) + s[4] for s in segs)
    y1 = max(max(s[1], s[3]) + s[4] for s in segs)
    cell = cell or max(50.0, math.sqrt((x1 - x0) * (y1 - y0) / max_cells))
    pad = 2
    cols = int((x1 - x0) / cell) + 2 * pad + 2
    rows = int((y1 - y0) / cell) + 2 * pad + 2
    ox, oy = x0 - pad * cell, y0 - pad * cell
    blocked = bytearray(cols * rows)
    for ax, ay, bx, by, half in segs:
        # 比一个格子还薄的墙至少占满一行，否则泛洪会从墙里穿过去
        reach = max(half, cell * 0.5)
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        i0 = max(0, int((min(ax, bx) - reach - ox) / cell))
        i1 = min(cols - 1, int((max(ax, bx) + reach - ox) / cell))
        j0 = max(0, int((min(ay, by) - reach - oy) / cell))
        j1 = min(rows - 1, int((max(ay, by) + reach - oy) / cell))
        reach2 = reach * reach
        for j in range(j0, j1 + 1):
            py = oy + (j + 0.5) * cell
            row = j * cols
            for i in range(i0, i1 + 1):
                index = row + i
                if blocked[index]:
                    continue
                px = ox + (i + 0.5) * cell
                t = ((px - ax) * dx + (py - ay) * dy) / l2
                # 两端截平（不外扩）：extend_wall_ends 已经把 L / T 交接补到对方外皮，再扩会在外角鼓出一块
                if t < 0.0 or t > 1.0:
                    continue
                ex = ax + t * dx - px
                ey = ay + t * dy - py
                if ex * ex + ey * ey <= reach2:
                    blocked[index] = 1
    outside = bytearray(cols * rows)
    stack = [0]
    outside[0] = 1
    while stack:
        idx = stack.pop()
        i, j = idx % cols, idx // cols
        for ni, nj in ((i + 1, j), (i - 1, j), (i, j + 1), (i, j - 1)):
            if 0 <= ni < cols and 0 <= nj < rows:
                n = nj * cols + ni
                if not outside[n] and not blocked[n]:
                    outside[n] = 1
                    stack.append(n)
    edges = {}
    for j in range(rows):
        for i in range(cols):
            if outside[j * cols + i]:
                continue

            def out(ii, jj):
                return not (0 <= ii < cols and 0 <= jj < rows) or outside[jj * cols + ii]

            if out(i, j - 1):
                edges[(i, j)] = (i + 1, j)
            if out(i + 1, j):
                edges[(i + 1, j)] = (i + 1, j + 1)
            if out(i, j + 1):
                edges[(i + 1, j + 1)] = (i, j + 1)
            if out(i - 1, j):
                edges[(i, j + 1)] = (i, j)
    loops, remaining = [], dict(edges)
    while remaining:
        start = next(iter(remaining))
        loop, cursor = [start], start
        while True:
            cursor = remaining.pop(cursor, None)
            if cursor is None or cursor == start:
                break
            loop.append(cursor)
        loops.append(loop)
    if not loops:
        return None
    loop = max(loops, key=lambda pts: abs(polygon_area(pts)))
    points = merge_collinear_points([(ox + i * cell, oy + j * cell) for i, j in loop])
    points = _snap_to_faces(points, boxes, cell * 1.5)
    points = simplify_closed(merge_collinear_points(points), cell * 0.5)
    if polygon_area(points) < 0:
        points.reverse()
    return points


def _snap_to_faces(points, boxes, tol):
    """外轮廓每条边贴到最近的墙外皮（墙包围盒的边）。"""
    out = [list(p) for p in points]
    n = len(out)
    for k in range(n):
        a, b = out[k], out[(k + 1) % n]
        if abs(a[1] - b[1]) < 1e-6:
            lo, hi = min(a[0], b[0]), max(a[0], b[0])
            faces = [y for bx0, by0, bx1, by1 in boxes if min(hi, bx1) - max(lo, bx0) > tol for y in (by0, by1)]
            best = min(faces, key=lambda y: abs(y - a[1]), default=None)
            if best is not None and abs(best - a[1]) <= tol:
                a[1] = b[1] = best
        elif abs(a[0] - b[0]) < 1e-6:
            lo, hi = min(a[1], b[1]), max(a[1], b[1])
            faces = [x for bx0, by0, bx1, by1 in boxes if min(hi, by1) - max(lo, by0) > tol for x in (bx0, bx1)]
            best = min(faces, key=lambda x: abs(x - a[0]), default=None)
            if best is not None and abs(best - a[0]) <= tol:
                a[0] = b[0] = best
    return [tuple(p) for p in out]


def roof_from_outline(outline, walls, cfg=None):
    """屋面板（外轮廓）+ 沿外轮廓内侧的女儿墙。女儿墙中心线从外皮往里收半个墙厚；凹角处两段各伸长一个墙厚补满。"""
    vc = _cfg(cfg)
    if not outline or len(outline) < 3:
        return None
    pts = list(outline)
    if polygon_area(pts) < 0:
        pts.reverse()
    n = len(pts)
    parapets = []
    for k in range(n):
        a, b = pts[k], pts[(k + 1) % n]
        length = math.dist(a, b)
        if length < 1:
            continue
        d = ((b[0] - a[0]) / length, (b[1] - a[1]) / length)
        inward = (-d[1], d[0])  # 逆时针多边形的左侧是内侧
        thick = vc["parapet_thickness"] or _wall_thickness_near(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2), walls) or 200.0
        prev, nxt = pts[k - 1], pts[(k + 2) % n]

        # 逆时针轮廓：凸角处两段的带子本来就重叠，不伸长；凹角处中间缺一块 厚×厚，两段各伸长一个墙厚补上
        def reflex(p0, p1, p2):
            return (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0]) < -1e-9

        e0 = thick if reflex(prev, a, b) else 0.0
        e1 = thick if reflex(a, b, nxt) else 0.0
        start = (a[0] - d[0] * e0 + inward[0] * thick / 2, a[1] - d[1] * e0 + inward[1] * thick / 2)
        end = (b[0] + d[0] * e1 + inward[0] * thick / 2, b[1] + d[1] * e1 + inward[1] * thick / 2)
        parapets.append({"start": start, "end": end, "thickness": thick, "height": vc["parapet_height"]})
    return {"outline": pts, "thickness": vc["roof_thickness"], "parapets": parapets}


def _wall_thickness_near(point, walls, tol=600.0):
    best = None
    for wall in walls:
        base = wall["base"]
        along = point[0] * base["d"][0] + point[1] * base["d"][1]
        if not (wall["t0"] - tol <= along <= wall["t1"] + tol):
            continue
        across = point[0] * base["n"][0] + point[1] * base["n"][1] - base["offset"]
        gap = abs(across) - wall["thickness"] / 2.0
        if gap <= tol and (best is None or gap < best[0]):
            best = (gap, wall["thickness"])
    return best[1] if best else None


def stair_cuts_for_room(polygon, stairs, min_area=1e4):
    """房间轮廓里被楼梯洞口占掉的部分（上层楼面要挖掉）。只处理轴对齐的矩形洞口。"""
    cuts = []
    for stair in stairs:
        hole = stair.get("hole")
        if not hole:
            continue
        box = bbox_of(hole)
        piece = clip_polygon_to_box(polygon, box)
        if len(piece) >= 3 and abs(polygon_area(piece)) >= min_area:
            cuts.append({"stair": stair["id"], "polygon": piece})
    return cuts
