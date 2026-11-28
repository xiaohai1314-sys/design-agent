#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""首层室外场地与平面外附装饰构件（plan_site.py）：
识别建筑外墙外皮轮廓（footprint）以外的室外台阶（直跑 / 三面回字形 + 入口平台 + 垂带矮墙）、
无障碍坡道（直跑 / L 形折返 + 挡坎 + 扶手）、散水、入口雨篷（看线框）及附墙装饰壁柱 / 竖向遮阳翼墙。

核心原则：
1. 纯室内平面（外轮廓外无场地/踏步/看线/壁柱图元且无室外负标高）返回 None，绝不往室内户型塞勒脚或台阶。
2. 室外标高按局部就近实测标高点取值（支持 -0.150 平缓入户、-0.450 台基、坡地南北不同高差）；
   图上画了室外踏步但没标数字时，按 级数 × 150mm 推算并在 assumptions 中声明。
"""
import math
import re

from plan_geom import bbox_of, boxes_touch, dot, group_records, point_in_polygon, polygon_area, r, rp, segments_of, text_point
from plan_vertical import building_outline

SLOPE_TEXT_RE = re.compile(r"(?:坡道|无障碍|i\s*=\s*|1\s*[:：]\s*(?P<denom>\d+(?:\.\d+)?)|(?P<pct>\d+(?:\.\d+)?)\s*%)", re.I)
ELEV_VAL_RE = re.compile(r"^\s*(?:%%[pP]|±)?\s*([+-]?\d{1,2}\.\d{2,3})\s*$")


def _rect_poly(x0, y0, x1, y1):
    xa, xb = min(x0, x1), max(x0, x1)
    ya, yb = min(y0, y1), max(y0, y1)
    return [(xa, ya), (xb, ya), (xb, yb), (xa, yb)]


def _poly_centroid(poly):
    return (sum(p[0] for p in poly) / len(poly), sum(p[1] for p in poly) / len(poly))


def _dist_to_outline_edge(pt, outline):
    """点到闭合多边形轮廓最近边的 (距离, 边起点, 边终点, 朝外单位法向)。轮廓逆时针时右手法向朝外。"""
    area_signed = sum(outline[i - 1][0] * outline[i][1] - outline[i][0] * outline[i - 1][1] for i in range(len(outline))) / 2.0
    ccw = area_signed > 0
    best = None
    px, py = pt
    for i in range(len(outline)):
        a = outline[i]
        b = outline[(i + 1) % len(outline)]
        dx, dy = b[0] - a[0], b[1] - a[1]
        elen = math.hypot(dx, dy)
        if elen < 1.0:
            continue
        t = max(0.0, min(1.0, ((px - a[0]) * dx + (py - a[1]) * dy) / (elen * elen)))
        qx, qy = a[0] + dx * t, a[1] + dy * t
        dist = math.hypot(px - qx, py - qy)
        # 逆时针多边形的朝外法向为 (dy/elen, -dx/elen)
        nx, ny = (dy / elen, -dx / elen) if ccw else (-dy / elen, dx / elen)
        if best is None or dist < best[0]:
            best = (dist, a, b, (nx, ny))
    return best


def is_outside_footprint(bbox, outline, margin=40.0):
    """图元包围盒中心落在建筑外墙外轮廓之外（允许紧贴外皮）。"""
    if not outline or len(outline) < 3:
        return False
    cx, cy = (bbox[0] + bbox[2]) / 2.0, (bbox[1] + bbox[3]) / 2.0
    if not point_in_polygon((cx, cy), outline):
        return True
    info = _dist_to_outline_edge((cx, cy), outline)
    return bool(info and info[0] <= margin)


def partition_stair_records(stair_records, walls):
    """把 STAIR 图层的图元按建筑外轮廓拆成 (室内楼梯图元, 室外台阶图元)。

    这样首层门外的台阶不会进 find_stairs 报「两侧没找到墙」，而是交给室外场地模块生成台阶。
    """
    if not stair_records:
        return [], []
    outline = building_outline(walls)
    if not outline or len(outline) < 3:
        return list(stair_records), []
    indoor, outdoor = [], []
    for grp in group_records(stair_records, 300.0):
        cx, cy = (grp["bbox"][0] + grp["bbox"][2]) / 2.0, (grp["bbox"][1] + grp["bbox"][3]) / 2.0
        if point_in_polygon((cx, cy), outline):
            indoor.extend(grp["records"])
        else:
            outdoor.extend(grp["records"])
    return indoor, outdoor


def _outdoor_elevations(texts, outline):
    """收集落在建筑外轮廓以外的负标高点 [(x, y, z_mm), ...]。"""
    pts = []
    for t in texts or []:
        m = ELEV_VAL_RE.match((t.get("text") or "").strip())
        if not m:
            continue
        val = round(float(m.group(1)) * 1000.0, 1)
        if -5000.0 <= val <= -50.0:
            p = text_point(t)
            if not outline or not point_in_polygon(p, outline):
                pts.append((p[0], p[1], val))
    return pts


def _local_ground_z(xy, outdoor_elevs, fallback_drop=None):
    """取离构件中心最近的室外实测负标高；没有时若有 fallback_drop 返回 -fallback_drop，否则返回 None。"""
    if outdoor_elevs:
        nearest = min(outdoor_elevs, key=lambda item: math.hypot(item[0] - xy[0], item[1] - xy[1]))
        return nearest[2], True
    if fallback_drop is not None and fallback_drop > 20.0:
        return -round(fallback_drop, 1), False
    return None, False


def build_step_geometry(box, direction_vec, step_count, z_top, z_bottom, landing_depth=0.0, kind="straight", cheeks=None, sid="ST1"):
    """由外框、朝外方向、踏步数、顶底标高生成室外台阶的三维分层体块（供自动识别和人工审核重算共用）。"""
    x0, y0, x1, y1 = min(box[0], box[2]), min(box[1], box[3]), max(box[0], box[2]), max(box[1], box[3])
    n_steps = max(1, int(step_count))
    total_drop = max(60.0, float(z_top) - float(z_bottom))
    riser = total_drop / n_steps
    treads = []
    dx, dy = direction_vec

    if kind == "wrap3":
        # 回字形三面踏步：从贴墙边往外 + 两侧逐级外扩（最外圈最低，最内圈最高）
        step_w = min((x1 - x0) / max(2 * n_steps, 1), (y1 - y0) / max(2 * n_steps, 1), 320.0)
        step_w = max(step_w, 240.0)
        for i in range(n_steps):
            # i=0 最外层（最低），i=n_steps-1 最内层（最高 z_top）
            inset = i * step_w
            bx0 = x0 + (inset if dx <= 0.5 else 0.0)
            bx1 = x1 - (inset if dx >= -0.5 else 0.0)
            by0 = y0 + (inset if dy <= 0.5 else 0.0)
            by1 = y1 - (inset if dy >= -0.5 else 0.0)
            if bx1 - bx0 < 100 or by1 - by0 < 100:
                break
            zt = float(z_bottom) + (i + 1) * riser
            treads.append({"polygon": _rect_poly(bx0, by0, bx1, by1), "z0": float(z_bottom), "z1": round(zt, 1)})
        landing = None
    else:
        horiz = abs(dy) >= abs(dx)
        span = (y1 - y0) if horiz else (x1 - x0)
        ld = min(max(0.0, float(landing_depth)), span * 0.65)
        run = max(200.0, span - ld)
        tw = run / n_steps
        # 贴墙侧坐标 wall_c，朝外侧 sign (+1/-1)
        if horiz:
            sign = 1.0 if dy > 0 else -1.0
            wall_c = y0 if sign > 0 else y1
            land_end = wall_c + sign * ld
            landing = {"polygon": _rect_poly(x0, wall_c, x1, land_end), "z0": float(z_bottom), "z1": round(z_top, 1)} if ld >= 150.0 else None
            for i in range(n_steps):
                ca = land_end + sign * (i * tw)
                cb = land_end + sign * ((i + 1) * tw)
                zt = float(z_top) - i * riser
                treads.append({"polygon": _rect_poly(x0, ca, x1, cb), "z0": float(z_bottom), "z1": round(zt, 1)})
        else:
            sign = 1.0 if dx > 0 else -1.0
            wall_c = x0 if sign > 0 else x1
            land_end = wall_c + sign * ld
            landing = {"polygon": _rect_poly(wall_c, y0, land_end, y1), "z0": float(z_bottom), "z1": round(z_top, 1)} if ld >= 150.0 else None
            for i in range(n_steps):
                ca = land_end + sign * (i * tw)
                cb = land_end + sign * ((i + 1) * tw)
                zt = float(z_top) - i * riser
                treads.append({"polygon": _rect_poly(ca, y0, cb, y1), "z0": float(z_bottom), "z1": round(zt, 1)})

    return {
        "id": sid,
        "kind": kind,
        "box": _rect_poly(x0, y0, x1, y1),
        "direction": [round(dx, 3), round(dy, 3)],
        "count": n_steps,
        "z_top": r(z_top),
        "z_bottom": r(z_bottom),
        "landing_depth": r(landing_depth),
        **({"landing": landing} if landing else {}),
        "treads": treads,
        **({"cheeks": cheeks} if cheeks else {}),
    }


def build_ramp_geometry(points, width, z_start, z_end, curb_height=100.0, handrail=True, rid="RP1"):
    """沿坡道中心折线 points（从低处室外 z_start 到高处入口 z_end）生成斜坡段、L 形转角平段、两侧挡坎与扶手路径。"""
    pts = [(float(p[0]), float(p[1])) for p in points]
    if len(pts) < 2:
        return None
    segs_raw = []
    for i in range(len(pts) - 1):
        dlen = math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])
        if dlen >= 200.0:
            segs_raw.append((pts[i], pts[i + 1], dlen))
    if not segs_raw:
        return None

    w = max(800.0, float(width))
    half = w / 2.0
    total_len = sum(s[2] for s in segs_raw)
    dz_total = float(z_end) - float(z_start)
    cur_z = float(z_start)
    segments = []
    landings = []
    railings = []

    for idx, (a, b, slen) in enumerate(segs_raw):
        ux, uy = (b[0] - a[0]) / slen, (b[1] - a[1]) / slen
        nx, ny = -uy, ux
        # 多段折返（如 L 形坡道）时，两段交角处留出 w×w 水平休息平台，斜坡段两端各缩 half
        trim_a = half if idx > 0 else 0.0
        trim_b = half if idx + 1 < len(segs_raw) else 0.0
        eff_len = max(200.0, slen - trim_a - trim_b)
        sa = (a[0] + ux * trim_a, a[1] + uy * trim_a)
        sb = (b[0] - ux * trim_b, b[1] - uy * trim_b)
        next_z = float(z_end) if idx + 1 == len(segs_raw) else cur_z + dz_total * (slen / total_len)

        p_fl = (sa[0] + nx * half, sa[1] + ny * half)
        p_fr = (sa[0] - nx * half, sa[1] - ny * half)
        p_bl = (sb[0] + nx * half, sb[1] + ny * half)
        p_br = (sb[0] - nx * half, sb[1] - ny * half)
        segments.append(
            {
                "start": [r(sa[0]), r(sa[1])],
                "end": [r(sb[0]), r(sb[1])],
                "width": r(w),
                "z0": r(cur_z),
                "z1": r(next_z),
                "z_base": r(min(z_start, z_end)),
                "polygon": [rp(p_fr), rp(p_br), rp(p_bl), rp(p_fl)],
                "curbs": [
                    {"start": rp(p_fl), "end": rp(p_bl)},
                    {"start": rp(p_fr), "end": rp(p_br)},
                ],
            }
        )
        if handrail:
            railings.append({"points": [[r(p_fl[0]), r(p_fl[1]), r(cur_z)], [r(p_bl[0]), r(p_bl[1]), r(next_z)]]})
            railings.append({"points": [[r(p_fr[0]), r(p_fr[1]), r(cur_z)], [r(p_br[0]), r(p_br[1]), r(next_z)]]})
        if idx + 1 < len(segs_raw):
            landings.append(
                {
                    "polygon": _rect_poly(b[0] - half, b[1] - half, b[0] + half, b[1] + half),
                    "z0": r(min(z_start, z_end)),
                    "z1": r(next_z),
                }
            )
        cur_z = next_z

    slope_ratio = round(abs(dz_total) / max(total_len, 1.0), 4)
    return {
        "id": rid,
        "points": [rp(p) for p in pts],
        "width": r(w),
        "z_start": r(z_start),
        "z_end": r(z_end),
        "slope": slope_ratio,
        "curb_height": r(curb_height),
        "handrail": bool(handrail),
        "segments": segments,
        **({"landings": landings} if landings else {}),
        **({"railings": railings} if railings else {}),
    }


def _cluster_segments(seg_items, pad=320.0):
    """按线段两两包围盒邻接做连通分量聚类（避免散水 L 形外包框把整栋楼周边的台阶吞成一团）。"""
    n = len(seg_items)
    visited = [False] * n
    groups = []
    for i in range(n):
        if visited[i]:
            continue
        visited[i] = True
        queue = [i]
        comp = []
        bx0, by0, bx1, by1 = seg_items[i]["bbox"]
        while queue:
            cur = queue.pop()
            c_item = seg_items[cur]
            comp.append(c_item)
            cb = c_item["bbox"]
            bx0, by0 = min(bx0, cb[0]), min(by0, cb[1])
            bx1, by1 = max(bx1, cb[2]), max(by1, cb[3])
            for j in range(n):
                if not visited[j] and boxes_touch(cb, seg_items[j]["bbox"], pad):
                    visited[j] = True
                    queue.append(j)
        groups.append({"segments": comp, "bbox": (bx0, by0, bx1, by1)})
    return groups


def _max_contiguous_span(intervals, gap_tol=100.0):
    """合并共线相邻区间后返回最长连续区间 (lo, hi)，防止左右两侧垂带端头线被拼成一条假长踏步。"""
    if not intervals:
        return (0.0, 0.0)
    ordered = sorted(intervals)
    merged = [list(ordered[0])]
    for lo, hi in ordered[1:]:
        if lo <= merged[-1][1] + gap_tol:
            merged[-1][1] = max(merged[-1][1], hi)
        else:
            merged.append([lo, hi])
    best = max(merged, key=lambda it: it[1] - it[0])
    return (best[0], best[1])


def _detect_steps_and_ramps(ground_recs, outdoor_stair_recs, texts, outline, outdoor_elevs, assumptions, warnings):
    """在建筑外轮廓之外识别室外台阶（直跑 / 三面回字形）和无障碍坡道。"""
    steps = []
    ramps = []
    ob = bbox_of(outline)
    ob_w, ob_h = ob[2] - ob[0], ob[3] - ob[1]
    slope_pts = [text_point(t) for t in (texts or []) if SLOPE_TEXT_RE.search(t.get("text") or "")]

    seg_items = []
    for is_stair, rec_list in ((False, ground_recs or []), (True, outdoor_stair_recs or [])):
        for rec in rec_list:
            for a, b in segments_of(rec):
                slen = math.hypot(b[0] - a[0], b[1] - a[1])
                if slen < 150.0:
                    continue
                sbox = bbox_of([a, b])
                if not is_outside_footprint(sbox, outline):
                    continue
                # 排除贯通整面外墙的散水外边线（非 STAIR 图层、无坡道标注且长度 ≥ 0.8×立面宽）
                if not is_stair:
                    horiz_seg = abs(b[1] - a[1]) <= slen * 0.03
                    vert_seg = abs(b[0] - a[0]) <= slen * 0.03
                    facade_span = ob_w if horiz_seg else (ob_h if vert_seg else max(ob_w, ob_h))
                    near_slope = any(sbox[0] - 1500 <= sp[0] <= sbox[2] + 1500 and sbox[1] - 1500 <= sp[1] <= sbox[3] + 1500 for sp in slope_pts)
                    if not near_slope and slen >= max(4500.0, facade_span * 0.8):
                        continue
                seg_items.append({"a": a, "b": b, "len": slen, "bbox": sbox})

    if not seg_items:
        return steps, ramps

    for grp in _cluster_segments(seg_items, 320.0):
        gbox = grp["bbox"]
        gw, gh = gbox[2] - gbox[0], gbox[3] - gbox[1]
        if max(gw, gh) < 800 or min(gw, gh) < 350:
            continue
        cx, cy = (gbox[0] + gbox[2]) / 2.0, (gbox[1] + gbox[3]) / 2.0
        edge_info = _dist_to_outline_edge((cx, cy), outline)
        if not edge_info or edge_info[0] > 8000.0:
            continue
        _, _, _, out_n = edge_info

        # 拆出水平与竖直长线段
        h_segs, v_segs = [], []
        for s_item in grp["segments"]:
            a, b, slen = s_item["a"], s_item["b"], s_item["len"]
            if slen < 200:
                continue
            if abs(b[1] - a[1]) <= slen * 0.02:
                h_segs.append((round((a[1] + b[1]) / 2.0, 1), min(a[0], b[0]), max(a[0], b[0]), slen))
            elif abs(b[0] - a[0]) <= slen * 0.02:
                v_segs.append((round((a[0] + b[0]) / 2.0, 1), min(a[1], b[1]), max(a[1], b[1]), slen))

        def unique_pos(seg_list, min_len):
            ys = sorted(p for p, _, _, l in seg_list if l >= min_len)
            u = []
            for p in ys:
                if not u or p - u[-1] > 25.0:
                    u.append(p)
            return u

        hu = unique_pos(h_segs, gw * 0.55)
        vu = unique_pos(v_segs, gh * 0.55)
        h_gaps = [b - a for a, b in zip(hu, hu[1:]) if 220.0 <= b - a <= 420.0]
        v_gaps = [b - a for a, b in zip(vu, vu[1:]) if 220.0 <= b - a <= 420.0]

        # 判别 1：回字形三面踏步（沿朝外方向的平行踏步线由内向外逐圈加长，如教学楼西门 2700 → 3300 → 3900；
        # 直跑台阶加两侧垂带时，踏步线等长，不会被误判成回字形）
        out_horiz = abs(out_n[1]) >= abs(out_n[0])
        front_segs = h_segs if out_horiz else v_segs
        side_ret_segs = v_segs if out_horiz else h_segs
        by_pos = {}
        for pos, s0, s1, _l in front_segs:
            bucket = round(pos / 25.0) * 25.0
            by_pos.setdefault(bucket, []).append((s0, s1))
        ordered_front = []
        for pos, ivs in sorted(by_pos.items()):
            span = _max_contiguous_span(ivs, 100.0)
            if span[1] - span[0] >= 600.0:
                ordered_front.append((pos, span))
        f_gaps = [ordered_front[i + 1][0] - ordered_front[i][0] for i in range(len(ordered_front) - 1) if 220.0 <= ordered_front[i + 1][0] - ordered_front[i][0] <= 420.0]
        f_spans = [hi - lo for _pos, (lo, hi) in ordered_front if hi - lo >= 800.0]
        concentric_growth = (max(f_spans) - min(f_spans) >= 350.0) if len(f_spans) >= 2 else False
        if len(f_gaps) >= 1 and concentric_growth and len(side_ret_segs) >= 4 and max(gw, gh) >= 1200 and min(gw, gh) >= 450:
            n_treads = min(max(len(f_gaps) + 1, 2), 8)
            gz, measured = _local_ground_z((cx, cy), outdoor_elevs, fallback_drop=n_treads * 150.0)
            if not measured:
                assumptions.append("室外三面台阶 ST%d 附近未标室外标高，按 %d 级×150mm 推算高差 %gmm。" % (len(steps) + 1, n_treads, -gz))
            steps.append(build_step_geometry(gbox, out_n, n_treads, -20.0, gz, 0.0, kind="wrap3", sid="ST%d" % (len(steps) + 1)))
            continue

        # 判别 2：单向直跑室外台阶（如教学楼南主入口台阶 + 缓冲平台 + 两侧垂带）
        if len(h_gaps) >= 1 or len(v_gaps) >= 1:
            horiz_treads = len(h_gaps) >= len(v_gaps)
            tread_pos = hu if horiz_treads else vu
            # 只取属于等距踏步簇的位置
            cluster = [tread_pos[0]]
            best_cluster = []
            for p in tread_pos[1:]:
                if 220.0 <= p - cluster[-1] <= 420.0:
                    cluster.append(p)
                else:
                    if len(cluster) > len(best_cluster):
                        best_cluster = cluster
                    cluster = [p]
            if len(cluster) > len(best_cluster):
                best_cluster = cluster
            if len(best_cluster) >= 2:
                n_treads = len(best_cluster)
                gz, measured = _local_ground_z((cx, cy), outdoor_elevs, fallback_drop=n_treads * 150.0)
                if not measured:
                    assumptions.append("室外台阶 ST%d 附近未标室外标高，按 %d 级×150mm 推算高差 %gmm。" % (len(steps) + 1, n_treads, -gz))
                # 检测两侧 120..360mm 宽的垂带矮墙（Cheek Walls）
                cheeks = []
                side_segs = v_segs if horiz_treads else h_segs
                s_pos = sorted({p for p, _, _, l in side_segs if l >= (gh if horiz_treads else gw) * 0.6})
                x_in0, x_in1 = (gbox[0], gbox[2]) if horiz_treads else (gbox[1], gbox[3])
                if len(s_pos) >= 4:
                    left_w = s_pos[1] - s_pos[0]
                    right_w = s_pos[-1] - s_pos[-2]
                    if 100.0 <= left_w <= 400.0:
                        x_in0 = s_pos[1]
                        cbox = (s_pos[0], gbox[1], s_pos[1], gbox[3]) if horiz_treads else (gbox[0], s_pos[0], gbox[2], s_pos[1])
                        cheeks.append({"polygon": _rect_poly(*cbox), "z0": gz, "z1": 180.0})
                    if 100.0 <= right_w <= 400.0:
                        x_in1 = s_pos[-2]
                        cbox = (s_pos[-2], gbox[1], s_pos[-1], gbox[3]) if horiz_treads else (gbox[0], s_pos[-2], gbox[2], s_pos[-1])
                        cheeks.append({"polygon": _rect_poly(*cbox), "z0": gz, "z1": 180.0})
                inner_box = (x_in0, gbox[1], x_in1, gbox[3]) if horiz_treads else (gbox[0], x_in0, gbox[2], x_in1)
                # 缓冲平台深度 = 贴墙边到第一道踏步线的距离
                if horiz_treads:
                    dir_v = (0.0, 1.0 if out_n[1] >= 0 else -1.0)
                    wall_c = gbox[1] if dir_v[1] > 0 else gbox[3]
                    first_t = min(best_cluster) if dir_v[1] > 0 else max(best_cluster)
                    landing_d = max(0.0, abs(first_t - wall_c))
                else:
                    dir_v = (1.0 if out_n[0] >= 0 else -1.0, 0.0)
                    wall_c = gbox[0] if dir_v[0] > 0 else gbox[2]
                    first_t = min(best_cluster) if dir_v[0] > 0 else max(best_cluster)
                    landing_d = max(0.0, abs(first_t - wall_c))
                steps.append(
                    build_step_geometry(
                        inner_box,
                        dir_v,
                        n_treads,
                        -20.0,
                        gz,
                        landing_depth=landing_d,
                        kind="straight",
                        cheeks=cheeks or None,
                        sid="ST%d" % (len(steps) + 1),
                    )
                )
                continue

        # 判别 3：室外无障碍坡道（附近有「坡道 / 1:12 / i=...」文字，或长宽比 ≥ 3 的双线斜坡通道）
        near_slope_txts = [
            t for t in (texts or [])
            if gbox[0] - 1200 <= text_point(t)[0] <= gbox[2] + 1200
            and gbox[1] - 1200 <= text_point(t)[1] <= gbox[3] + 1200
            and SLOPE_TEXT_RE.search(t.get("text") or "")
        ]
        if near_slope_txts and max(gw, gh) >= 2400 and min(gw, gh) >= 900:
            slope_ratio = 1.0 / 12.0
            for st in near_slope_txts:
                m = SLOPE_TEXT_RE.search(st.get("text") or "")
                if m and m.group("denom"):
                    slope_ratio = 1.0 / max(float(m.group("denom")), 4.0)
                    break
                if m and m.group("pct"):
                    slope_ratio = float(m.group("pct")) / 100.0
                    break
            run_len = max(gw, gh)
            width_r = min(gw, gh)
            gz, measured = _local_ground_z((cx, cy), outdoor_elevs, fallback_drop=min(900.0, run_len * slope_ratio))
            if not measured:
                assumptions.append("室外坡道 RP%d 附近未标室外标高，按坡度与长度推算高差 %gmm。" % (len(ramps) + 1, -gz))
            # 离建筑轮廓远的一端是坡底（z_start = gz），近的一端是坡顶（z_end = -20）
            if gw >= gh:
                p_left, p_right = (gbox[0], cy), (gbox[2], cy)
                d_l = _dist_to_outline_edge(p_left, outline)[0]
                d_r = _dist_to_outline_edge(p_right, outline)[0]
                pts_r = [p_left, p_right] if d_l >= d_r else [p_right, p_left]
            else:
                p_bot, p_top = (cx, gbox[1]), (cx, gbox[3])
                d_b = _dist_to_outline_edge(p_bot, outline)[0]
                d_t = _dist_to_outline_edge(p_top, outline)[0]
                pts_r = [p_bot, p_top] if d_b >= d_t else [p_top, p_bot]
            ramp = build_ramp_geometry(pts_r, min(width_r, 2000.0), gz, -20.0, rid="RP%d" % (len(ramps) + 1))
            if ramp:
                ramps.append(ramp)
    return steps, ramps


def _detect_apron(ground_recs, outline, outdoor_elevs, steps=None, ramps=None):
    """识别环绕建筑外墙外皮 500..1500mm 的散水带（如社区图书馆 2D_GROUND 图层外扩折线 + 45° 斜角缝）。"""
    if not ground_recs or not outline:
        return None
    ob = bbox_of(outline)
    excl_boxes = [bbox_of(st["box"]) for st in (steps or []) if st.get("box")]
    for rm in ramps or []:
        for seg in rm.get("segments") or []:
            if seg.get("polygon"):
                excl_boxes.append(bbox_of(seg["polygon"]))
    offsets = []
    diag_corners = 0
    for rec in ground_recs:
        for a, b in segments_of(rec):
            slen = math.hypot(b[0] - a[0], b[1] - a[1])
            mid = ((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0)
            if any(eb[0] - 80 <= mid[0] <= eb[2] + 80 and eb[1] - 80 <= mid[1] <= eb[3] + 80 for eb in excl_boxes):
                continue
            if 500 <= slen <= 2200 and 0.65 <= abs(b[0] - a[0]) / max(abs(b[1] - a[1]), 1.0) <= 1.45:
                diag_corners += 1
            elif slen >= 3000:
                if point_in_polygon(mid, outline):
                    continue
                info = _dist_to_outline_edge(mid, outline)
                if info and 450.0 <= info[0] <= 1500.0:
                    offsets.append((info[0], slen))
    if len(offsets) < 2 and diag_corners < 2:
        return None
    if offsets:
        # 按 50mm 分桶并按线段长度加权取众数，避免局部构件干扰散水标准宽度
        buckets = {}
        for dist_v, w_len in offsets:
            bk = round(dist_v / 50.0) * 50.0
            buckets[bk] = buckets.get(bk, 0.0) + w_len
        best_bk = max(buckets.items(), key=lambda kv: kv[1])[0]
        near_vals = [d for d, _w in offsets if abs(d - best_bk) <= 60.0]
        width = round(sum(near_vals) / len(near_vals))
    else:
        width = 800
    gz, _ = _local_ground_z(((ob[0] + ob[2]) / 2.0, (ob[1] + ob[3]) / 2.0), outdoor_elevs, fallback_drop=None)
    return {"width": r(width), "z": r(gz if gz is not None else 0.0)}


def _detect_canopies_and_trims(canopy_recs, trim_recs, outline, storey, outdoor_elevs):
    """识别外门上方的入口雨篷（KX 看线框）与贴外墙外皮的装饰壁柱 / 竖向遮阳翼墙（立面墙线）。"""
    canopies = []
    trims = []
    if not outline:
        return canopies, trims

    # 1. 入口雨篷：KX / 雨篷图层上位于外轮廓外侧且紧贴外墙的矩形框（面积 ≥ 1.2㎡，过滤 500×500 散水雨水口小方框）
    for grp in group_records(canopy_recs or [], 150.0):
        b = grp["bbox"]
        w, h = b[2] - b[0], b[3] - b[1]
        if w * h < 1.2e6 or min(w, h) < 700 or max(w, h) > 25000:
            continue
        cx, cy = (b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0
        if point_in_polygon((cx, cy), outline):
            continue
        info = _dist_to_outline_edge((cx, cy), outline)
        if not info or info[0] > max(w, h) * 0.75 + 400:
            continue
        canopies.append(
            {
                "id": "CP%d" % (len(canopies) + 1),
                "polygon": _rect_poly(*b),
                "z": r(min(storey - 200.0, 2700.0)),
                "thickness": 150,
                "fascia": 220,
            }
        )

    # 2. 装饰壁柱 / 竖向翼墙 / 花池（立面墙线图层上紧贴外墙外皮的闭合或三面凸块）
    for grp in group_records(trim_recs or [], 80.0):
        b = grp["bbox"]
        w, h = b[2] - b[0], b[3] - b[1]
        if max(w, h) < 150 or min(w, h) < 60 or max(w, h) > 4000 or min(w, h) > 1200:
            continue
        cx, cy = (b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0
        if point_in_polygon((cx, cy), outline):
            continue
        info = _dist_to_outline_edge((cx, cy), outline)
        if not info or info[0] > 900.0:
            continue
        gz, _ = _local_ground_z((cx, cy), outdoor_elevs, fallback_drop=None)
        z0 = gz if gz is not None else 0.0
        aspect = max(w, h) / max(min(w, h), 1.0)
        kind = "fin" if min(w, h) <= 160 and aspect >= 2.5 else "pilaster"
        trims.append(
            {
                "id": "TR%d" % (len(trims) + 1),
                "kind": kind,
                "polygon": _rect_poly(*b),
                "z0": r(z0),
                "z1": r(storey),
            }
        )
    return canopies, trims


def extract_site(records_by_role, outdoor_stair_recs, walls, texts, storey, tr_fn):
    """提取首层室外场地与平面装饰构件并转换到 plan 坐标。无任何室外证据时返回 (None, [], [])。"""
    outline = building_outline(walls)
    if not outline or len(outline) < 3:
        return None, [], []

    assumptions, warnings = [], []
    outdoor_elevs = _outdoor_elevations(texts, outline)
    steps, ramps = _detect_steps_and_ramps(
        records_by_role.get("ground", []),
        outdoor_stair_recs,
        texts,
        outline,
        outdoor_elevs,
        assumptions,
        warnings,
    )
    apron = _detect_apron(records_by_role.get("ground", []), outline, outdoor_elevs, steps=steps, ramps=ramps)
    canopies, trims = _detect_canopies_and_trims(
        records_by_role.get("canopy", []),
        records_by_role.get("trim", []),
        outline,
        storey,
        outdoor_elevs,
    )

    # 局部基座（Plinth）：只有存在室外负标高（实测或由室外台阶/坡道推算）时，才为外轮廓每条边赋就近的室外标高
    step_bottoms = [((s["box"][0][0] + s["box"][2][0]) / 2.0, (s["box"][0][1] + s["box"][2][1]) / 2.0, float(s["z_bottom"])) for s in steps if float(s["z_bottom"]) < -20.0]
    ramp_bottoms = [(rp_item["points"][0][0], rp_item["points"][0][1], float(rp_item["z_start"])) for rp_item in ramps if float(rp_item["z_start"]) < -20.0]
    elev_sources = outdoor_elevs + step_bottoms + ramp_bottoms

    if not steps and not ramps and not apron and not canopies and not trims and not elev_sources:
        return None, [], []

    def trp(poly):
        return [rp(tr_fn(p)) for p in poly]

    out_steps = []
    for st in steps:
        item = dict(
            st,
            box=trp(st["box"]),
            treads=[{"polygon": trp(t["polygon"]), "z0": r(t["z0"]), "z1": r(t["z1"])} for t in st["treads"]],
        )
        if st.get("landing"):
            item["landing"] = {"polygon": trp(st["landing"]["polygon"]), "z0": r(st["landing"]["z0"]), "z1": r(st["landing"]["z1"])}
        if st.get("cheeks"):
            item["cheeks"] = [{"polygon": trp(c["polygon"]), "z0": r(c["z0"]), "z1": r(c["z1"])} for c in st["cheeks"]]
        out_steps.append(item)

    out_ramps = []
    for rm in ramps:
        item = dict(
            rm,
            points=[rp(tr_fn(p)) for p in rm["points"]],
            segments=[
                dict(
                    seg,
                    start=rp(tr_fn(seg["start"])),
                    end=rp(tr_fn(seg["end"])),
                    polygon=trp(seg["polygon"]),
                    curbs=[{"start": rp(tr_fn(cb["start"])), "end": rp(tr_fn(cb["end"]))} for cb in seg["curbs"]],
                )
                for seg in rm["segments"]
            ],
        )
        if rm.get("landings"):
            item["landings"] = [{"polygon": trp(ld["polygon"]), "z0": r(ld["z0"]), "z1": r(ld["z1"])} for ld in rm["landings"]]
        if rm.get("railings"):
            item["railings"] = [{"points": [[r(tr_fn((p[0], p[1]))[0]), r(tr_fn((p[0], p[1]))[1]), r(p[2])] for p in rl["points"]]} for rl in rm["railings"]]
        out_ramps.append(item)

    out_canopies = [dict(cp, polygon=trp(cp["polygon"])) for cp in canopies]
    out_trims = [dict(tm, polygon=trp(tm["polygon"])) for tm in trims]

    plinth_segments = []
    ground_elev = None
    if elev_sources:
        ground_elev = r(min(z for _, _, z in elev_sources) if len(elev_sources) == 1 else sorted(z for _, _, z in elev_sources)[len(elev_sources) // 2])
        for i in range(len(outline)):
            a = outline[i]
            b = outline[(i + 1) % len(outline)]
            if math.dist(a, b) < 80.0:
                continue
            mid = ((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0)
            nearest_z = min(elev_sources, key=lambda item: math.hypot(item[0] - mid[0], item[1] - mid[1]))[2]
            if nearest_z < -20.0:
                plinth_segments.append({"start": rp(tr_fn(a)), "end": rp(tr_fn(b)), "z0": r(nearest_z), "z1": 0})

    site = {
        **({"ground_elevation": ground_elev} if ground_elev is not None else {}),
        **({"plinth_segments": plinth_segments} if plinth_segments else {}),
        **({"steps": out_steps} if out_steps else {}),
        **({"ramps": out_ramps} if out_ramps else {}),
        **({"apron": apron} if apron else {}),
        **({"canopies": out_canopies} if out_canopies else {}),
        **({"trims": out_trims} if out_trims else {}),
    }
    return site if site else None, assumptions, warnings


def translate_site(site, dx, dy):
    """多层轴网对齐平移平面时，同步平移首层室外场地的所有二维/三维坐标。"""
    if not site or (abs(dx) < 1e-9 and abs(dy) < 1e-9):
        return
    mv = lambda p: [round(p[0] + dx, 1), round(p[1] + dy, 1)]
    mv3 = lambda p: [round(p[0] + dx, 1), round(p[1] + dy, 1), p[2]]
    for seg in site.get("plinth_segments") or []:
        seg["start"], seg["end"] = mv(seg["start"]), mv(seg["end"])
    for st in site.get("steps") or []:
        st["box"] = [mv(p) for p in st.get("box") or []]
        if st.get("landing"):
            st["landing"]["polygon"] = [mv(p) for p in st["landing"]["polygon"]]
        for trd in st.get("treads") or []:
            trd["polygon"] = [mv(p) for p in trd["polygon"]]
        for ck in st.get("cheeks") or []:
            ck["polygon"] = [mv(p) for p in ck["polygon"]]
    for rm in site.get("ramps") or []:
        rm["points"] = [mv(p) for p in rm.get("points") or []]
        for seg in rm.get("segments") or []:
            seg["start"], seg["end"] = mv(seg["start"]), mv(seg["end"])
            seg["polygon"] = [mv(p) for p in seg["polygon"]]
            for cb in seg.get("curbs") or []:
                cb["start"], cb["end"] = mv(cb["start"]), mv(cb["end"])
        for ld in rm.get("landings") or []:
            ld["polygon"] = [mv(p) for p in ld["polygon"]]
        for rl in rm.get("railings") or []:
            rl["points"] = [mv3(p) for p in rl["points"]]
    for cp in site.get("canopies") or []:
        cp["polygon"] = [mv(p) for p in cp.get("polygon") or []]
    for tm in site.get("trims") or []:
        tm["polygon"] = [mv(p) for p in tm.get("polygon") or []]


def rebuild_site(site, walls, storey):
    """人工审核框新增或修改了室外台阶 / 坡道 / 雨篷 / 壁柱参数后，重算派生几何（treads / segments / plinth）。"""
    if not site:
        return None
    out = dict(site)
    elev_pts = []
    if out.get("steps"):
        rebuilt_steps = []
        for idx, st in enumerate(out["steps"]):
            box = st.get("box")
            if not box or len(box) < 4:
                continue
            xs = [p[0] for p in box]
            ys = [p[1] for p in box]
            b4 = (min(xs), min(ys), max(xs), max(ys))
            dvec = st.get("direction") or [0.0, -1.0]
            rebuilt = build_step_geometry(
                b4,
                dvec,
                int(st.get("count") or 3),
                float(st.get("z_top") if st.get("z_top") is not None else -20.0),
                float(st.get("z_bottom") if st.get("z_bottom") is not None else -450.0),
                landing_depth=float(st.get("landing_depth") or 0.0),
                kind=st.get("kind") or "straight",
                cheeks=st.get("cheeks"),
                sid=st.get("id") or ("ST%d" % (idx + 1)),
            )
            if st.get("manual"):
                rebuilt["manual"] = True
            # 转成整数/一位小数列表
            rebuilt["box"] = [rp(p) for p in rebuilt["box"]]
            rebuilt["treads"] = [{"polygon": [rp(p) for p in t["polygon"]], "z0": r(t["z0"]), "z1": r(t["z1"])} for t in rebuilt["treads"]]
            if rebuilt.get("landing"):
                rebuilt["landing"]["polygon"] = [rp(p) for p in rebuilt["landing"]["polygon"]]
            rebuilt_steps.append(rebuilt)
            elev_pts.append(((b4[0] + b4[2]) / 2.0, (b4[1] + b4[3]) / 2.0, float(rebuilt["z_bottom"])))
        out["steps"] = rebuilt_steps

    if out.get("ramps"):
        rebuilt_ramps = []
        for idx, rm in enumerate(out["ramps"]):
            pts = rm.get("points") or []
            if len(pts) < 2:
                continue
            rebuilt = build_ramp_geometry(
                pts,
                float(rm.get("width") or 1500.0),
                float(rm.get("z_start") if rm.get("z_start") is not None else -450.0),
                float(rm.get("z_end") if rm.get("z_end") is not None else -20.0),
                curb_height=float(rm.get("curb_height") if rm.get("curb_height") is not None else 100.0),
                handrail=rm.get("handrail", True),
                rid=rm.get("id") or ("RP%d" % (idx + 1)),
            )
            if rebuilt:
                if rm.get("manual"):
                    rebuilt["manual"] = True
                rebuilt_ramps.append(rebuilt)
                elev_pts.append((pts[0][0], pts[0][1], float(rebuilt["z_start"])))
        out["ramps"] = rebuilt_ramps

    if out.get("ground_elevation") is not None and float(out["ground_elevation"]) < -20.0 and not elev_pts:
        elev_pts.append((0.0, 0.0, float(out["ground_elevation"])))

    outline = building_outline(walls) if walls else None
    if outline and elev_pts:
        segs = []
        for i in range(len(outline)):
            a, b = outline[i], outline[(i + 1) % len(outline)]
            if math.dist(a, b) < 80.0:
                continue
            mid = ((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0)
            nz = min(elev_pts, key=lambda item: math.hypot(item[0] - mid[0], item[1] - mid[1]))[2]
            if nz < -20.0:
                segs.append({"start": rp(a), "end": rp(b), "z0": r(nz), "z1": 0})
        if segs:
            out["plinth_segments"] = segs
            out["ground_elevation"] = r(min(z for _, _, z in elev_pts))
    return out
