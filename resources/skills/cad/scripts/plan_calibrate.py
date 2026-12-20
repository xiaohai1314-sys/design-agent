#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AI 建模前置图纸校准台后端 CLI（plan_calibrate.py）。

提供 4 个纯 JSON 子命令，供 Electron 桌面端「图纸校准台」直接调用：
  1. inspect          图纸体检（天正检测/单位/零层告警）+ 自动分幅与图幅缩略图
  2. layer-preview    单图幅快速底图 + 全部图层角色初猜 + 按图层轻量化线段索引（悬停红线高亮）
  3. diagnose-building 整楼平立剖体检与冲突报告 + 各层对齐后墙线（2D 半透明多层叠图用）
  4. apply-decisions  应用平立剖裁决 / 逐层层高 / 轴网平移微调并写回 building.json
"""
import argparse
import hashlib
import json
import math
import re
import sys
from collections import Counter
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import cad_core  # noqa: E402
import plan_building  # noqa: E402
import plan_elevation  # noqa: E402
import plan_evidence  # noqa: E402
import plan_extract  # noqa: E402
import plan_frames  # noqa: E402
import plan_storey  # noqa: E402

UNIT_NAMES = {0: "未指定(按毫米)", 1: "英寸", 2: "英尺", 4: "毫米", 5: "厘米", 6: "米"}
IGNORE_TITLE_RE = re.compile(r"说明|目录|门窗表|详图|大样|节点|构造|做法|图例|设计总|节能|消防设计")
ELEV_TITLE_RE = re.compile(r"立面")
SECT_TITLE_RE = re.compile(r"剖面")
PLAN_TITLE_RE = re.compile(r"平面|首层|一层|二层|三层|四层|五层|六层|七层|八层|九层|十层|屋顶|屋面|地下|负一|标准层|夹层")


def _downsample(segs, limit=1200):
    if len(segs) <= limit:
        return segs
    step = len(segs) / float(limit)
    return [segs[int(i * step)] for i in range(limit)]


def _classify_frame(label, layers, stem=""):
    """按图名、文件名与图层推断图幅角色（plan / elevation / section / ignore）与楼层号。"""
    title = (label or "").strip() or stem
    if SECT_TITLE_RE.search(title):
        return "section", None
    if ELEV_TITLE_RE.search(title):
        return "elevation", None
    if IGNORE_TITLE_RE.search(title) and not PLAN_TITLE_RE.search(title):
        return "ignore", None
    lv = plan_building.parse_level(title)
    if lv is not None:
        return "plan", lv
    rr = plan_building.roof_rank(title)
    if rr is not None:
        return "plan", "roof"
    if PLAN_TITLE_RE.search(title):
        return "plan", 1
    # 图名无线索时看图层特征
    lnames = " ".join(layers.keys())
    if re.search(r"E_WALL|立面|ELEV", lnames, re.I) and not re.search(r"(^| )WALL( |$)", lnames, re.I):
        return "elevation", None
    if re.search(r"WALL|墙|QT|DOOR|WIND|门窗", lnames, re.I):
        return "plan", 1
    return "ignore", None


def _render_frame_png(records, texts, box, out_png, scale=1.0, max_px=480, with_texts=False):
    """将给定图纸范围 box 内的线段（及可选文字）快速渲染为白底 PNG。"""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib import font_manager
    from matplotlib.collections import LineCollection

    x0, y0, x1, y1 = box
    width = max(1.0, (x1 - x0) * scale)
    depth = max(1.0, (y1 - y0) * scale)
    ox, oy = x0 * scale, y0 * scale

    segs = []
    for rec in records:
        pts = [(x * scale - ox, y * scale - oy) for x, y in rec["points"]]
        if rec.get("closed") and len(pts) > 2:
            pts = pts + [pts[0]]
        if len(pts) >= 2:
            segs.append(pts)

    ratio = max_px / max(width, depth)
    w_px, h_px = max(160, int(width * ratio)), max(120, int(depth * ratio))
    dpi = 100
    if with_texts:
        for name in ("Microsoft YaHei", "SimHei", "Noto Sans CJK SC", "Source Han Sans SC", "PingFang SC"):
            if any(f.name == name for f in font_manager.fontManager.ttflist):
                plt.rcParams["font.sans-serif"] = [name]
                break

    fig = plt.figure(figsize=(w_px / dpi, h_px / dpi), dpi=dpi)
    ax = fig.add_axes([0, 0, 1, 1])
    if segs:
        ax.add_collection(LineCollection(segs, colors="#52525b", linewidths=0.45 if max_px > 800 else 0.35))
    if with_texts and texts:
        px_per_mm = w_px / width
        for item in texts:
            ax_, ay_ = item.get("anchor") or (None, None)
            if ax_ is None:
                continue
            px, py = ax_ * scale - ox, ay_ * scale - oy
            txt = str(item.get("text") or "").strip()
            if 0 <= px <= width and 0 <= py <= depth and txt:
                h_mm = float(item.get("height") or 0) * scale
                size_pt = max(3.0, min(13.0, h_mm * px_per_mm * 72 / dpi)) if h_mm else 5.0
                ax.text(px, py, txt, fontsize=size_pt, color="#374151")
    ax.set_xlim(0.0, width)
    ax.set_ylim(0.0, depth)
    ax.axis("off")
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_png, dpi=dpi, facecolor="white")
    plt.close(fig)
    return [0.0, 0.0, round(width, 1), round(depth, 1)], [w_px, h_px]


def cmd_inspect(args):
    source = Path(args.input).resolve()
    document, doc_warnings = cad_core.open_document(source)
    tangent_warn = cad_core.tangent_warning(document)
    units_code = int(document.header.get("$INSUNITS", 0) or 0)
    scale = plan_extract.UNIT_TO_MM.get(units_code, 1.0)
    spec = cad_core.find_layout(document, args.layout)
    try:
        key = cad_core.source_cache_key(source)
    except OSError:
        key = None
    collected = cad_core.collect_layout_cached(spec, key)
    records = list(cad_core.iter_geometry(spec, tolerance=2.0, top_level_only=True))
    described = plan_frames.describe_plans(collected, records, source)

    # 无图框时按整张图算作 1 个图幅
    if not described:
        all_xs, all_ys = [], []
        layer_cnt = Counter()
        for rec in records:
            rb = rec.get("bbox")
            if rb:
                all_xs.extend([rb[0], rb[2]])
                all_ys.extend([rb[1], rb[3]])
            layer_cnt[str(rec.get("layer") or "0")] += 1
        if all_xs and all_ys:
            pad_x = max((max(all_xs) - min(all_xs)) * 0.03, 500.0 / scale)
            pad_y = max((max(all_ys) - min(all_ys)) * 0.03, 500.0 / scale)
            fb = [min(all_xs) - pad_x, min(all_ys) - pad_y, max(all_xs) + pad_x, max(all_ys) + pad_y]
        else:
            fb = [0.0, 0.0, 10000.0, 10000.0]
        described = [
            {
                "index": 1,
                "frame": "__full__",
                "label": source.stem,
                "bbox": [round(v, 1) for v in fb],
                "size": [round((fb[2] - fb[0]) * scale, 1), round((fb[3] - fb[1]) * scale, 1)],
                "texts": len(collected.get("texts") or []),
                "entities": len(records),
                "layers": dict(layer_cnt.most_common(12)),
            }
        ]

    thumbs_dir = Path(args.thumbs_dir).resolve() if args.thumbs_dir else None
    file_hash = hashlib.md5(str(source).encode("utf-8")).hexdigest()[:8]

    frames_out = []
    has_plan, has_elev_or_sect = False, False
    for item in described:
        fb = item["bbox"]
        kind, level = _classify_frame(item.get("label"), item.get("layers") or {}, stem=source.stem)
        if kind == "plan":
            has_plan = True
        elif kind in ("elevation", "section"):
            has_elev_or_sect = True

        short_frame = str(item["frame"]).split(":")[-1]
        # 筛选落在该图幅内的顶层图元生成缩略图
        thumb_path = None
        if thumbs_dir is not None:
            inside_recs = []
            for rec in records:
                rb = rec.get("bbox")
                if not rb:
                    continue
                cx = (rb[0] + rb[2]) / 2.0
                cy = (rb[1] + rb[3]) / 2.0
                if fb[0] <= cx <= fb[2] and fb[1] <= cy <= fb[3]:
                    inside_recs.append(rec)
            tfile = thumbs_dir / f"{file_hash}_{short_frame}.thumb.png"
            try:
                _render_frame_png(inside_recs, None, fb, tfile, scale=scale, max_px=480, with_texts=False)
                thumb_path = str(tfile)
            except Exception:
                thumb_path = None

        frames_out.append(
            {
                "index": item["index"],
                "frame": short_frame,
                "label": item.get("label") or source.stem,
                "kind": kind,
                "level": level,
                "floor_label": item.get("floor"),
                "revision": item.get("revision"),
                "drawing_no": item.get("drawing_no"),
                "scale": item.get("scale"),
                "date": item.get("date"),
                "auto_selected": bool(item.get("auto_selected")),
                "selection_reason": item.get("selection_reason"),
                "bbox": fb,
                "size_mm": [round((fb[2] - fb[0]) * scale, 1), round((fb[3] - fb[1]) * scale, 1)],
                "entities": int(item.get("entities") or 0),
                "texts": int(item.get("texts") or 0),
                "layers": item.get("layers") or {},
                "thumb": thumb_path,
            }
        )

    # 体检诊断清单（墙层检测只看平面图幅内的图层，防止立面图里的 E_WALL 掩盖平面缺 WALL 层）
    total_layer_cnt = Counter(str(rec.get("layer") or "0") for rec in records)
    total_ents = sum(total_layer_cnt.values()) or 1
    zero_ratio = total_layer_cnt.get("0", 0) / float(total_ents)
    plan_layer_names = set()
    for fr in frames_out:
        if fr["kind"] == "plan":
            plan_layer_names.update((fr.get("layers") or {}).keys())
    check_layer_names = list(plan_layer_names) if plan_layer_names else list(total_layer_cnt.keys())
    dummy_ns = argparse.Namespace(
        wall_layer=None, door_layer=None, window_layer=None, room_layer=None,
        column_layer=None, axis_layer=None, stair_layer=None, railing_layer=None,
        ground_layer=None, canopy_layer=None, trim_layer=None,
    )
    auto_roles = plan_extract.assign_roles(check_layer_names, dummy_ns)
    has_auto_wall = any(r == "wall" for r in auto_roles.values())

    checks = []
    if tangent_warn:
        sev = "warn" if (has_auto_wall and len(records) >= 200) else "error"
        checks.append({
            "severity": sev,
            "code": "tangent_objects",
            "title": "检测到天正自定义对象" + ("（部分残留，墙体可读）" if sev == "warn" else "（建议先导 T3）"),
            "detail": tangent_warn,
        })
    else:
        checks.append({
            "severity": "ok",
            "code": "dwg_readable",
            "title": "图纸实体完整可读",
            "detail": f"共读取 {len(records)} 个顶层几何图元、{len(frames_out)} 个图幅。",
        })

    if units_code in (0, 4, 6):
        checks.append({
            "severity": "ok",
            "code": "units",
            "title": f"图纸单位：{UNIT_NAMES.get(units_code, str(units_code))}",
            "detail": f"已按换算系数 ×{scale:g} 统一到毫米。",
        })
    else:
        checks.append({
            "severity": "warn",
            "code": "units",
            "title": f"非常规图纸单位：{UNIT_NAMES.get(units_code, str(units_code))}",
            "detail": f"自动按 ×{scale:g} 换算为毫米，请在第 3 步核对开间尺寸。",
        })

    if not has_auto_wall:
        checks.append({
            "severity": "warn",
            "code": "no_auto_wall",
            "title": "未自动命中常规墙体图层（如 WALL / 墙）",
            "detail": "图纸可能使用了缩写图层（如 QT / MC）。可在第 2 步鼠标悬停高亮查看各层并一键映射，顺手存为本院模板。",
        })
    elif zero_ratio > 0.55:
        checks.append({
            "severity": "warn",
            "code": "layer_zero_heavy",
            "title": f"0 层占比偏高（{round(zero_ratio * 100)}%）",
            "detail": "大量图元混画在 0 层可能降低门窗与场地自动识别精度，建议在第 2 步核对图层映射。",
        })

    if has_plan and not has_elev_or_sect:
        checks.append({
            "severity": "info",
            "code": "missing_elevation",
            "title": "当前文件未发现立面图或剖面图",
            "detail": "可追加导入同项目的立面/剖面 DWG 以自动校准真实层高与窗台；纯室内平面可直接跳过。",
        })
    elif has_elev_or_sect:
        checks.append({
            "severity": "ok",
            "code": "has_elevation",
            "title": "已发现立面/剖面图幅，支持自动竖向校准",
            "detail": "第 3 步将自动提取真实层高链、窗台高、女儿墙、腰线与勒脚标高。",
        })

    for w in doc_warnings:
        checks.append({"severity": "warn", "code": "doc_warning", "title": "转换提示", "detail": w})

    result = {
        "file": str(source),
        "name": source.name,
        "units": UNIT_NAMES.get(units_code, str(units_code)),
        "scale_to_mm": scale,
        "tangent_warning": tangent_warn,
        "checks": checks,
        "frames": frames_out,
    }
    print(json.dumps(result, ensure_ascii=False))


def cmd_layer_preview(args):
    source = Path(args.input).resolve()
    document, _warnings = cad_core.open_document(source)
    units_code = int(document.header.get("$INSUNITS", 0) or 0)
    scale = plan_extract.UNIT_TO_MM.get(units_code, 1.0)
    spec = cad_core.find_layout(document, args.layout)
    try:
        key = cad_core.source_cache_key(source)
    except OSError:
        key = None
    collected = cad_core.collect_layout_cached(spec, key)
    extents = cad_core.top_level_extents(spec, key)

    region = None
    if args.frame and args.frame != "__full__":
        frames = cad_core.top_level_frames(collected)
        raw_fid = str(args.frame).strip()
        short_fid = raw_fid.split(":")[-1]
        norm_fid = short_fid if short_fid.startswith("frame-") else f"frame-{short_fid}"
        hit = next(
            (f for f in frames if f["id"] == raw_fid or f["id"] == norm_fid or f["id"].endswith(":" + norm_fid)),
            None,
        )
        if hit:
            region = list(hit["bbox"])

    recs = list(cad_core.iter_geometry(spec, region=region, tolerance=1.0, extents=extents))
    if region is None:
        xs, ys = [], []
        for rec in recs:
            for p in rec["points"]:
                xs.append(p[0])
                ys.append(p[1])
        if xs and ys:
            pad_x = max((max(xs) - min(xs)) * 0.03, 500.0 / scale)
            pad_y = max((max(ys) - min(ys)) * 0.03, 500.0 / scale)
            region = [min(xs) - pad_x, min(ys) - pad_y, max(xs) + pad_x, max(ys) + pad_y]
        else:
            region = [0.0, 0.0, 10000.0, 10000.0]

    ox, oy = region[0] * scale, region[1] * scale
    raw_by_layer = {}
    layer_cnt = Counter()
    for rec in recs:
        lname = str(rec.get("layer") or "0")
        layer_cnt[lname] += 1
        pts = [(x * scale - ox, y * scale - oy) for x, y in rec["points"]]
        if rec.get("closed") and len(pts) > 2:
            pts = pts + [pts[0]]
        if len(pts) >= 2:
            bucket = raw_by_layer.setdefault(lname, [])
            for a, b in zip(pts, pts[1:]):
                if abs(b[0] - a[0]) > 1.0 or abs(b[1] - a[1]) > 1.0:
                    bucket.append([round(a[0]), round(a[1]), round(b[0]), round(b[1])])

    layer_vector_totals = {lname: len(segs) for lname, segs in raw_by_layer.items() if segs}
    layer_vectors = {lname: _downsample(segs, 2500) for lname, segs in raw_by_layer.items() if segs}
    dummy_ns = argparse.Namespace(
        wall_layer=None, door_layer=None, window_layer=None, room_layer=None,
        column_layer=None, axis_layer=None, stair_layer=None, railing_layer=None,
        ground_layer=None, canopy_layer=None, trim_layer=None,
    )
    auto_roles = plan_extract.assign_roles(list(layer_cnt.keys()), dummy_ns)

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    h = hashlib.md5(f"{source}|{args.frame or '__full__'}".encode("utf-8")).hexdigest()[:8]
    png_path = out_dir / f"{h}_{args.frame or 'full'}.layerpreview.png"
    extent, px_size = _render_frame_png(recs, collected.get("texts") or [], region, png_path, scale=scale, max_px=2200, with_texts=True)

    layers_list = [
        {
            "name": lname,
            "count": int(cnt),
            "role": auto_roles.get(lname, ""),
            "vectorCount": len(layer_vectors.get(lname, [])),
            "totalVectors": int(layer_vector_totals.get(lname, 0)),
        }
        for lname, cnt in layer_cnt.most_common()
    ]

    result = {
        "file": str(source),
        "frame": args.frame or "__full__",
        "image": str(png_path),
        "extent": extent,
        "size_px": px_size,
        "layers": layers_list,
        "layer_vectors": layer_vectors,
        "layer_vector_totals": layer_vector_totals,
    }
    print(json.dumps(result, ensure_ascii=False))


def cmd_layer_vectors(args):
    """按需只拉取单个图层的全量线段（最高 25000 段），解决大图下采样变稀问题。"""
    source = Path(args.input).resolve()
    document, _warnings = cad_core.open_document(source)
    units_code = int(document.header.get("$INSUNITS", 0) or 0)
    scale = plan_extract.UNIT_TO_MM.get(units_code, 1.0)
    spec = cad_core.find_layout(document, args.layout)
    try:
        key = cad_core.source_cache_key(source)
    except OSError:
        key = None
    collected = cad_core.collect_layout_cached(spec, key)
    extents = cad_core.top_level_extents(spec, key)

    region = None
    if args.frame and args.frame != "__full__":
        frames = cad_core.top_level_frames(collected)
        raw_fid = str(args.frame).strip()
        short_fid = raw_fid.split(":")[-1]
        norm_fid = short_fid if short_fid.startswith("frame-") else f"frame-{short_fid}"
        hit = next(
            (f for f in frames if f["id"] == raw_fid or f["id"] == norm_fid or f["id"].endswith(":" + norm_fid)),
            None,
        )
        if hit:
            region = list(hit["bbox"])

    recs = list(cad_core.iter_geometry(spec, region=region, tolerance=1.0, extents=extents))
    if region is None:
        xs, ys = [], []
        for rec in recs:
            for p in rec["points"]:
                xs.append(p[0])
                ys.append(p[1])
        if xs and ys:
            pad_x = max((max(xs) - min(xs)) * 0.03, 500.0 / scale)
            pad_y = max((max(ys) - min(ys)) * 0.03, 500.0 / scale)
            region = [min(xs) - pad_x, min(ys) - pad_y, max(xs) + pad_x, max(ys) + pad_y]
        else:
            region = [0.0, 0.0, 10000.0, 10000.0]

    ox, oy = region[0] * scale, region[1] * scale
    target_layer = str(args.layer)
    segs = []
    for rec in recs:
        if str(rec.get("layer") or "0") != target_layer:
            continue
        pts = [(x * scale - ox, y * scale - oy) for x, y in rec["points"]]
        if rec.get("closed") and len(pts) > 2:
            pts = pts + [pts[0]]
        for a, b in zip(pts, pts[1:]):
            if abs(b[0] - a[0]) > 1.0 or abs(b[1] - a[1]) > 1.0:
                segs.append([round(a[0]), round(a[1]), round(b[0]), round(b[1])])
    total = len(segs)
    limit = max(2500, int(args.limit or 25000))
    out_segs = _downsample(segs, limit)
    print(json.dumps({"layer": target_layer, "total": total, "segments": out_segs}, ensure_ascii=False))


def _build_diagnosis(building):
    """从 building.json 生成平立剖体检与冲突报告 + 各层对齐墙线（2D 半透明多层叠图用）。"""
    floors_out = []
    conflicts = []
    facade = building.get("facade") or {}
    elev_meta = building.get("elevation_calibration") or {}

    def add_conflict(severity, category, level, title, detail, plan_val=None, elev_val=None, target=None, current_choice="elev"):
        conflicts.append(
            {
                "id": f"CF{len(conflicts) + 1}",
                "severity": severity,
                "category": category,
                "level": level,
                "target": target,
                "title": title,
                "detail": detail,
                "plan_value": plan_val,
                "elev_value": elev_val,
                "current_choice": current_choice,
            }
        )

    for fl in building.get("floors") or []:
        lv = fl.get("level")
        plan_obj = fl.get("plan") if isinstance(fl.get("plan"), dict) else fl
        walls = plan_obj.get("walls") or []
        openings = plan_obj.get("openings") or []
        rooms = plan_obj.get("rooms") or []
        warnings = plan_obj.get("warnings") or []
        assumptions = plan_obj.get("assumptions") or []
        low_conf = sum(1 for rm in rooms if rm.get("confidence") == "low")
        wall_segs = [[round(w["start"][0]), round(w["start"][1]), round(w["end"][0]), round(w["end"][1])] for w in walls]
        align = fl.get("alignment") or {}
        align_off = fl.get("align_offset") or align.get("shift") or [0.0, 0.0]

        floors_out.append(
            {
                "level": lv,
                "name": fl.get("name") or f"{lv}F",
                "elevation": float(fl.get("elevation", 0)),
                "height": float(fl.get("height", (plan_obj.get("storey") or {}).get("height", 2800))),
                "plan_path": fl.get("plan_path"),
                "align_offset": [round(float(align_off[0]), 1), round(float(align_off[1]), 1)],
                "wall_count": len(walls),
                "opening_count": len(openings),
                "room_count": len(rooms),
                "low_conf_rooms": low_conf,
                "warnings_count": len(warnings),
                "has_site": bool(plan_obj.get("site")),
                "wall_segments": wall_segs,
            }
        )

        # 1. 层间对齐冲突（未找到公共轴网退回外包框对齐）
        for w in warnings:
            if "轴网" in w or "外包框" in w or "对齐" in w:
                add_conflict("warn", "alignment", lv, f"{fl.get('name') or f'{lv}F'} 未命中公共轴网", w, current_choice="plan")
            elif "编号" in w and ("差" in w or "实测" in w):
                m_id = re.match(r"^([DW]\d+)", w)
                m_nums = re.findall(r"(\d+(?:\.\d+)?)", w)
                add_conflict(
                    "warn",
                    "opening_code",
                    lv,
                    f"{fl.get('name') or f'{lv}F'} 门窗实测与编号偏差",
                    w,
                    plan_val=m_nums[0] if m_nums else None,
                    elev_val=m_nums[1] if len(m_nums) > 1 else None,
                    target=m_id.group(1) if m_id else None,
                    current_choice="plan",
                )
            elif "窗台" in w or "立面" in w:
                add_conflict("info", "window_sill", lv, f"{fl.get('name') or f'{lv}F'} 立面窗洞校准", w, current_choice="elev")

        # 2. 立面校准过的窗台 / 跨层窗汇总提示
        calibrated_wins = [o for o in openings if o.get("sill_source") == "elevation" or o.get("spanning")]
        if calibrated_wins:
            spanning_cnt = sum(1 for o in calibrated_wins if o.get("spanning"))
            sills = sorted({round(float(o.get("sill", 0))) for o in calibrated_wins})
            add_conflict(
                "info",
                "window_sill",
                lv,
                f"{fl.get('name') or f'{lv}F'} 立面已校准 {len(calibrated_wins)} 樘外窗",
                f"立面实测窗台高：{', '.join(str(s) + 'mm' for s in sills)}" + (f"（含 {spanning_cnt} 樘楼梯半层跨层窗）" if spanning_cnt else ""),
                plan_val="900mm(默认)",
                elev_val=f"{sills[0]}mm" if sills else None,
                current_choice="elev",
            )

        # 3. 室外标高推算提示
        for a in assumptions:
            if "室外" in a and ("未标" in a or "推算" in a):
                add_conflict("warn", "site_grade", lv, f"{fl.get('name') or f'{lv}F'} 室外台阶/坡道缺实测标高", a, current_choice="plan")

    # 4. 整楼级标高链与女儿墙提示
    for note in building.get("warnings") or []:
        if plan_storey.is_elevation_conflict_warning(note):
            # 历史动态告警不直接展示，统一由下方按当前楼层标高实时核对
            continue
        if "不连续" in note:
            add_conflict("warn", "storey_height", None, "相邻楼层标高不连续", note, current_choice="plan")
        elif "对齐" in note or "轴网" in note:
            add_conflict("warn", "alignment", None, "楼层轴网对齐告警", note, current_choice="plan")
        elif "立面" in note or "女儿墙" in note or "层高" in note:
            add_conflict("info", "storey_height", None, "立面校准说明", note, current_choice="elev")
    for item in plan_storey.building_elevation_conflicts(building):
        if not any(c.get("detail") == item["message"] for c in conflicts):
            add_conflict("warn", "storey_height", None, "相邻楼层标高不连续", item["message"], current_choice="plan")

    if elev_meta and elev_meta.get("parapet_height"):
        add_conflict(
            "info",
            "parapet",
            None,
            f"屋面女儿墙高度已按立面校准为 {round(float(elev_meta['parapet_height']))}mm",
            "平面默认女儿墙高 1100mm，立面/剖面实测值已覆盖屋顶女儿墙；若需恢复默认可切换。",
            plan_val="1100",
            elev_val=str(round(float(elev_meta["parapet_height"]))),
            current_choice="elev",
        )
    if len(floors_out) > 1:
        hs = {f["height"] for f in floors_out}
        pending_default = []
        for fl in building.get("floors") or []:
            plan_obj = fl.get("plan") if isinstance(fl.get("plan"), dict) else fl
            st = plan_obj.get("storey") or {}
            h_source = str(st.get("height_source") or fl.get("height_source") or "").strip().lower()
            h_status = str(st.get("height_status") or fl.get("height_status") or "").strip().lower()
            if h_source == "default" or h_status == "pending":
                pending_default.append((fl.get("level"), float(fl.get("height") or st.get("height") or 0)))
        if pending_default:
            if len(pending_default) == len(floors_out) and len(hs) == 1 and next(iter(hs)) == 2800.0:
                add_conflict(
                    "warn",
                    "storey_height",
                    None,
                    "所有楼层均使用默认层高 2800mm（未关联立面/剖面）",
                    "若实际首层挑高或公建层高（如 3600 / 4200mm）不同，请直接在左侧层高表修改。",
                    plan_val="2800",
                    elev_val=None,
                    current_choice="plan",
                )
            else:
                levels_text = "、".join(str(item[0]) for item in pending_default)
                detail_text = "、".join("第 %s 层 %smm" % (level, round(height)) for level, height in pending_default)
                add_conflict(
                    "warn",
                    "storey_height",
                    pending_default[0][0],
                    "第 %s 层仍使用默认层高（待确认）" % levels_text,
                    "待确认楼层：%s。请确认实际层高后再正式交付。" % detail_text,
                    plan_val="、".join(str(round(height)) for _level, height in pending_default),
                    elev_val=None,
                    current_choice="plan",
                )

    # 提取女儿墙高度与室外地坪标高
    parapet_h = elev_meta.get("parapet_height")
    if parapet_h is None and building.get("floors"):
        top_fl = building["floors"][-1]
        top_plan = top_fl.get("plan") if isinstance(top_fl.get("plan"), dict) else top_fl
        top_roof = top_plan.get("roof") or {}
        if top_roof.get("parapets"):
            parapet_h = top_roof["parapets"][0].get("height")
    ground_elev = (facade.get("plinth") or {}).get("ground_elevation")
    if ground_elev is None and building.get("floors"):
        f1 = next((f for f in building["floors"] if int(f.get("level", 1)) == 1), building["floors"][0])
        f1_plan = f1.get("plan") if isinstance(f1.get("plan"), dict) else f1
        ground_elev = (f1_plan.get("site") or {}).get("ground_elevation")

    return {
        "schema": building.get("schema"),
        "building_type": building.get("building_type"),
        "floors": floors_out,
        "facade": {
            "ground_elevation": ground_elev,
            "parapet_height": parapet_h,
            "cornice_count": len(facade.get("cornices") or []),
            "base_zone": facade.get("base_zone"),
        },
        "conflicts": conflicts,
        "evidence": _build_component_evidence(building),
    }


def _build_component_evidence(building):
    """随体检报告返回构件证据台账，供校准台选中门窗时回查定位、取值与来源。"""
    try:
        return plan_evidence.build_evidence(building)
    except Exception as error:
        return {
            "schema": plan_evidence.SCHEMA,
            "ok": True,
            "components": [],
            "issues": [{"kind": "evidence_failed", "severity": "warning", "message": "构件证据生成失败：%s" % error}],
            "summary": {"components": 0, "matched": 0, "conflicts": 0, "plan_only": 0, "issues": 1, "errors": 0, "warnings": 1},
        }


def cmd_diagnose_building(args):
    path = Path(args.building).resolve()
    data = json.loads(path.read_text(encoding="utf-8"))
    if str(data.get("schema", "")).startswith("design-agent/plan@"):
        # 单层 plan.json 也兼容包装成 1 层报告，让单层室内/单栋首层也能顺畅跑通第 3 步
        st_h = float((data.get("storey") or {}).get("height", 2800))
        wrapped = {
            "schema": "design-agent/plan@1",
            "building_type": data.get("building_type"),
            "floors": [dict(data, level=1, name=path.stem, elevation=0.0, height=st_h, plan_path=str(path))],
            "warnings": [],
            "facade": {},
        }
        report = _build_diagnosis(wrapped)
    else:
        report = _build_diagnosis(data)
    report["path"] = str(path)
    print(json.dumps(report, ensure_ascii=False))


def cmd_apply_decisions(args):
    path = Path(args.building).resolve()
    data = json.loads(path.read_text(encoding="utf-8"))
    decisions = json.loads(Path(args.decisions).read_text(encoding="utf-8"))
    is_single_plan = str(data.get("schema", "")).startswith("design-agent/plan@")

    floors = [dict(data, level=1, height=float((data.get("storey") or {}).get("height", 2800)), plan=data)] if is_single_plan else (data.get("floors") or [])
    floor_heights = decisions.get("floor_heights") or {}
    floor_offsets = decisions.get("floor_offsets") or {}

    def _plan_of(fl_item):
        return fl_item.get("plan") if isinstance(fl_item.get("plan"), dict) else fl_item

    heights_changed = False
    for fl in floors:
        lk = str(fl.get("level"))
        p_obj = _plan_of(fl)
        if lk in floor_heights:
            try:
                nh = float(floor_heights[lk])
            except (TypeError, ValueError):
                nh = None
            if nh is not None and 1000 <= nh <= 15000:
                current_h = float(fl.get("height") or (p_obj.get("storey") or {}).get("height") or 2800)
                # 显式提交的层高（含与默认值相同的确认）都写回人工确认来源
                plan_elevation.update_plan_storey_height(p_obj, nh, source="user", status="confirmed")
                fl["height"] = round(nh, 1)
                if abs(nh - current_h) > 0.5:
                    heights_changed = True
        if lk in floor_offsets and not is_single_plan:
            dx, dy = float(floor_offsets[lk][0]), float(floor_offsets[lk][1])
            if abs(dx) > 0.1 or abs(dy) > 0.1:
                plan_building.translate_plan(p_obj, dx, dy)
                align = fl.setdefault("alignment", {"method": "manual"})
                prev = fl.get("align_offset") or align.get("shift") or [0.0, 0.0]
                nxt = [round(float(prev[0]) + dx, 1), round(float(prev[1]) + dy, 1)]
                fl["align_offset"] = nxt
                align["shift"] = nxt

    # 只有竖向参数（层高）实际变化时才重算整楼标高与汇总；纯水平平移不得覆盖手工/独立标高
    if not is_single_plan and floors:
        if heights_changed:
            plan_storey.recompute_building_elevations(data)
        # 动态连续性告警与实时冲突保持一致：冲突解除后移除失效提示，再次出现时重新追加
        current_warnings = [conflict["message"] for conflict in plan_storey.building_elevation_conflicts(data)]
        cleaned = [w for w in data.get("warnings") or [] if not plan_storey.is_elevation_conflict_warning(w)]
        for warning in current_warnings:
            if warning not in cleaned:
                cleaned.append(warning)
        if cleaned or "warnings" in data:
            data["warnings"] = cleaned

    if decisions.get("parapet_height") is not None and floors:
        ph = float(decisions["parapet_height"])
        top_plan = _plan_of(floors[-1])
        top_roof = top_plan.get("roof")
        if top_roof and top_roof.get("parapets"):
            for p in top_roof["parapets"]:
                p["height"] = round(ph, 1)
        if not is_single_plan and isinstance(data.get("elevation_calibration"), dict):
            data["elevation_calibration"]["parapet_height"] = round(ph, 1)

    if "ground_elevation" in decisions:
        ge = decisions["ground_elevation"]
        if ge is not None:
            ge_val = round(float(ge), 1)
            if not is_single_plan:
                facade = data.setdefault("facade", {})
                if ge_val < -20.0:
                    facade["plinth"] = {"ground_elevation": ge_val}
                else:
                    facade.pop("plinth", None)
            f1 = next((f for f in floors if int(f.get("level", 1)) == 1), floors[0] if floors else None)
            if f1:
                f1_p = _plan_of(f1)
                if f1_p.get("site"):
                    f1_p["site"]["ground_elevation"] = ge_val
                    for seg in f1_p["site"].get("plinth_segments") or []:
                        seg["z0"] = ge_val

    # 门窗级单条裁决（如：平面窗台 900 vs 立面窗台 1500）
    for ov in decisions.get("opening_overrides") or []:
        lv_str = str(ov.get("level"))
        fl = next((f for f in floors if str(f.get("level")) == lv_str), None)
        if not fl:
            continue
        p_obj = _plan_of(fl)
        oid = ov.get("id")
        for o in p_obj.get("openings") or []:
            if oid and o.get("id") != oid:
                continue
            if not oid and ov.get("only_calibrated") and o.get("sill_source") != "elevation":
                continue
            if ov.get("sill") is not None:
                o["sill"] = round(float(ov["sill"]), 1)
                o["sill_source"] = "manual"
            if ov.get("height") is not None:
                o["height"] = round(float(ov["height"]), 1)
                o["height_source"] = "manual"
            if ov.get("width") is not None:
                o["width"] = round(float(ov["width"]), 1)

    if is_single_plan:
        path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        report = _build_diagnosis({"schema": "design-agent/plan@1", "building_type": data.get("building_type"), "floors": [dict(level=1, name=path.stem, elevation=0.0, height=float((data.get("storey") or {}).get("height", 2800)), plan_path=str(path), plan=data)], "warnings": [], "facade": {}})
    else:
        data["floors"] = floors
        path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        # 若某层指向了独立 plan.json，也同步更新层高/窗台/屋面，防止第 4 步打开旧值
        sync_warnings = []
        for fl in floors:
            pp = fl.get("plan_path")
            p_obj = _plan_of(fl)
            if pp and Path(pp).exists():
                try:
                    pdoc = json.loads(Path(pp).read_text(encoding="utf-8"))
                    for k in ("storey", "walls", "openings", "columns", "stairs", "roof", "site"):
                        if k in p_obj:
                            pdoc[k] = p_obj[k]
                    Path(pp).write_text(json.dumps(pdoc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
                except (OSError, ValueError) as error:
                    # 不能静默吞掉：同步失败时第 4 步会打开旧值，人改完发现没生效
                    sync_warnings.append(
                        "第 %s 层的独立 plan.json（%s）没同步上：%s。第 4 步会打开旧数据，请检查文件是否被占用或格式损坏。"
                        % (fl.get("level"), pp, error)
                    )
        report = _build_diagnosis(data)
        if sync_warnings:
            report["warnings"] = sync_warnings

    report["path"] = str(path)
    print(json.dumps(report, ensure_ascii=False))


# ---------------------------------------------------------------------------
# 导出：清洗后的标准分层 DXF（给团队其他软件接手用）
# ---------------------------------------------------------------------------

# 图层名用提取器认得的英文角色名，加楼层前缀：1F-WALL / 2F-DOOR / RF-ROOF。
# 这样导出的 DXF 再喂回 plan_extract 也能自动认出来，形成闭环。
DXF_LAYERS = {
    "wall": ("WALL", 7),
    "door": ("DOOR", 4),
    "window": ("WINDOW", 5),
    "room": ("ROOM", 3),
    "axis": ("AXIS", 1),
    "stair": ("STAIR", 8),
    "railing": ("RAILING", 6),
    "roof": ("ROOF", 2),
    "site": ("SITE", 9),
}


def _floor_tag(level):
    try:
        lv = int(level)
    except (TypeError, ValueError):
        return "RF"
    return "B%d" % abs(lv) if lv < 0 else "%dF" % lv


def _dxf_layer(doc, tag, role):
    base, color = DXF_LAYERS[role]
    name = "%s-%s" % (tag, base)
    if name not in doc.layers:
        doc.layers.add(name, color=color)
    return name


def _wall_quad(w):
    """墙中心线 + 厚度 → 墙外皮四边形（其他软件读的是墙实体，不是中线）。"""
    x1, y1 = float(w["start"][0]), float(w["start"][1])
    x2, y2 = float(w["end"][0]), float(w["end"][1])
    length = math.hypot(x2 - x1, y2 - y1)
    if length < 1:
        return None
    t = max(1.0, float(w.get("thickness") or 200)) / 2.0
    nx, ny = -(y2 - y1) / length * t, (x2 - x1) / length * t
    return [(x1 + nx, y1 + ny), (x2 + nx, y2 + ny), (x2 - nx, y2 - ny), (x1 - nx, y1 - ny)]


def _opening_axis(o, walls_by_id):
    w = walls_by_id.get(o.get("wall"))
    if not w:
        return None
    x1, y1 = float(w["start"][0]), float(w["start"][1])
    x2, y2 = float(w["end"][0]), float(w["end"][1])
    length = math.hypot(x2 - x1, y2 - y1) or 1.0
    ux, uy = (x2 - x1) / length, (y2 - y1) / length
    off = float(o.get("offset") or 0)
    wid = float(o.get("width") or 0)
    return (x1 + ux * off, y1 + uy * off), (x1 + ux * (off + wid), y1 + uy * (off + wid)), (ux, uy)


def _poly(pts):
    return [(float(p[0]), float(p[1])) for p in pts or []]


def _emit_floor(msp, doc, tag, plan, counts):
    def bump(role):
        counts[role] = counts.get(role, 0) + 1

    def poly_layer(role, pts, close=True):
        pts = _poly(pts)
        if len(pts) < 3:
            return False
        msp.add_lwpolyline(pts, close=close, dxfattribs={"layer": _dxf_layer(doc, tag, role)})
        bump(role)
        return True

    walls_by_id = {w.get("id"): w for w in plan.get("walls") or []}

    wall_layer = _dxf_layer(doc, tag, "wall")
    for w in plan.get("walls") or []:
        quad = _wall_quad(w)
        if not quad:
            continue
        msp.add_lwpolyline(quad, close=True, dxfattribs={"layer": wall_layer})
        bump("wall")

    door_layer = _dxf_layer(doc, tag, "door")
    window_layer = _dxf_layer(doc, tag, "window")
    for o in plan.get("openings") or []:
        seg = _opening_axis(o, walls_by_id)
        if not seg:
            continue
        a, b, (ux, uy) = seg
        if o.get("type") == "window":
            # 窗画成双线，和住宅布局导出保持同一种画法
            nx, ny = -uy * 40.0, ux * 40.0
            msp.add_line((a[0] + nx, a[1] + ny), (b[0] + nx, b[1] + ny), dxfattribs={"layer": window_layer})
            msp.add_line((a[0] - nx, a[1] - ny), (b[0] - nx, b[1] - ny), dxfattribs={"layer": window_layer})
            bump("window")
        else:
            msp.add_line(a, b, dxfattribs={"layer": door_layer})
            bump("door")

    room_layer = _dxf_layer(doc, tag, "room")
    for r in plan.get("rooms") or []:
        poly = _poly(r.get("polygon"))
        if len(poly) < 3:
            continue
        msp.add_lwpolyline(poly, close=True, dxfattribs={"layer": room_layer})
        name = (r.get("name") or "").strip()
        if name:
            seed = r.get("seed") or [sum(p[0] for p in poly) / len(poly), sum(p[1] for p in poly) / len(poly)]
            msp.add_text(name, height=300, dxfattribs={"layer": room_layer, "style": "CJK"}).set_placement(
                (float(seed[0]), float(seed[1]))
            )
        bump("room")

    axes = (plan.get("axes") or {}).get("lines") or []
    if axes:
        xs = [p[0] for w in plan.get("walls") or [] for p in (w["start"], w["end"])]
        ys = [p[1] for w in plan.get("walls") or [] for p in (w["start"], w["end"])]
        span = max(max(xs) - min(xs), max(ys) - min(ys)) if xs and ys else 10000.0
        far = span * 0.6 + 1000.0
        axis_layer = _dxf_layer(doc, tag, "axis")
        for a in axes:
            px, py = float(a["point"][0]), float(a["point"][1])
            dx, dy = float(a["dir"][0]), float(a["dir"][1])
            msp.add_line((px - dx * far, py - dy * far), (px + dx * far, py + dy * far), dxfattribs={"layer": axis_layer})
            bump("axis")

    for s in plan.get("stairs") or []:
        if not poly_layer("stair", s.get("box")):
            continue
        for flight in s.get("flights") or []:
            for step in flight.get("steps") or []:
                poly_layer("stair", step.get("polygon"))

    rail_layer = _dxf_layer(doc, tag, "railing")
    for rl in plan.get("railings") or []:
        pts = _poly(rl.get("points"))
        if len(pts) >= 2:
            msp.add_lwpolyline(pts, close=False, dxfattribs={"layer": rail_layer})
            bump("railing")

    for block in plan.get("roofs") or []:
        if not poly_layer("roof", block.get("outline")):
            continue
        ridge = block.get("ridge") or []
        if len(ridge) >= 2:
            msp.add_line(
                (float(ridge[0][0]), float(ridge[0][1])),
                (float(ridge[1][0]), float(ridge[1][1])),
                dxfattribs={"layer": _dxf_layer(doc, tag, "roof")},
            )

    site = plan.get("site") or {}
    for st in site.get("steps") or []:
        poly_layer("site", st.get("box"))
    for rm in site.get("ramps") or []:
        pts = _poly(rm.get("points"))
        if len(pts) >= 2:
            msp.add_lwpolyline(pts, close=False, dxfattribs={"layer": _dxf_layer(doc, tag, "site")})
            bump("site")
    for key in ("canopies", "trims"):
        for item in site.get(key) or []:
            poly_layer("site", item.get("polygon"))


def sync_floor_into_building(building_path, plan_path, level=None, check_only=False):
    """把单层精修/重提后的 plan.json 写回 building.json，层高变化时按 plan_storey 共用规则重算相邻楼层标高。

    楼层号与 plan_path 指向不同楼层、目标楼层的 plan_path 指向其他文件或匹配不唯一时拒绝写回，
    绝不同时改写两层；check_only=True 时仅执行冲突前置校验，不写盘。
    """
    b_path = Path(building_path).resolve()
    p_path = Path(plan_path).resolve()
    data = json.loads(b_path.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict) or not str(data.get("schema", "")).startswith("design-agent/building@"):
        return {
            "synced": False,
            "matched": False,
            "reason": "目标文件不是有效的 building@1 整楼数据",
            "heights_changed": False,
            "conflicts": [],
        }
    updated_plan = json.loads(p_path.read_text(encoding="utf-8-sig"))
    floors = [fl for fl in (data.get("floors") or []) if isinstance(fl, dict)]

    def _same_plan_path(fl):
        fl_plan_path = fl.get("plan_path")
        if not fl_plan_path:
            return False
        try:
            return Path(fl_plan_path).resolve() == p_path
        except OSError:
            return str(fl_plan_path) == str(plan_path)

    by_level = [fl for fl in floors if level is not None and str(fl.get("level")) == str(level)]
    by_plan = [fl for fl in floors if _same_plan_path(fl)]
    if len(by_level) > 1 or len(by_plan) > 1:
        raise ValueError("楼层匹配不唯一（level=%s, plan=%s），拒绝同时改写多个楼层" % (level, p_path))
    if by_level and by_plan and by_level[0] is not by_plan[0]:
        raise ValueError(
            "楼层号 %s 与平面路径 %s（属于第 %s 层）冲突，拒绝同时改写两层"
            % (level, p_path, by_plan[0].get("level"))
        )
    target = by_level[0] if by_level else (by_plan[0] if by_plan else None)
    if target is None:
        return {
            "synced": False,
            "matched": False,
            "reason": "building.json 中未找到匹配的楼层（level=%s, plan=%s）" % (level, p_path.name),
            "heights_changed": False,
            "conflicts": [],
        }
    # 目标层已绑定其他平面路径时，传入另一个文件也不允许静默覆盖
    if by_level and target.get("plan_path") and not _same_plan_path(target):
        raise ValueError(
            "第 %s 层已绑定平面 %s，与传入路径 %s 冲突，拒绝覆盖"
            % (target.get("level"), target.get("plan_path"), p_path)
        )
    plan_level = updated_plan.get("level")
    if level is not None and plan_level is not None and str(plan_level) != str(level):
        raise ValueError(
            "传入楼层号 %s 与平面文件内标注的楼层 %s 冲突，拒绝覆盖"
            % (level, plan_level)
        )
    if check_only:
        return {"synced": False, "matched": True, "check_only": True, "heights_changed": False, "conflicts": []}

    heights_changed = False
    old_h = target.get("height")
    if old_h is None and isinstance(target.get("plan"), dict):
        old_h = (target["plan"].get("storey") or {}).get("height")
    target["plan"] = updated_plan
    new_h = (updated_plan.get("storey") or {}).get("height")
    if new_h is not None:
        new_h_val = round(float(new_h), 1)
        target["height"] = new_h_val
        if old_h is None or abs(new_h_val - float(old_h)) > 0.5:
            heights_changed = True
    if heights_changed:
        above = sorted(
            (fl for fl in floors if isinstance(fl.get("level"), (int, float)) and int(fl["level"]) >= 1),
            key=lambda fl: int(fl["level"]),
        )
        base_offset = None
        if above and above[0].get("elevation") is not None:
            try:
                base_offset = float(above[0]["elevation"])
            except (TypeError, ValueError):
                base_offset = None
        plan_storey.recompute_building_elevations(
            data,
            keep_per_floor="per_floor" in (data.get("storey") or {}),
            base_offset=base_offset,
        )
    conflicts = plan_storey.building_elevation_conflicts(data)
    current_warnings = [conflict["message"] for conflict in conflicts]
    cleaned = [w for w in data.get("warnings") or [] if not plan_storey.is_elevation_conflict_warning(w)]
    for warning in current_warnings:
        if warning not in cleaned:
            cleaned.append(warning)
    if cleaned or "warnings" in data:
        data["warnings"] = cleaned
    b_path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return {"synced": True, "heights_changed": heights_changed, "conflicts": conflicts}


def cmd_sync_floor(args):
    try:
        result = sync_floor_into_building(
            args.building,
            args.plan,
            level=args.level,
            check_only=bool(getattr(args, "check_only", False)),
        )
    except (OSError, ValueError) as error:
        raise SystemExit(f"ERROR: {error}")
    print(json.dumps(result, ensure_ascii=False))


def cmd_export_dxf(args):
    """把校准后的 plan.json / building.json 导出成标准分层 DXF。"""
    path = Path(args.building).resolve()
    data = json.loads(path.read_text(encoding="utf-8"))
    if str(data.get("schema", "")).startswith("design-agent/plan@"):
        floors = [{"level": 1, "name": path.stem, "plan": data}]
    else:
        floors = list(data.get("floors") or [])
    if args.levels:
        wanted = {s.strip() for s in str(args.levels).split(",") if s.strip()}
        floors = [f for f in floors if str(f.get("level")) in wanted]
    if not floors:
        raise SystemExit("ERROR: 没有可导出的楼层")

    try:
        import ezdxf
    except ImportError:
        raise SystemExit("ERROR: 缺少 ezdxf，请用自带 Python 运行本脚本")

    out = Path(args.out) if args.out else path.with_name(path.stem + ".calibrated.dxf")
    out.parent.mkdir(parents=True, exist_ok=True)

    doc = ezdxf.new("R2010", setup=True)
    doc.units = ezdxf.units.MM
    doc.styles.add("CJK", font="simhei.ttf")
    msp = doc.modelspace()
    counts = {}
    exported = []
    for fl in floors:
        plan = fl.get("plan") if isinstance(fl.get("plan"), dict) else fl
        tag = _floor_tag(fl.get("level"))
        _emit_floor(msp, doc, tag, plan, counts)
        exported.append({"level": fl.get("level"), "tag": tag, "name": fl.get("name")})
    doc.saveas(str(out))
    print(
        json.dumps(
            {"path": str(out), "floors": exported, "counts": counts, "layers": sorted(l.dxf.name for l in doc.layers)},
            ensure_ascii=False,
        )
    )


def main():
    cad_core.configure_stdio()
    parser = argparse.ArgumentParser(description="AI 建模前置图纸校准台 CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_ins = sub.add_parser("inspect")
    p_ins.add_argument("input")
    p_ins.add_argument("--layout", default="model")
    p_ins.add_argument("--thumbs-dir")
    p_ins.set_defaults(func=cmd_inspect)

    p_lp = sub.add_parser("layer-preview")
    p_lp.add_argument("input")
    p_lp.add_argument("--frame")
    p_lp.add_argument("--layout", default="model")
    p_lp.add_argument("--out-dir", required=True)
    p_lp.set_defaults(func=cmd_layer_preview)

    p_lv = sub.add_parser("layer-vectors")
    p_lv.add_argument("input")
    p_lv.add_argument("--frame")
    p_lv.add_argument("--layer", required=True)
    p_lv.add_argument("--layout", default="model")
    p_lv.add_argument("--limit", type=int, default=25000)
    p_lv.set_defaults(func=cmd_layer_vectors)

    p_diag = sub.add_parser("diagnose-building")
    p_diag.add_argument("--building", required=True)
    p_diag.set_defaults(func=cmd_diagnose_building)

    p_app = sub.add_parser("apply-decisions")
    p_app.add_argument("--building", required=True)
    p_app.add_argument("--decisions", required=True)
    p_app.set_defaults(func=cmd_apply_decisions)

    p_sync = sub.add_parser("sync-floor")
    p_sync.add_argument("--building", required=True)
    p_sync.add_argument("--plan", required=True)
    p_sync.add_argument("--level")
    p_sync.add_argument("--check-only", action="store_true")
    p_sync.set_defaults(func=cmd_sync_floor)

    p_dxf = sub.add_parser("export-dxf")
    p_dxf.add_argument("--building", required=True)
    p_dxf.add_argument("--out")
    p_dxf.add_argument("--levels", help="只导出这些层号，逗号分隔，如 1,2,3")
    p_dxf.set_defaults(func=cmd_export_dxf)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
