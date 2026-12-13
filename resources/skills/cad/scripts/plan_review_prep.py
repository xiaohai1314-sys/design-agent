#!/usr/bin/env python3
"""人工审核前的准备：渲染原图底图、列出可疑项和图层，写一份给编辑框读的 review.json。

用法：
  python plan_review_prep.py --plan xxx.plan.json [--out-dir .design-agent/plans/review] [--margin 2000]

输出 <out-dir>/<图名>.review.json：
  {"schema", "plan", "image", "extent": [x0, y0, x1, y1], "issues": [...], "layers": [...], "roles": {...}}
- image 是原图在 extent 范围内的渲染（plan 坐标，毫米），编辑框按 extent 把它铺在识别结果下面；
  原图读不到（文件挪走了、不是 DWG/DXF）时 image 为 null，编辑框照常能用。
- issues 是编辑框侧栏的「待核」清单：每条带说明、定位点（plan 坐标）、关联构件，以及跨审核稳定的 key
  （人工标记的「已处理 / 忽略」按 key 存在 plan.json 的 review.issues 里，重新审核时还能对上）。
- layers 是原图里各图层的图元数和当前识别成的用途，编辑框可以改用途后要求重新识别。
"""
import argparse
import json
import math
import re
import sys
from collections import Counter
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

SCHEMA = "design-agent/plan-review-prep@1"
BBOX_RE = re.compile(r"包围盒 \[([-\d.]+), ([-\d.]+), ([-\d.]+), ([-\d.]+)\]")
ID_RE = re.compile(r"^([DCPWKRS]\d+)[ ：:的]")


def _centroid(poly):
    return [sum(p[0] for p in poly) / len(poly), sum(p[1] for p in poly) / len(poly)]


def _wall_mid(w):
    return [(w["start"][0] + w["end"][0]) / 2.0, (w["start"][1] + w["end"][1]) / 2.0]


def _opening_point(o, walls):
    w = walls.get(o.get("wall"))
    if not w:
        return None
    (sx, sy), (ex, ey) = w["start"], w["end"]
    length = math.hypot(ex - sx, ey - sy) or 1.0
    t = float(o.get("offset", 0)) + float(o.get("width", 0)) / 2.0
    return [sx + (ex - sx) * t / length, sy + (ey - sy) * t / length]


def collect_issues(plan):
    """可疑项：低置信度房间、推断的过道、编号对不上的宽度、落不到墙上的门窗、可疑墙厚 / 短墙、楼梯警告。

    每条带一个稳定的 key（有构件时按「类型:id」，否则按文字）：人工审核时逐条标记的「已处理 / 忽略」
    按 key 存进 plan.json，下次审核重新生成待核清单时还能对上，不会被当成新问题重新冒出来。
    """
    walls = {w["id"]: w for w in plan.get("walls", [])}
    openings = {o["id"]: o for o in plan.get("openings", [])}
    rooms = {r["id"]: r for r in plan.get("rooms", [])}
    stairs = {s["id"]: s for s in plan.get("stairs", [])}
    ox, oy = (plan.get("source") or {}).get("origin_offset") or (0.0, 0.0)
    issues = []
    seen_keys = Counter()

    def add(level, text, kind=None, iid=None, point=None):
        base_key = "%s:%s" % (kind, iid) if kind and iid else "text:" + re.sub(r"\s+", " ", str(text)).strip()[:160]
        n = seen_keys[base_key]
        seen_keys[base_key] += 1
        key = base_key if n == 0 else "%s#%d" % (base_key, n + 1)
        issues.append(
            {
                "id": "I%d" % (len(issues) + 1),
                "key": key,
                "level": level,
                "text": text,
                "target": {"kind": kind, "id": iid} if kind and iid else None,
                "point": [round(point[0], 1), round(point[1], 1)] if point else None,
            }
        )

    for room in plan.get("rooms", []):
        poly = room.get("polygon") or []
        point = room.get("seed") or (_centroid(poly) if poly else None)
        if room.get("confidence") == "low":
            add("warn", "房间「%s」面积置信度低（%s㎡）：轮廓可能没被墙围住，或与图上标注差得多" % (room.get("name"), room.get("area_m2")), "room", room["id"], point)
        elif room.get("confidence") == "medium" and "/" in (room.get("name") or ""):
            add("warn", "「%s」是几个房间名并成的一间：中间的隔墙可能漏了" % room.get("name"), "room", room["id"], point)
    for o in plan.get("openings", []):
        if o.get("type") == "passage" or o.get("inferred"):
            add("info", "%s 是墙线断开推断出的过道（宽 %s），确认是不是漏了门" % (o["id"], o.get("width")), "opening", o["id"], _opening_point(o, walls))
    for w in plan.get("walls", []):
        length = math.hypot(w["end"][0] - w["start"][0], w["end"][1] - w["start"][1])
        if length < 400:
            add("info", "墙 %s 只有 %d 长，可能是误识别（柱边、门垛）" % (w["id"], round(length)), "wall", w["id"], _wall_mid(w))
        t = float(w.get("thickness", 0))
        if t < 90 or t > 400:
            add("info", "墙 %s 厚 %d，确认墙厚" % (w["id"], round(t)), "wall", w["id"], _wall_mid(w))

    for text in plan.get("assumptions", []):
        if "室外" in text and ("未标" in text or "推算" in text):
            site = plan.get("site") or {}
            pt = None
            m_st = re.search(r"(ST\d+|RP\d+)", text)
            if m_st:
                sid = m_st.group(1)
                for st in site.get("steps") or []:
                    if st.get("id") == sid and st.get("box"):
                        pt = _centroid(st["box"])
                        break
                if pt is None:
                    for rm in site.get("ramps") or []:
                        if rm.get("id") == sid and rm.get("points"):
                            pt = _centroid(rm["points"])
                            break
            add("info", text, None, None, pt)

    for text in plan.get("warnings", []):
        m = BBOX_RE.search(text)
        if m:
            x0, y0, x1, y1 = (float(v) for v in m.groups())
            add("warn", text, None, None, [(x0 + x1) / 2.0 - ox, (y0 + y1) / 2.0 - oy])
            continue
        m = ID_RE.match(text)
        if m:
            iid = m.group(1)
            if iid in openings:
                add("warn", text, "opening", iid, _opening_point(openings[iid], walls))
                continue
            if iid in stairs:
                add("warn", text, "stair", iid, _centroid(stairs[iid]["box"]))
                continue
            if iid in walls:
                add("warn", text, "wall", iid, _wall_mid(walls[iid]))
                continue
            if iid in rooms:
                continue
        if "置信度低" in text or "合计" in text or "房间名" in text:
            # 已按房间逐条列出，或是整体性的提示
            if "合计" in text:
                add("warn", text)
            continue
        add("info", text)
    return issues


def _downsample_segments(segs, limit=2500):
    if len(segs) <= limit:
        return segs
    step = len(segs) / float(limit)
    return [segs[int(i * step)] for i in range(limit)]


def render_backdrop(plan, extent, out_png, max_px=3200):
    """把原图在 extent（plan 坐标）范围内画成 PNG，并顺手收集按图层的轻量化线段索引（悬停高亮用，零额外遍历）。"""
    import cad_core
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib import font_manager
    from matplotlib.collections import LineCollection

    source = plan.get("source") or {}
    path = Path(source.get("file") or "")
    if not path.exists():
        raise FileNotFoundError("原图不存在：%s" % path)
    scale = float(source.get("scale_to_mm") or 1.0)
    ox, oy = source.get("origin_offset") or (0.0, 0.0)
    x0, y0, x1, y1 = extent
    region = [(x0 + ox) / scale, (y0 + oy) / scale, (x1 + ox) / scale, (y1 + oy) / scale]

    document, _warnings = cad_core.open_document(path)
    spec = cad_core.find_layout(document, source.get("layout") or "model")
    try:
        key = cad_core.source_cache_key(path)
    except OSError:
        key = None
    extents = cad_core.top_level_extents(spec, key)
    segments = []
    raw_by_layer = {}
    for rec in cad_core.iter_geometry(spec, region=region, tolerance=1.0, extents=extents):
        pts = [(x * scale - ox, y * scale - oy) for x, y in rec["points"]]
        if rec.get("closed") and len(pts) > 2:
            pts = pts + [pts[0]]
        if len(pts) >= 2:
            segments.append(pts)
            lname = str(rec.get("layer") or "0")
            bucket = raw_by_layer.setdefault(lname, [])
            for a, b in zip(pts, pts[1:]):
                if abs(b[0] - a[0]) > 1.0 or abs(b[1] - a[1]) > 1.0:
                    bucket.append([round(a[0]), round(a[1]), round(b[0]), round(b[1])])
    layer_vector_totals = {lname: len(segs) for lname, segs in raw_by_layer.items() if segs}
    layer_vectors = {lname: _downsample_segments(segs, 2500) for lname, segs in raw_by_layer.items() if segs}
    texts = []
    for item in cad_core.collect_layout_cached(spec, key).get("texts", []):
        ax_, ay_ = item.get("anchor") or (None, None)
        if ax_ is None:
            continue
        px, py = ax_ * scale - ox, ay_ * scale - oy
        if x0 <= px <= x1 and y0 <= py <= y1 and str(item.get("text") or "").strip():
            texts.append((px, py, str(item["text"]).strip(), float(item.get("height") or 0) * scale))

    width, depth = x1 - x0, y1 - y0
    ratio = max_px / max(width, depth)
    w_px, h_px = max(200, int(width * ratio)), max(200, int(depth * ratio))
    dpi = 100
    for name in ("Microsoft YaHei", "SimHei", "Noto Sans CJK SC", "Source Han Sans SC", "PingFang SC"):
        if any(f.name == name for f in font_manager.fontManager.ttflist):
            plt.rcParams["font.sans-serif"] = [name]
            break
    fig = plt.figure(figsize=(w_px / dpi, h_px / dpi), dpi=dpi)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.add_collection(LineCollection(segments, colors="#6b7280", linewidths=0.5))
    px_per_mm = w_px / width
    for px, py, text, h in texts:
        size_pt = max(3.0, min(14.0, h * px_per_mm * 72 / dpi)) if h else 5.0
        ax.text(px, py, text, fontsize=size_pt, color="#374151")
    ax.set_xlim(x0, x1)
    ax.set_ylim(y0, y1)
    ax.axis("off")
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_png, dpi=dpi, facecolor="white")
    plt.close(fig)
    return {"segments": len(segments), "texts": len(texts), "size": [w_px, h_px], "layer_vectors": layer_vectors, "layer_vector_totals": layer_vector_totals}


def plan_extent(plan, margin):
    xs, ys = [], []
    for w in plan.get("walls", []):
        for p in (w["start"], w["end"]):
            xs.append(p[0])
            ys.append(p[1])
    if not xs:
        b = plan.get("bounds") or {}
        xs, ys = [0.0, float(b.get("width", 1000))], [0.0, float(b.get("depth", 1000))]
    return [min(xs) - margin, min(ys) - margin, max(xs) + margin, max(ys) + margin]


def layer_list(plan):
    source = plan.get("source") or {}
    roles = {name: role for role, names in (source.get("layers") or {}).items() for name in names}
    counts = source.get("layer_counts") or {}
    names = list(counts.keys()) or sorted(roles)
    return [{"name": name, "count": int(counts.get(name, 0)), "role": roles.get(name)} for name in names]


def main():
    parser = argparse.ArgumentParser(description="人工审核前的准备：底图 + 待核清单 + 图层")
    parser.add_argument("--plan", required=True)
    parser.add_argument("--out-dir", help="默认 <plan 所在目录>/review")
    parser.add_argument("--margin", type=float, default=2000.0, help="底图在墙体外包之外多画的范围（mm）")
    parser.add_argument("--no-image", action="store_true", help="不渲染底图")
    args = parser.parse_args()
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass

    plan_path = Path(args.plan)
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    if not str(plan.get("schema", "")).startswith("design-agent/plan@"):
        sys.exit("ERROR: 需要单层 plan.json（schema=%s）" % plan.get("schema"))
    out_dir = Path(args.out_dir) if args.out_dir else plan_path.parent / "review"
    stem = plan_path.name.replace(".plan.json", "").replace(".json", "")
    extent = plan_extent(plan, args.margin)
    image, note, layer_vectors, layer_vector_totals = None, None, {}, {}
    if not args.no_image:
        png = out_dir / (stem + ".backdrop.png")
        try:
            stats = render_backdrop(plan, extent, png)
            image = str(png.resolve())
            layer_vectors = stats.get("layer_vectors") or {}
            layer_vector_totals = stats.get("layer_vector_totals") or {}
            note = "底图 %d 条线、%d 段文字，%d×%d 像素" % (stats["segments"], stats["texts"], stats["size"][0], stats["size"][1])
        except Exception as error:  # 原图挪走了、读不了：编辑框没有底图也能用
            note = "底图没有生成：%s" % error
    prep = {
        "schema": SCHEMA,
        "plan": str(plan_path.resolve()),
        "image": image,
        "extent": [round(v, 1) for v in extent],
        "issues": collect_issues(plan),
        "layers": layer_list(plan),
        "layer_vectors": layer_vectors,
        "layer_vector_totals": layer_vector_totals,
        "roles": (plan.get("source") or {}).get("layers") or {},
        "note": note,
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / (stem + ".review.json")
    out.write_text(json.dumps(prep, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("# 审核准备：%s" % plan_path.name)
    print("- 已写入 %s" % out.resolve())
    print("- %s" % (note or "未渲染底图"))
    print("- 待核 %d 项" % len(prep["issues"]))


if __name__ == "__main__":
    main()
