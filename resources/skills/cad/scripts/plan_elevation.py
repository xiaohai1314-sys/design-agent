#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""立面图 / 剖面图解析与三维配准：提取标高链、轴号配准、外窗真实窗台与跨层半层窗、女儿墙真实高度、横向腰线与外立面分色。

核心原则：
1. 不写死任何项目固定值（如层高或 -0.450 室内外高差）：图上读到什么标高就按什么算，读不到保持原平面设置并在 assumptions 说明。
2. 纯几何入口 `analyze_elevation_frame(records, texts)` 不依赖 ezdxf，可直接单元测试；
   文件级入口 `load_elevation_sources` 支持同一 DWG 内的立面/剖面图框（如教学楼 frame-3/frame-6）及独立立面/剖面文件（如 南立面.dwg）。
"""
import math
import re
import statistics
from pathlib import Path

import cad_core
from plan_column import piece_point
from plan_geom import bbox_of, dot, point_in_polygon, polygon_area, r, rp, segments_of, text_point
from plan_room import merge_collinear_points
from plan_vertical import building_outline, relayout_stair, stair_cuts_for_room

ELEV_TITLE_RE = re.compile(r"立面|剖面")
ELEV_NUM_RE = re.compile(r"^\s*(?P<pm>%%[pP]|±)?\s*(?P<val>[+-]?\d{1,3}\.\d{2,3})\s*$")
AXIS_LABEL_RE = re.compile(r"^(?:[1-9]\d?|[A-HJ-NP-Z])$")
ELEV_DIM_LAYER_RE = re.compile(r"dim_elev|elev|标高|symb", re.I)
AXIS_LAYER_RE = re.compile(r"axis|dote|grid|轴", re.I)
WINDOW_LAYER_RE = re.compile(r"window|wind|e_window|窗|glaz|幕墙", re.I)
LINE_LAYER_RE = re.compile(r"分隔线|线脚|腰线|e_line|cornice|trim", re.I)
GROUND_LAYER_RE = re.compile(r"ground|地平|地面|散水", re.I)
MATERIAL_BASE_RE = re.compile(r"石材|干挂|花岗岩|蘑菇石|文化石|面砖|基座", re.I)
MATERIAL_MAIN_RE = re.compile(r"涂料|真石漆|质感漆|乳胶漆|铝板|幕墙", re.I)

UNIT_TO_MM = {0: 1.0, 1: 25.4, 2: 304.8, 4: 1.0, 5: 10.0, 6: 1000.0}


def parse_elevation_value(text):
    """标高文字 → 毫米值（如 '±0.000' → 0.0, '-0.450' → -450.0, '18.000' → 18000.0）；非标高返回 None。"""
    raw = (text or "").strip()
    m = ELEV_NUM_RE.match(raw)
    if not m:
        return None
    val = float(m.group("val"))
    if m.group("pm") and abs(val) < 1e-6:
        return 0.0
    if abs(val) > 350.0:
        return None
    return round(val * 1000.0, 1)


def _symbol_tip_y(anchor, z_mm, elev_Pool, ground_ys):
    """标高数字通常写在标高三角符号上方约 300~450mm 的横线上，三角尖端（或地平线）才是真实几何标高线。"""
    ax, ay = anchor
    best = None
    for sx, sy0, sx1, sy1 in elev_Pool:
        if sx - 1800 <= ax <= sx1 + 1800 and sy0 - 200 <= ay <= sy1 + 800:
            # 标高符号三角尖端是该局部图元簇的最低点（或正标高横线下的顶点）
            dy = ay - sy0
            if 100.0 <= dy <= 650.0:
                if best is None or abs(sx - ax) < best[0]:
                    best = (abs(sx - ax), sy0)
    if best is not None:
        return best[1]
    if abs(z_mm) < 1.0 and ground_ys:
        near = [gy for gy in ground_ys if 0 <= ay - gy <= 700]
        if near:
            return max(near)
    return None


def fit_vertical_axis(texts, records=None):
    """拟合图面竖向坐标 Y → 真实标高 Z(mm)：Z = (Y - y_zero) * scale_z。

    返回 dict: {y_zero, scale_z, markers, stack_levels, inline_levels, ground_elevation} 或 None。
    """
    markers = []
    for t in texts or []:
        z = parse_elevation_value(t.get("text"))
        if z is None:
            continue
        anc = t.get("anchor") or text_point(t)
        markers.append({"z": z, "x": float(anc[0]), "y": float(anc[1]), "text": t.get("text", "").strip(), "layer": t.get("layer", "")})
    if len(markers) < 2:
        return None

    # 先用非负标高拟合斜率 scale_z（负标高符号朝向可能相反，文字与三角尖的偏置和正标高不同）
    pos = [m for m in markers if m["z"] >= -1e-6]
    pool = pos if len(pos) >= 2 else markers
    slopes = []
    for i in range(len(pool)):
        for j in range(i + 1, len(pool)):
            dz = pool[j]["z"] - pool[i]["z"]
            dy = pool[j]["y"] - pool[i]["y"]
            if abs(dz) >= 1000.0 and abs(dy) > 10.0:
                s = dz / dy
                if 0.05 <= s <= 200.0:
                    slopes.append(s)
    if not slopes:
        return None
    scale_z = statistics.median(slopes)
    # 常见整比例吸附（1:1 → 1.0, 1:100 图纸空间 → 100.0, 1:50 → 50.0）
    for std in (1.0, 0.5, 2.0, 10.0, 50.0, 100.0, 200.0):
        if abs(scale_z - std) / std < 0.015:
            scale_z = std
            break

    # 过滤离群标高文字：计算每个点的隐含 y_zero_text = y - z / scale_z
    implied = [m["y"] - m["z"] / scale_z for m in pool]
    med_y0 = statistics.median(implied)
    inliers = [m for m in markers if abs((m["y"] - m["z"] / scale_z) - med_y0) <= (1200.0 / scale_z)]
    if len(inliers) < 2:
        return None
    pos_inliers = [m for m in inliers if m["z"] >= -1e-6]
    text_y0 = statistics.median([m["y"] - m["z"] / scale_z for m in (pos_inliers or inliers)])

    # 校准文字基线到标高三角尖端 / 地平线的固定偏置（天正标高文字在横线上方约 350~420mm）
    elev_boxes = []
    ground_ys = []
    for rec in records or []:
        pts = rec.get("points") or []
        if not pts:
            continue
        box = rec.get("bbox") or bbox_of(pts)
        lyr = rec.get("layer", "")
        if ELEV_DIM_LAYER_RE.search(lyr) and (box[2] - box[0]) < 2500 and (box[3] - box[1]) < 1200:
            elev_boxes.append(box)
        elif GROUND_LAYER_RE.search(lyr) and (box[3] - box[1]) < 50 and (box[2] - box[0]) > 2000:
            ground_ys.append((box[1] + box[3]) / 2.0)

    tip_offsets = []
    for m in pos_inliers:
        tip = _symbol_tip_y((m["x"], m["y"]), m["z"], elev_boxes, None)
        if tip is not None:
            tip_offsets.append((m["y"] - m["z"] / scale_z) - (tip - m["z"] / scale_z))
    # 若地平线层存在且图上有负标高（如 -450），地平线 Y + |ground_z|/scale_z 也能精确锁死几何零点
    neg_zs = sorted({m["z"] for m in inliers if -5000.0 <= m["z"] < -40.0})
    ground_z = neg_zs[-1] if neg_zs else None
    y_zero = text_y0
    if ground_ys and ground_z is not None:
        g_line = max(ground_ys)
        cand_y0 = g_line - ground_z / scale_z
        if 0.0 <= text_y0 - cand_y0 <= 700.0 / scale_z:
            y_zero = cand_y0
    elif tip_offsets:
        y_zero = text_y0 - statistics.median(tip_offsets)

    # 按 X 坐标分列：外侧标高柱（出现 ≥ 3 个层标高的竖列）给出主结构层标高；建筑内部零散标高是窗台/休息平台
    cols = []
    for m in sorted(inliers, key=lambda item: item["x"]):
        for col in cols:
            if abs(m["x"] - col["x"]) <= 1800.0 / scale_z:
                col["items"].append(m)
                col["x"] = sum(x["x"] for x in col["items"]) / len(col["items"])
                break
        else:
            cols.append({"x": m["x"], "items": [m]})

    xs_all = [c["x"] for c in cols]
    x_span = max(xs_all) - min(xs_all) if len(xs_all) >= 2 else 0.0
    stack_zs = set()
    inline_zs = set()
    for c in cols:
        zs = sorted({m["z"] for m in c["items"] if m["z"] >= 0.0})
        near_edge = x_span > 5000 and (c["x"] - min(xs_all) <= x_span * 0.18 or max(xs_all) - c["x"] <= x_span * 0.18)
        # 主标高柱特征：含 0.000 或在两侧边缘且 ≥ 4 个标高点
        if (0.0 in zs and len(zs) >= 3) or (near_edge and len(zs) >= 4):
            stack_zs.update(zs)
        else:
            inline_zs.update(zs)
    if not stack_zs:
        # 单列标高（简单剖面图只画了一列标高）
        best_col = max(cols, key=lambda c: len(c["items"]))
        stack_zs.update(m["z"] for m in best_col["items"] if m["z"] >= 0.0)

    return {
        "y_zero": round(y_zero, 3),
        "scale_z": scale_z,
        "ground_elevation": ground_z,
        "stack_levels": sorted(stack_zs),
        "inline_levels": sorted(inline_zs - stack_zs),
        "all_levels": sorted({m["z"] for m in inliers}),
        "x_range": [min(m["x"] for m in inliers), max(m["x"] for m in inliers)],
    }


def split_subdrawings(texts, records, region=None):
    """一张图框里可能并排画着「立面图 + 1-1 剖面图」（如教学楼 frame-6）：按标题文字与轴号范围拆成独立子视图。"""
    titles = []
    for t in texts or []:
        txt = (t.get("text") or "").strip()
        if ELEV_TITLE_RE.search(txt):
            anc = t.get("anchor") or text_point(t)
            titles.append({"text": txt, "x": float(anc[0]), "y": float(anc[1])})
    if len(titles) < 2:
        return [{"title": titles[0]["text"] if titles else "", "texts": texts, "records": records}]
    titles.sort(key=lambda item: item["x"])
    # 合并距离很近的标题词
    merged = [titles[0]]
    for item in titles[1:]:
        if item["x"] - merged[-1]["x"] < 8000:
            merged[-1]["text"] += " " + item["text"]
        else:
            merged.append(item)
    if len(merged) < 2:
        return [{"title": merged[0]["text"], "texts": texts, "records": records}]

    cuts = [(merged[i]["x"] + merged[i + 1]["x"]) / 2.0 for i in range(len(merged) - 1)]
    bounds = [-math.inf, *cuts, math.inf]
    views = []
    for i, m in enumerate(merged):
        lo, hi = bounds[i], bounds[i + 1]
        sub_t = [t for t in texts if lo <= float((t.get("anchor") or text_point(t))[0]) < hi]
        sub_r = []
        for r_item in records or []:
            b = r_item.get("bbox") or (bbox_of(r_item["points"]) if r_item.get("points") else None)
            if b and lo <= (b[0] + b[2]) / 2.0 < hi:
                sub_r.append(r_item)
        views.append({"title": m["text"], "texts": sub_t, "records": sub_r})
    return views


def extract_elevation_axes(texts, y_zero):
    """提取立面图底部或顶部的定位轴号 [(label, x), ...]，只取同一水平带上的轴号圆圈文字（排除图名里的 '1 - 11 立面图'）。"""
    cands = []
    for t in texts or []:
        txt = (t.get("text") or "").strip().upper()
        if not AXIS_LABEL_RE.match(txt):
            continue
        lyr = t.get("layer") or ""
        anc = t.get("anchor") or text_point(t)
        pt = text_point(t)
        # 优先认 AXIS_TEXT / AXIS 图层；否则要求离图名行有一定距离
        is_axis_lyr = bool(AXIS_LAYER_RE.search(lyr))
        cands.append({"label": txt, "x": float(pt[0]), "y": float(anc[1]), "axis_layer": is_axis_lyr})
    if not cands:
        return []
    preferred = [c for c in cands if c["axis_layer"]]
    use = preferred if len(preferred) >= 2 else cands
    # 按 Y 聚类，取同一排轴号
    rows = []
    for c in sorted(use, key=lambda item: item["y"]):
        for row in rows:
            if abs(c["y"] - row["y"]) <= 800.0:
                row["items"].append(c)
                break
        else:
            rows.append({"y": c["y"], "items": [c]})
    best_row = max(rows, key=lambda r_item: (len({x["label"] for x in r_item["items"]}), -abs(r_item["y"] - y_zero)))
    by_label = {}
    for item in sorted(best_row["items"], key=lambda x: x["x"]):
        by_label.setdefault(item["label"], item["x"])
    return sorted(by_label.items(), key=lambda kv: kv[1])


def analyze_elevation_frame(records, texts, title=""):
    """解析单个立面或剖面子视图，返回结构化几何信息（不绑定具体平面）。"""
    vert = fit_vertical_axis(texts, records)
    if not vert:
        return None
    y0 = vert["y_zero"]
    kz = vert["scale_z"]
    to_z = lambda y: round((float(y) - y0) * kz, 1)

    axes = extract_elevation_axes(texts, y0)
    is_section = "剖" in (title or "") or any("剖面" in (t.get("text") or "") for t in texts or [])

    # 1. 提取立面窗框矩形（WINDOW / E_WINDOW 图层上的连通矩形簇）
    win_boxes = []
    win_recs = [rec for rec in (records or []) if WINDOW_LAYER_RE.search(rec.get("layer", ""))]
    # 按空间邻近聚类窗框线
    clusters = []
    for rec in win_recs:
        pts = rec.get("points") or []
        if not pts:
            continue
        b = list(rec.get("bbox") or bbox_of(pts))
        if b[2] - b[0] > 15000 or b[3] - b[1] > 15000:
            continue
        merged_flag = False
        for cl in clusters:
            cb = cl["bbox"]
            if not (b[2] < cb[0] - 40 or cb[2] < b[0] - 40 or b[3] < cb[1] - 40 or cb[3] < b[1] - 40):
                cb[0], cb[1] = min(cb[0], b[0]), min(cb[1], b[1])
                cb[2], cb[3] = max(cb[2], b[2]), max(cb[3], b[3])
                cl["recs"].append(rec)
                merged_flag = True
                break
        if not merged_flag:
            clusters.append({"bbox": b, "recs": [rec]})

    for cl in clusters:
        bx0, by0, bx1, by1 = cl["bbox"]
        w_mm = (bx1 - bx0) * kz
        h_mm = (by1 - by0) * kz
        if w_mm < 350 or h_mm < 350:
            continue
        # 统计内部竖梃位置（贯穿 ≥60% 窗高的内部竖线）
        v_xs = []
        for rec in cl["recs"]:
            for p0, p1 in segments_of(rec):
                if abs(p0[0] - p1[0]) < 5.0 and abs(p1[1] - p0[1]) >= (by1 - by0) * 0.55:
                    if bx0 + 80.0 / kz < p0[0] < bx1 - 80.0 / kz:
                        v_xs.append(p0[0])
        v_xs.sort()
        mullions = []
        for vx in v_xs:
            if not mullions or vx - mullions[-1] > 120.0 / kz:
                mullions.append(vx)
        win_boxes.append(
            {
                "x0": round(bx0, 1),
                "x1": round(bx1, 1),
                "z0": to_z(by0),
                "z1": to_z(by1),
                "width": round(w_mm, 1),
                "height": round(h_mm, 1),
                "bays": len(mullions) + 1 if mullions else None,
            }
        )

    # 2. 提取横向腰线 / 分隔线带（水平长线对，间距 60..400mm）
    h_lines = []
    for rec in records or []:
        if not LINE_LAYER_RE.search(rec.get("layer", "")):
            continue
        for p0, p1 in segments_of(rec):
            if abs(p0[1] - p1[1]) <= 2.0 and abs(p1[0] - p0[0]) * kz >= 1200.0:
                h_lines.append((round(to_z((p0[1] + p1[1]) / 2.0), 1), min(p0[0], p1[0]), max(p0[0], p1[0])))
    by_z = {}
    for z_val, x0, x1 in h_lines:
        z_bucket = round(z_val / 20.0) * 20.0
        entry = by_z.setdefault(z_bucket, {"z": z_val, "span": 0.0})
        entry["span"] += (x1 - x0) * kz
    z_bands = sorted((v for v in by_z.values() if v["span"] >= 3000.0), key=lambda item: item["z"])
    cornice_zs = []
    i = 0
    while i < len(z_bands):
        if i + 1 < len(z_bands) and 60.0 <= z_bands[i + 1]["z"] - z_bands[i]["z"] <= 400.0:
            cornice_zs.append({"z": r(z_bands[i]["z"]), "height": r(z_bands[i + 1]["z"] - z_bands[i]["z"]), "projection": 80})
            i += 2
        else:
            i += 1

    # 3. 材质文字线索（不写死：图上有石材/真石漆/涂料引出文字时记下它的标高位置）
    material_hints = []
    for t in texts or []:
        txt = (t.get("text") or "").strip()
        if not txt or len(txt) > 30:
            continue
        anc = t.get("anchor") or text_point(t)
        zt = to_z(anc[1])
        if MATERIAL_BASE_RE.search(txt):
            material_hints.append({"role": "base", "text": txt, "z": zt})
        elif MATERIAL_MAIN_RE.search(txt):
            material_hints.append({"role": "main", "text": txt, "z": zt})

    return {
        "kind": "section" if is_section else "elevation",
        "title": title,
        "vertical": vert,
        "axes": axes,
        "windows": win_boxes,
        "cornices": cornice_zs,
        "material_hints": material_hints,
    }


def _match_elevation_to_plan(elev_view, ref_plan):
    """用立面上的首尾轴号把立面水平坐标 X 映射到基准平面的坐标，并判断立面朝向（south/north/east/west）。"""
    axes = elev_view.get("axes") or []
    plan_axes = {a["label"].upper(): a for a in (ref_plan.get("axes") or {}).get("lines") or []}
    matched = [(lbl, x_elev, plan_axes[lbl]) for lbl, x_elev in axes if lbl.upper() in plan_axes]
    if len(matched) < 2:
        return None
    lbl0, xe0, pa0 = matched[0]
    lbl1, xe1, pa1 = matched[-1]
    if abs(xe1 - xe0) < 100.0:
        return None
    # 数字轴通常是竖向线（dir ≈ (0,1)，控制平面 X 坐标），字母轴通常是水平线（dir ≈ (1,0)，控制平面 Y 坐标）
    d0 = pa0["dir"]
    if abs(d0[1]) > 0.9:
        # 竖向轴线：立面沿 X 展开（南立面或北立面）
        axis_coord = "x"
        u0, u1 = float(pa0["point"][0]), float(pa1["point"][0])
        scale = (u1 - u0) / (xe1 - xe0)
        # 南立面从左往右 X 增大（scale > 0），北立面从左往右 X 减小（scale < 0）
        side = "south" if scale > 0 else "north"
    elif abs(d0[0]) > 0.9:
        # 水平轴线：立面沿 Y 展开（东立面或西立面）
        axis_coord = "y"
        u0, u1 = float(pa0["point"][1]), float(pa1["point"][1])
        scale = (u1 - u0) / (xe1 - xe0)
        # 东立面面向 -X 看，从左(南,Y小)到右(北,Y大) scale > 0；西立面面向 +X 看，从左(北,Y大)到右(南,Y小) scale < 0
        side = "east" if scale > 0 else "west"
    else:
        return None
    if not (0.2 <= abs(scale) <= 200.0):
        return None
    return {
        "axis_coord": axis_coord,
        "side": side,
        "axes_pair": [lbl0, lbl1],
        "xe0": xe0,
        "u0": u0,
        "scale": scale,
    }


def derive_floor_elevations(floors, views):
    """把各立面/剖面提取出的标高链映射到 building['floors']，返回 (floor_specs, roof_parapets, ground_elevation, notes)。

    floor_specs: [{elevation, height}, ...] 与 floors 一一对应；映射不上时返回 None（调用方保留原层高）。
    """
    if not views or not floors:
        return None, {}, None, []
    stack_sets = [v["vertical"]["stack_levels"] for v in views if v.get("vertical") and v["vertical"].get("stack_levels")]
    if not stack_sets:
        return None, {}, None, []

    # 合并所有主标高柱的标高值（容差 30mm 去重）
    raw_zs = sorted(z for s in stack_sets for z in s)
    merged_zs = []
    for z in raw_zs:
        if not merged_zs or z - merged_zs[-1] > 30.0:
            merged_zs.append(z)

    grounds = [v["vertical"]["ground_elevation"] for v in views if v.get("vertical") and v["vertical"].get("ground_elevation") is not None]
    ground_z = statistics.median(grounds) if grounds else None

    # 区分「结构楼面标高」与「女儿墙压顶标高」：
    # 相邻两个标高差在 600..1900mm 之间，往往是屋面上的女儿墙顶（如 18.000 屋面 + 19.500 女儿墙顶，21.600 机房屋面 + 23.100 女儿墙顶），
    # 而正常建筑层高 ≥ 2100mm。
    structural = []
    parapets = {}  # roof_z -> parapet_height
    for z in merged_zs:
        if structural and 500.0 <= z - structural[-1] <= 1950.0:
            parapets[structural[-1]] = round(z - structural[-1], 1)
        else:
            structural.append(z)

    above_floors = [f for f in floors if int(f["level"]) >= 1]
    below_floors = [f for f in floors if int(f["level"]) < 1]
    pos_struct = [z for z in structural if z >= -1.0]
    if not pos_struct or pos_struct[0] > 50.0:
        pos_struct = [0.0, *pos_struct]

    # 主体 + 屋顶出屋面共有 N 个地上层平面时，理想情况有 N+1 个结构标高（含最顶层屋面顶标高）或 N 个（最顶层本身是开放屋面）
    n_above = len(above_floors)
    if len(pos_struct) < n_above:
        # 若中间标准层省略了部分标高（罕见），但首尾跨度正好能被标准层均分，仅在整除合理时补齐，否则放弃自动套用
        return None, parapets, ground_z, ["立面图识别到的楼层标高数（%d）少于平面层数（%d），未自动改写层高。" % (len(pos_struct), n_above)]

    specs = {}
    notes = []
    # 地下层：用负标高或首层层高向下推
    neg_struct = sorted([z for z in structural if z < -2000.0])
    default_h = pos_struct[1] - pos_struct[0] if len(pos_struct) >= 2 else 3000.0
    for idx, bf in enumerate(sorted(below_floors, key=lambda x: -int(x["level"]))):
        if idx < len(neg_struct):
            z_this = neg_struct[-(idx + 1)]
            z_next = 0.0 if idx == 0 else neg_struct[-idx]
            specs[bf["level"]] = {"elevation": round(z_this, 1), "height": round(z_next - z_this, 1)}
        else:
            specs[bf["level"]] = {"elevation": round(int(bf["level"]) * default_h, 1), "height": round(default_h, 1)}

    for idx, af in enumerate(above_floors):
        z_this = pos_struct[idx]
        if idx + 1 < len(pos_struct):
            h_this = pos_struct[idx + 1] - z_this
        else:
            # 最高一层如果是纯屋顶平面且没有更高一层屋面标高，沿用前一层层高
            prev_h = specs[above_floors[idx - 1]["level"]]["height"] if idx > 0 else default_h
            h_this = prev_h
        specs[af["level"]] = {"elevation": round(z_this, 1), "height": round(h_this, 1)}

    notes.append(
        "已从立面/剖面标高链校准各层标高：%s%s。"
        % (
            " → ".join("%gm" % (pos_struct[i] / 1000.0) for i in range(min(len(pos_struct), n_above + 1))),
            ("，室外地坪 %gm" % (ground_z / 1000.0)) if ground_z is not None else "",
        )
    )
    return specs, parapets, ground_z, notes


def update_plan_storey_height(plan, new_height, warnings=None):
    """把单层 plan.json 的层高更新为 new_height：同步墙高、柱高、重排楼梯踏步与洞口。"""
    old_height = float((plan.get("storey") or {}).get("height") or new_height)
    plan["storey"] = dict(plan.get("storey") or {}, height=r(new_height), height_source="calibrated", height_status="confirmed")
    if abs(new_height - old_height) < 1.0:
        return
    for w in plan.get("walls") or []:
        if abs(float(w.get("height") or old_height) - old_height) <= 5.0:
            w["height"] = r(new_height)
    for c in plan.get("columns") or []:
        if abs(float(c.get("height") or old_height) - old_height) <= 5.0:
            c["height"] = r(new_height)
    for o in plan.get("openings") or []:
        sill = float(o.get("sill") or 0)
        h = float(o.get("height") or 0)
        if sill + h > new_height:
            o["height"] = r(max(200.0, new_height - sill))
    new_stairs = []
    for s in plan.get("stairs") or []:
        try:
            st, sw = relayout_stair(s, new_height, kind=s.get("type"))
            if warnings is not None:
                warnings.extend(sw)
            new_stairs.append(
                {
                    "id": st["id"],
                    "type": st["type"],
                    "run_axis": st["run_axis"],
                    "direction": st["direction"],
                    "risers": st["risers"],
                    "riser_height": r(st["riser_height"], 1),
                    "tread": r(st["tread"]),
                    "box": [rp(p) for p in st["box"]],
                    "hole": [rp(p) for p in st["hole"]],
                    "flights": [{"steps": [{"polygon": [rp(p) for p in step["polygon"]], "z0": r(step["z0"], 1), "z1": r(step["z1"], 1)} for step in f["steps"]]} for f in st["flights"]],
                    "landings": [{"polygon": [rp(p) for p in ld["polygon"]], "z0": r(ld["z0"], 1), "z1": r(ld["z1"], 1)} for ld in st["landings"]],
                    "railings": [dict(rl, points=[[r(p[0]), r(p[1]), r(p[2])] for p in rl["points"]], height=r(rl["height"])) for rl in st["railings"]],
                }
            )
        except Exception:
            new_stairs.append(s)
    if new_stairs:
        plan["stairs"] = new_stairs
        for rm in plan.get("rooms") or []:
            cuts = stair_cuts_for_room(rm["polygon"], new_stairs)
            if cuts:
                rm["stair_cuts"] = [{"stair": c["stair"], "polygon": [rp(p) for p in c["polygon"]]} for c in cuts]
            else:
                rm.pop("stair_cuts", None)


def _stamp_elevation_source(opening, view):
    """记录校准该洞口的立面/剖面来源文件、图幅与图名，供构件证据台账回查。"""
    for key, source_key in (
        ("elevation_source", "source_file"),
        ("elevation_frame", "source_frame"),
        ("elevation_frame_label", "source_frame_label"),
        ("elevation_title", "title"),
    ):
        value = view.get(source_key)
        if value:
            opening[key] = value


def _calibrate_facade_windows(floors, view, mapping):
    """按配准好的立面窗框 (u0, u1, z0, z1) 修正对应外墙上窗的真实窗台高、窗高、竖向分格，并识别跨层半层窗。"""
    coord_idx = 0 if mapping["axis_coord"] == "x" else 1
    orth_idx = 1 - coord_idx
    side = mapping["side"]
    calibrated = 0
    spanning_count = 0

    for f_idx, floor in enumerate(floors):
        plan = floor["plan"]
        fz = float(floor["elevation"])
        fh = float((plan.get("storey") or {}).get("height") or 2800.0)
        walls = plan.get("walls") or []
        if not walls:
            continue
        # 找出朝向 side 一侧的外墙（在正交方向靠近极值边界 2500mm 内的平行墙）
        orth_vals = [w["start"][orth_idx] for w in walls] + [w["end"][orth_idx] for w in walls]
        edge_val = min(orth_vals) if side in ("south", "west") else max(orth_vals)
        ext_walls = {}
        for w in walls:
            if abs(w["start"][orth_idx] - w["end"][orth_idx]) > 20.0:
                continue
            if abs(w["start"][orth_idx] - edge_val) <= 2800.0:
                ext_walls[w["id"]] = w
        if not ext_walls:
            continue

        for wb in view.get("windows") or []:
            u_a = mapping["u0"] + (wb["x0"] - mapping["xe0"]) * mapping["scale"]
            u_b = mapping["u0"] + (wb["x1"] - mapping["xe0"]) * mapping["scale"]
            wu0, wu1 = min(u_a, u_b), max(u_a, u_b)
            wz0, wz1 = wb["z0"], wb["z1"]

            # 情况 A：整扇窗落在本层高度范围内
            if wz0 >= fz - 50.0 and wz1 <= fz + fh + 50.0:
                for o in plan.get("openings") or []:
                    if o.get("wall") not in ext_walls or o.get("type") not in ("window", "door"):
                        continue
                    w = ext_walls[o["wall"]]
                    s_u, e_u = w["start"][coord_idx], w["end"][coord_idx]
                    sign = 1.0 if e_u >= s_u else -1.0
                    ou0 = min(s_u + sign * float(o["offset"]), s_u + sign * (float(o["offset"]) + float(o["width"])))
                    ou1 = max(s_u + sign * float(o["offset"]), s_u + sign * (float(o["offset"]) + float(o["width"])))
                    overlap = min(wu1, ou1) - max(wu0, ou0)
                    if overlap >= 0.6 * min(wu1 - wu0, ou1 - ou0):
                        if o["type"] == "window":
                            new_sill = max(0.0, round(wz0 - fz, 1))
                            new_h = min(fh - new_sill, round(wz1 - wz0, 1))
                            if new_h >= 250.0:
                                o["sill"] = r(new_sill)
                                o["height"] = r(new_h)
                                o["sill_source"] = "elevation"
                                o["height_source"] = "elevation"
                                _stamp_elevation_source(o, view)
                                if wb.get("bays") and wb["bays"] >= 2:
                                    o["mullions"] = int(wb["bays"])
                                calibrated += 1
            # 情况 B：跨在楼层分界线上的半层窗（如楼梯间休息平台窗：wz0 在本层上半段，wz1 伸进上一层下半段）
            elif fz + 300.0 < wz0 < fz + fh - 150.0 and wz1 > fz + fh + 150.0 and f_idx + 1 < len(floors):
                upper_floor = floors[f_idx + 1]
                upper_plan = upper_floor["plan"]
                uz = float(upper_floor["elevation"])
                for o in plan.get("openings") or []:
                    if o.get("wall") not in ext_walls or o.get("type") != "window":
                        continue
                    w = ext_walls[o["wall"]]
                    s_u, e_u = w["start"][coord_idx], w["end"][coord_idx]
                    sign = 1.0 if e_u >= s_u else -1.0
                    ou0 = min(s_u + sign * float(o["offset"]), s_u + sign * (float(o["offset"]) + float(o["width"])))
                    ou1 = max(s_u + sign * float(o["offset"]), s_u + sign * (float(o["offset"]) + float(o["width"])))
                    if min(wu1, ou1) - max(wu0, ou0) >= 0.6 * min(wu1 - wu0, ou1 - ou0):
                        # 本层洞口切到层顶，记 full_height 供建模放整樘半层窗；上层对应外墙补切底部缺口
                        sill_low = round(wz0 - fz, 1)
                        o["sill"] = r(sill_low)
                        o["height"] = r(fh - sill_low)
                        o["sill_source"] = "elevation"
                        o["height_source"] = "elevation"
                        _stamp_elevation_source(o, view)
                        o["full_height"] = r(wz1 - wz0)
                        o["spanning"] = "lower"
                        if wb.get("bays") and wb["bays"] >= 2:
                            o["mullions"] = int(wb["bays"])
                        # 在上一层找共线同位置的外墙，切掉底部 [0, wz1 - uz]
                        for uw in upper_plan.get("walls") or []:
                            if abs(uw["start"][orth_idx] - uw["end"][orth_idx]) > 20.0 or abs(uw["start"][orth_idx] - w["start"][orth_idx]) > 80.0:
                                continue
                            us, ue = uw["start"][coord_idx], uw["end"][coord_idx]
                            usign = 1.0 if ue >= us else -1.0
                            u_min, u_max = min(us, ue), max(us, ue)
                            if ou0 >= u_min - 50 and ou1 <= u_max + 50:
                                off_u = (ou0 - us) if usign > 0 else (us - ou1)
                                top_cut = round(wz1 - uz, 1)
                                if top_cut >= 150.0:
                                    # 去掉上层同一位置原本重复按层建的普通窗，换成跨层上半洞口（不重复建窗扇）
                                    upper_plan["openings"] = [
                                        uo
                                        for uo in (upper_plan.get("openings") or [])
                                        if not (uo.get("wall") == uw["id"] and abs(float(uo.get("offset", 0)) - off_u) < 200)
                                    ]
                                    upper_opening = {
                                        "id": "P_SPAN_%s" % o["id"],
                                        "type": "passage",
                                        "wall": uw["id"],
                                        "offset": r(max(0.0, off_u)),
                                        "width": o["width"],
                                        "sill": 0,
                                        "height": r(top_cut),
                                        "spanning": "upper",
                                    }
                                    _stamp_elevation_source(upper_opening, view)
                                    upper_plan.setdefault("openings", []).append(upper_opening)
                                    spanning_count += 1
                                break
    return calibrated, spanning_count


def apply_elevations_to_building(building, views):
    """把解析出的一组立面/剖面视图应用到 building 字典：校准各层标高/层高、女儿墙高、外窗窗台高、腰线与立面分色。"""
    if not views:
        return building
    floors = building.get("floors") or []
    specs, parapets, ground_z, notes = derive_floor_elevations(floors, views)

    if specs:
        for floor in floors:
            sp = specs.get(floor["level"])
            if not sp:
                continue
            floor["elevation"] = r(sp["elevation"])
            floor["height"] = r(sp["height"])
            update_plan_storey_height(floor["plan"], sp["height"], building.setdefault("warnings", []))
        heights_map = {str(f["level"]): f["height"] for f in floors}
        unique_h = sorted(set(heights_map.values()))
        building["storey"] = {"height": unique_h[0] if len(unique_h) == 1 else floors[0]["height"], "per_floor": heights_map}
        # 替换原来的“层高是统一值”假设说明
        building["assumptions"] = [a for a in (building.get("assumptions") or []) if "层高" not in a or "统一值" not in a]
        building["assumptions"].extend(notes)

    # 校准各层屋面女儿墙真实高度（如教学楼 18.000 屋面对应女儿墙高 1500，21.600 对应 1500）
    if parapets:
        for floor in floors:
            roof_z = round(float(floor["elevation"]) + float((floor["plan"].get("storey") or {}).get("height") or 0), 1)
            matched_p = next((ph for rz, ph in parapets.items() if abs(rz - roof_z) <= 100.0), None)
            if matched_p and floor["plan"].get("roof"):
                for pp in floor["plan"]["roof"].get("parapets") or []:
                    pp["height"] = r(matched_p)

    # 结合内联标高（如每层标出的窗台标高 0.900 / 4.500 / 8.100）校准默认外窗窗台高
    inline_sills = []
    for v in views:
        for iz in v["vertical"].get("inline_levels") or []:
            for f in floors:
                rel = iz - float(f["elevation"])
                fh = float((f["plan"].get("storey") or {}).get("height") or 2800.0)
                if 200.0 <= rel <= 1400.0 and rel < fh * 0.5:
                    inline_sills.append(round(rel, 1))

    # 水平轴网配准并回填外窗、半层窗
    ref_floor = next((f for f in floors if (f["plan"].get("axes") or {}).get("lines")), floors[0] if floors else None)
    matched_views = []
    total_win_cal, total_span = 0, 0
    all_cornices = []
    material_hints = []
    for v in views:
        all_cornices.extend(v.get("cornices") or [])
        material_hints.extend(v.get("material_hints") or [])
        if ref_floor and v.get("kind") == "elevation":
            mp = _match_elevation_to_plan(v, ref_floor["plan"])
            if mp:
                cal, spn = _calibrate_facade_windows(floors, v, mp)
                total_win_cal += cal
                total_span += spn
                matched_views.append({
                    "title": v.get("title") or "立面",
                    "side": mp["side"],
                    "axes": mp["axes_pair"],
                    "calibrated_windows": cal,
                    "spanning_windows": spn,
                    **({"source_file": v["source_file"]} if v.get("source_file") else {}),
                    **({"source_frame": v["source_frame"]} if v.get("source_frame") else {}),
                    **({"source_frame_label": v["source_frame_label"]} if v.get("source_frame_label") else {}),
                })

    # 去重横向腰线/挑檐线脚（按标高合并）
    dedup_cornices = []
    for c in sorted(all_cornices, key=lambda x: x["z"]):
        if not dedup_cornices or abs(c["z"] - dedup_cornices[-1]["z"]) > 80.0:
            dedup_cornices.append(c)

    # 推导外立面分色区（仅在有真实依据时生成：有室外地坪高差 → 勒脚基座区 plinth；有首层分隔腰线或材质标注 → 首层基座 base）
    facade_zones = []
    if ground_z is not None and ground_z < -20.0:
        facade_zones.append({"role": "plinth", "z0": r(ground_z), "z1": 0, "material": "base"})
    f2_elev = next((float(f["elevation"]) for f in floors if int(f["level"]) == 2), None)
    has_base_hint = any(m["role"] == "base" for m in material_hints) or (
        f2_elev is not None and any(abs(c["z"] - f2_elev) <= 450.0 for c in dedup_cornices)
    )
    if has_base_hint and f2_elev is not None:
        facade_zones.append({"role": "base", "z0": 0, "z1": r(f2_elev), "material": "base"})

    elev_summary = {
        **({"ground_elevation": r(ground_z)} if ground_z is not None else {}),
        **({"parapet_heights": {str(r(k)): r(val) for k, val in parapets.items()}} if parapets else {}),
        **({"window_sill_hint": r(statistics.median(inline_sills))} if inline_sills else {}),
        **({"cornices": dedup_cornices} if dedup_cornices else {}),
        **({"facade_zones": facade_zones} if facade_zones else {}),
        **({"matched_views": matched_views} if matched_views else {}),
    }
    if elev_summary:
        building["elevation_info"] = elev_summary
    if total_win_cal or total_span:
        building.setdefault("assumptions", []).append(
            "按立面图轴网配准校准了 %d 处外窗竖向尺寸%s。"
            % (total_win_cal, ("，并合成 %d 处跨层半层窗" % total_span) if total_span else "")
        )
    return building


def collect_elevation_views_from_file(source, frame_ids=None):
    """从 DWG/DXF 文件中提取立面与剖面视图。frame_ids 为空时自动挑选图名含「立面 / 剖面」的顶层图框（无多图框时整张按单立面处理）。"""
    source = Path(source)
    document, _ = cad_core.open_document(source)
    spec = cad_core.find_layout(document, "model")
    key = None
    try:
        key = cad_core.source_cache_key(source)
    except OSError:
        pass
    collected = cad_core.collect_layout_cached(spec, key)
    code, _ = cad_core.drawing_units(document)
    scale = UNIT_TO_MM.get(code, 1.0)
    top = cad_core.top_level_frames(collected)

    selected_frames = []
    if frame_ids:
        for fid in frame_ids:
            selected_frames.append(cad_core.find_frame(collected, fid))
    elif len(top) >= 2:
        for frame in top:
            lbl = frame.get("label") or frame.get("largestText") or ""
            if ELEV_TITLE_RE.search(lbl):
                selected_frames.append(frame)
        if not selected_frames:
            # 无图框的立面图里窗框/轮廓可能被误认成多个顶层图框，没匹配到图名时退回整图解析
            selected_frames = [{"id": "full", "bbox": None, "label": source.stem}]
    else:
        selected_frames = [{"id": "full", "bbox": None, "label": source.stem}]

    extents = cad_core.top_level_extents(spec, key) if any(f.get("bbox") for f in selected_frames) else None
    views = []
    for frame in selected_frames:
        region = list(frame["bbox"]) if frame.get("bbox") else None
        recs = list(cad_core.iter_geometry(spec, region=region, tolerance=2.0, extents=extents))
        if scale != 1.0:
            for rec in recs:
                rec["points"] = [(x * scale, y * scale) for x, y in rec["points"]]
                if rec.get("bbox"):
                    rec["bbox"] = [v * scale for v in rec["bbox"]]
        txts = []
        for item in collected["texts"]:
            if item.get("type") not in ("TEXT", "MTEXT", "ATTRIB"):
                continue
            if region and not cad_core.point_in_bbox(item["anchor"], region):
                continue
            anchor = (item["anchor"][0] * scale, item["anchor"][1] * scale)
            box = item.get("bbox")
            point = (((box[0] + box[2]) / 2) * scale, ((box[1] + box[3]) / 2) * scale) if box else anchor
            txts.append({"text": item["text"], "anchor": anchor, "point": point, "height": item.get("height", 0) * scale, "layer": item["layer"]})

        for sub_v in split_subdrawings(txts, recs, region):
            parsed = analyze_elevation_frame(sub_v["records"], sub_v["texts"], title=sub_v["title"] or frame.get("label") or "")
            if parsed:
                parsed["source_file"] = str(source)
                parsed["source_frame"] = frame.get("id") or "full"
                parsed["source_frame_label"] = frame.get("label") or ""
                views.append(parsed)
    return views
