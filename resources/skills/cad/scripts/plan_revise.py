#!/usr/bin/env python3
"""把人工审核改过的 plan.json 合进来：按改过的墙重算房间、柱区段、扣柱、楼梯洞、屋面，输出修订记录。

用法：
  python plan_revise.py --plan <审核前的 plan.json> --edited <编辑框交回的 plan.json> [--out <输出>]

- --out 不给时覆盖 --plan。第一次覆盖前把自动识别的结果备份成 <图名>.auto.plan.json（已有备份不再覆盖）。
- 编辑框只改数据，不算几何：墙、门窗、柱、房间名 / 种子点、楼梯类型和方向由人定，
  房间轮廓（除非人工拖过顶点）、柱区段、扣柱块、楼梯踏步与洞口、屋面外轮廓都在这里按墙重新算。
- 人改过的构件带 "manual": true；整份 plan.json 带 review.status = "confirmed"，
  之后 plan_extract 再往同一路径写时会拒绝覆盖（要 --force）。
- 审核框里逐条标记的「已处理 / 忽略（含原因）」按待核项的 key 存在 review.issues，合入时原样保留。
- stdout 打印摘要；同目录写 <图名>.revise.json（修订记录、连带变化、警告）。
"""
import argparse
import json
import math
import re
import shutil
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import plan_core  # noqa: E402
import plan_storey  # noqa: E402
from plan_column import piece_point, room_column_cuts  # noqa: E402
from plan_geom import canonical_direction, dot, point_in_polygon, polygon_area, r, rp  # noqa: E402
from plan_roof import roof_faces  # noqa: E402
from plan_room import room_regions  # noqa: E402
from plan_site import rebuild_site  # noqa: E402
from plan_vertical import balcony_railings, building_outline, relayout_stair, roof_from_outline, stair_cuts_for_room  # noqa: E402
from plan_wall import extend_wall_ends, wall_column_spans  # noqa: E402

REVIEW_SCHEMA = "design-agent/plan-review@1"
PREFIX = {"door": "D", "window": "C", "passage": "P"}
REVIEW_ISSUE_STATUSES = ("fixed", "ignored")


def review_issue_marks(edited):
    """编辑框交回的逐条处理状态（已处理 / 忽略 + 原因），合入后原样保留在 review.issues 里。"""
    marks = (edited.get("review") or {}).get("issues")
    if not isinstance(marks, list):
        return []
    out, seen = [], set()
    for item in marks:
        if not isinstance(item, dict):
            continue
        key = item.get("key")
        status = item.get("status")
        if not isinstance(key, str) or not key.strip() or status not in REVIEW_ISSUE_STATUSES:
            continue
        key = key.strip()[:200]
        if key in seen:
            continue
        seen.add(key)
        mark = {"key": key, "status": status}
        reason = item.get("reason")
        if isinstance(reason, str) and reason.strip():
            mark["reason"] = reason.strip()[:300]
        out.append(mark)
    return out[:200]


# ---------------------------------------------------------------------------
# 小工具
# ---------------------------------------------------------------------------


def _pt(p):
    return (float(p[0]), float(p[1]))


def interior_point(poly):
    """多边形内部的一点：形心在里面就用形心，否则在中间高度横切一刀，取最宽那段的中点（L 形、U 形房间）。"""
    pts = [_pt(p) for p in poly or []]
    if len(pts) < 3:
        return None
    cx = sum(p[0] for p in pts) / len(pts)
    cy = sum(p[1] for p in pts) / len(pts)
    if point_in_polygon((cx, cy), pts):
        return (cx, cy)
    ys = sorted({p[1] for p in pts})
    best = None
    for k in range(len(ys) - 1):
        y = (ys[k] + ys[k + 1]) / 2.0
        xs = []
        for i, a in enumerate(pts):
            b = pts[i - 1]
            if (a[1] > y) != (b[1] > y):
                xs.append(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]))
        xs.sort()
        for j in range(0, len(xs) - 1, 2):
            span = xs[j + 1] - xs[j]
            if best is None or span > best[0]:
                best = (span, ((xs[j] + xs[j + 1]) / 2.0, y))
    return best[1] if best else (cx, cy)


def _next_id(prefix, taken):
    n = 1
    nums = [int(m.group(1)) for t in taken for m in [re.match(r"^%s(\d+)$" % re.escape(prefix), str(t))] if m]
    if nums:
        n = max(nums) + 1
    return "%s%d" % (prefix, n)


def normalize_ids(plan, base=None):
    """编辑框新加的构件 id 可能是临时的（new-…、W+ 等）：按类型补成下一个编号，门窗跟着改墙的引用。

    编号池同时保留原平面 base 中的全部编号（含本次删除的构件）：删掉最大号后重画的构件不会复用旧编号，
    避免被当成“修改了原构件”，高度来源与修订记录才能正确区分删除和新增。
    """
    base = base if isinstance(base, dict) else {}
    renamed = {}
    for key, prefix in (("walls", "W"), ("columns", "K"), ("rooms", "R"), ("railings", "L"), ("stairs", "S"), ("roofs", "RF")):
        items = plan.get(key) or []
        taken = {str(x.get("id")) for x in items if re.match(r"^%s\d+$" % prefix, str(x.get("id") or ""))}
        taken.update(
            str(x.get("id"))
            for x in base.get(key) or []
            if isinstance(x, dict) and re.match(r"^%s\d+$" % prefix, str(x.get("id") or ""))
        )
        for item in items:
            iid = str(item.get("id") or "")
            if not re.match(r"^%s\d+$" % prefix, iid):
                new = _next_id(prefix, taken)
                taken.add(new)
                if key == "walls":
                    renamed[iid] = new
                item["id"] = new
                item["manual"] = True
    openings = plan.get("openings") or []
    for o in openings:
        if o.get("wall") in renamed:
            o["wall"] = renamed[o["wall"]]
    base_openings = base.get("openings") or []
    for kind, prefix in PREFIX.items():
        taken = {str(o.get("id")) for o in openings if re.match(r"^[DCP]\d+$", str(o.get("id") or ""))}
        taken.update(
            str(o.get("id"))
            for o in base_openings
            if isinstance(o, dict) and re.match(r"^[DCP]\d+$", str(o.get("id") or ""))
        )
        for o in openings:
            if o.get("type") == kind and not re.match(r"^[DCP]\d+$", str(o.get("id") or "")):
                new = _next_id(prefix, taken)
                taken.add(new)
                o["id"] = new
                o["manual"] = True
    # 室外场地构件（台阶 / 坡道 / 雨篷 / 壁柱）也可能是在审核框里新加的
    site = plan.get("site") or {}
    base_site = base.get("site") or {}
    for key, prefix in (("steps", "ST"), ("ramps", "RP"), ("canopies", "CP"), ("trims", "TR")):
        items = site.get(key) or []
        taken = {str(x.get("id")) for x in items if re.match(r"^%s\d+$" % prefix, str(x.get("id") or ""))}
        taken.update(
            str(x.get("id"))
            for x in base_site.get(key) or []
            if isinstance(x, dict) and re.match(r"^%s\d+$" % prefix, str(x.get("id") or ""))
        )
        for item in items:
            if not re.match(r"^%s\d+$" % prefix, str(item.get("id") or "")):
                new = _next_id(prefix, taken)
                taken.add(new)
                item["id"] = new
                item["manual"] = True
    return renamed


def _inherit_missing_fields(edited, base):
    """编辑稿保留旧编号但省略的高度/来源字段从原平面继承，避免缺省值被当成 0 或丢失已有来源。"""
    for key, fields in (
        ("walls", ("height", "height_source")),
        ("columns", ("height", "height_source")),
        ("openings", ("height", "sill", "height_source", "sill_source")),
    ):
        previous_by_id = {str(item.get("id")): item for item in base.get(key) or [] if isinstance(item, dict)}
        for item in edited.get(key) or []:
            if not isinstance(item, dict):
                continue
            previous = previous_by_id.get(str(item.get("id")))
            if previous is None:
                continue
            for field in fields:
                if field == "height" and key in ("walls", "columns") and item.get(field) is None:
                    source = str(item.get("height_source") or "").strip().lower()
                    previous_source = str(previous.get("height_source") or "").strip().lower()
                    if source in plan_storey.COLUMN_STOREY_SOURCES and previous_source not in plan_storey.COLUMN_STOREY_SOURCES:
                        # 明确把人工/未知来源切换为跟随层高且省略高度：不继承旧的独立高度，由重建按目标层高补齐
                        continue
                if item.get(field) is None and previous.get(field) is not None:
                    item[field] = previous[field]


# ---------------------------------------------------------------------------
# plan.json 的墙 → plan_core 内部的墙
# ---------------------------------------------------------------------------


def walls_from_plan(plan, warnings):
    """返回内部墙列表（与 build_plan 里 merge_collinear 之后的形态一致），每段带 _id / _start_is_t0 / _source。"""
    by_wall = {}
    for o in plan.get("openings") or []:
        by_wall.setdefault(o.get("wall"), []).append(o)
    out = []
    for w in plan.get("walls") or []:
        s, e = _pt(w["start"]), _pt(w["end"])
        length = math.dist(s, e)
        if length < 1:
            warnings.append("墙 %s 长度为 0，已删除" % w.get("id"))
            continue
        dv = ((e[0] - s[0]) / length, (e[1] - s[1]) / length)
        if min(abs(dv[0]), abs(dv[1])) > 0.01:
            warnings.append("墙 %s 不是横平竖直的（%.1f°）：房间能算，楼梯、屋面会忽略它" % (w.get("id"), math.degrees(math.atan2(dv[1], dv[0]))))
        d = canonical_direction(dv)
        n = (-d[1], d[0])
        ts, te = dot(s, d), dot(e, d)
        base = {"d": d, "n": n, "offset": dot(s, n), "t0": min(ts, te), "t1": max(ts, te), "thickness": float(w["thickness"])}
        openings = []
        for o in by_wall.get(w.get("id"), []):
            off, width = float(o.get("offset", 0)), float(o.get("width", 0))
            a = (s[0] + dv[0] * off, s[1] + dv[1] * off)
            b = (s[0] + dv[0] * (off + width), s[1] + dv[1] * (off + width))
            ta, tb = sorted((dot(a, d), dot(b, d)))
            openings.append({"kind": o.get("type", "door"), "t0": ta, "t1": tb, "_src": o})
        out.append(
            {
                "base": base,
                "t0": base["t0"],
                "t1": base["t1"],
                "thickness": base["thickness"],
                "openings": openings,
                "_id": w.get("id"),
                "_start_is_t0": ts <= te,
                "_source": w,
            }
        )
    return out


def _output_wall(w, storey, columns, cfg):
    """内部墙 → plan.json 的墙（保留人给的起止方向和 id）。"""
    base = w["base"]
    t_s, t_e = (w["t0"], w["t1"]) if w["_start_is_t0"] else (w["t1"], w["t0"])
    start, end = piece_point(base, t_s), piece_point(base, t_e)
    length = w["t1"] - w["t0"]
    src = w["_source"]
    item = {
        "id": w["_id"],
        "start": rp(start),
        "end": rp(end),
        "thickness": r(w["thickness"]),
        "height": r(float(src.get("height") or storey)),
        "length": r(length),
    }
    if src.get("manual"):
        item["manual"] = True
    if src.get("height_source"):
        item["height_source"] = src["height_source"]
    spans = wall_column_spans(w, columns, cfg)
    if spans:
        if not w["_start_is_t0"]:
            spans = sorted((length - b, length - a) for a, b in spans)
        item["column_spans"] = [[r(a), r(b)] for a, b in spans]
    return item


def _output_openings(w, storey, warnings, plan=None, explicit_height_ids=None):
    out = []
    length = w["t1"] - w["t0"]
    for o in w["openings"]:
        src = dict(o["_src"])
        if w["_start_is_t0"]:
            off0, off1 = o["t0"] - w["t0"], o["t1"] - w["t0"]
        else:
            off0, off1 = w["t1"] - o["t1"], w["t1"] - o["t0"]
        a, b = max(0.0, off0), min(length, off1)
        if b - a < 100:
            warnings.append("%s 落在墙 %s 外面（墙改短了），已删除" % (src.get("id"), w["_id"]))
            continue
        if a > off0 + 1 or b < off1 - 1:
            warnings.append("%s 超出墙 %s 的部分已截掉：宽 %s → %s" % (src.get("id"), w["_id"], r(off1 - off0), r(b - a)))
        src["wall"] = w["_id"]
        src["offset"] = r(a)
        src["width"] = r(b - a)
        sill, height = float(src.get("sill") or 0), float(src.get("height") or 0)
        if sill + height > storey:
            height_protected, _sill_protected = plan_storey.opening_protection(src, plan)
            if explicit_height_ids and str(src.get("id")) in explicit_height_ids:
                height_protected = True
            if height_protected:
                warnings.append(
                    "洞口 %s 高度 %s mm（窗台 %s mm）超出层高 %s mm，已保留原尺寸，请调整层高或明确修改洞口后重新验收"
                    % (src.get("id"), r(height), r(sill), r(storey))
                )
            else:
                trimmed = max(100.0, storey - sill)
                src["height"] = r(trimmed)
                warnings.append(
                    "洞口 %s 高度 %s mm 超出层高 %s mm，已按可用净高 %s mm 裁短，请核实"
                    % (src.get("id"), r(height), r(storey), r(trimmed))
                )
        out.append(src)
    return out


# ---------------------------------------------------------------------------
# 重建
# ---------------------------------------------------------------------------


def rebuild_plan(edited, options=None, explicit_height_ids=None, base=None, explicit_wall_ids=None, explicit_column_ids=None,
                 auto_height_column_ids=None):
    """按人工改过的 plan.json 重算派生几何。返回 (revised_plan, warnings)。"""
    plan = json.loads(json.dumps(edited))
    normalize_ids(plan, base)
    cfg = dict(plan_core.DEFAULTS)
    cfg.update({k: v for k, v in (options or {}).items() if v is not None})
    storey = float((plan.get("storey") or {}).get("height") or cfg["storey_height"])
    cfg["storey_height"] = storey
    warnings = []

    # 层高在精修面板中改变时，先按共用墙柱规则同步跟随层高的构件，再做扣柱/派生几何
    old_height = None
    if base:
        try:
            old_height = float((base.get("storey") or {}).get("height"))
        except (TypeError, ValueError):
            old_height = None
    if old_height is not None and abs(storey - old_height) > 0.5:
        explicit_wall_ids = set(explicit_wall_ids or ())
        explicit_column_ids = set(explicit_column_ids or ())
        base_columns = {str(column.get("id")): column for column in base.get("columns") or [] if isinstance(column, dict)}
        for wall in plan.get("walls") or []:
            if not isinstance(wall, dict):
                continue
            wid = str(wall.get("id"))
            explicit = wid in explicit_wall_ids
            action, _message = plan_storey.resolve_wall_height(wall, old_height, storey, explicit=explicit)
            if action == "follow":
                wall["height"] = r(storey)
                if not wall.get("height_source"):
                    wall["height_source"] = "storey"
            elif explicit:
                wall["height_source"] = "user"
        for column in plan.get("columns") or []:
            if not isinstance(column, dict):
                continue
            cid = str(column.get("id"))
            if cid in explicit_column_ids:
                continue
            source = str(column.get("height_source") or "").strip().lower()
            if cid not in base_columns and source not in plan_storey.COLUMN_STOREY_SOURCES:
                continue
            action, message = plan_storey.resolve_column_height(column, old_height, storey)
            if action == "follow":
                column["height"] = r(storey)
                if not column.get("height_source"):
                    column["height_source"] = "storey"
            elif message:
                warnings.append(message)

    walls = walls_from_plan(plan, warnings)
    if not walls:
        raise ValueError("审核后一面墙都没有了")
    # 端头差一点没接上的（拖端点时常见）补到交接墙的外皮 / 中心线，和自动识别同一套规则
    extend_wall_ends(walls, cfg)

    columns = []
    auto_height_column_ids = set(auto_height_column_ids or ())
    for c in plan.get("columns") or []:
        cx, cy = _pt(c["center"])
        hw, hd = float(c["width"]) / 2.0, float(c["depth"]) / 2.0
        columns.append((cx - hw, cy - hd, cx + hw, cy + hd))
        c["height"] = r(float(c.get("height") or storey))
        if str(c.get("id")) in auto_height_column_ids:
            # 仅放置位置/截面、没有输入柱高的新增柱：自动补入的高度跟随层高，不锁定为人工指定
            c["height_source"] = "storey"

    out_walls, out_openings = [], []
    for w in walls:
        out_walls.append(_output_wall(w, storey, columns, cfg))
        out_openings.extend(_output_openings(w, storey, warnings, plan, explicit_height_ids))
    known = {w["id"] for w in out_walls}
    for o in plan.get("openings") or []:
        if o.get("wall") not in known:
            warnings.append("%s 挂在不存在的墙 %s 上，已删除" % (o.get("id"), o.get("wall")))

    # 楼梯：按外框、类型、方向重新排踏步（人工改了单双跑 / 方向时这里生效；没改的结果不变）
    out_stairs = []
    for s in plan.get("stairs") or []:
        try:
            stair, stair_warnings = relayout_stair(s, storey, cfg, kind=s.get("type"))
        except (KeyError, ValueError, TypeError) as error:
            warnings.append("楼梯 %s 无法重排（%s），保留原样" % (s.get("id"), error))
            out_stairs.append(s)
            continue
        warnings.extend(stair_warnings)
        item = {
            "id": stair["id"],
            "type": stair["type"],
            "run_axis": stair["run_axis"],
            "direction": stair["direction"],
            "risers": stair["risers"],
            "riser_height": r(stair["riser_height"], 1),
            "tread": r(stair["tread"]),
            "box": [rp(p) for p in stair["box"]],
            "hole": [rp(p) for p in stair["hole"]],
            "flights": [{"steps": [{"polygon": [rp(p) for p in st["polygon"]], "z0": r(st["z0"], 1), "z1": r(st["z1"], 1)} for st in f["steps"]]} for f in stair["flights"]],
            "landings": [{"polygon": [rp(p) for p in l["polygon"]], "z0": r(l["z0"], 1), "z1": r(l["z1"], 1)} for l in stair["landings"]],
            "railings": [dict(rl, points=[[r(p[0]), r(p[1]), r(p[2])] for p in rl["points"]], height=r(rl["height"])) for rl in stair["railings"]],
        }
        if s.get("manual"):
            item["manual"] = True
        out_stairs.append(item)

    out_rooms = _rebuild_rooms(plan.get("rooms") or [], walls, columns, out_stairs, cfg, warnings)

    # 屋面：按改过的墙重算外轮廓，屋面板厚和女儿墙高沿用原来的（可能被人改过）
    roof_cfg = dict(cfg)
    old_roof = plan.get("roof") or {}
    if old_roof.get("thickness"):
        roof_cfg["roof_thickness"] = float(old_roof["thickness"])
    if old_roof.get("parapets"):
        roof_cfg["parapet_height"] = float(old_roof["parapets"][0].get("height") or 1200)
    outline = building_outline(walls)
    roof = roof_from_outline(outline, walls, roof_cfg) if outline else None

    wall_corners = []
    for w in out_walls:
        sx, sy = w["start"]
        ex, ey = w["end"]
        wlen = math.hypot(ex - sx, ey - sy)
        if wlen < 1e-6:
            continue
        nx, ny = -(ey - sy) / wlen, (ex - sx) / wlen
        ht = float(w["thickness"]) / 2.0
        for px, py in ((sx, sy), (ex, ey)):
            wall_corners.append((px + nx * ht, py + ny * ht))
            wall_corners.append((px - nx * ht, py - ny * ht))
    xs = [p[0] for p in wall_corners]
    ys = [p[1] for p in wall_corners]
    plan["bounds"] = {"width": r(max(xs) - min(xs)), "depth": r(max(ys) - min(ys))}
    plan["walls"] = out_walls
    plan["openings"] = out_openings
    plan["rooms"] = out_rooms
    if out_stairs:
        plan["stairs"] = out_stairs
    else:
        plan.pop("stairs", None)
    if roof:
        plan["roof"] = {
            "outline": [rp(p) for p in roof["outline"]],
            "thickness": r(roof["thickness"]),
            "parapets": [{"start": rp(p["start"]), "end": rp(p["end"]), "thickness": r(p["thickness"]), "height": r(p["height"])} for p in roof["parapets"]],
        }
    # 挑空区（void）或阳台：轮廓上没有墙且尚未建栏杆的边自动补上护栏
    existing_rails = list(plan.get("railings") or [])
    auto_void_rooms = [rm for rm in out_rooms if rm.get("type") == "void"]
    if auto_void_rooms:
        extra_rails = balcony_railings(auto_void_rooms, walls, cfg)
        taken_ids = {str(rl.get("id")) for rl in existing_rails}
        for rl in extra_rails:
            p0, p1 = rl["points"][0], rl["points"][1]
            dup = any(
                len(ex.get("points") or []) >= 2
                and (
                    (math.dist((p0[0], p0[1]), _pt(ex["points"][0])) < 100 and math.dist((p1[0], p1[1]), _pt(ex["points"][-1])) < 100)
                    or (math.dist((p0[0], p0[1]), _pt(ex["points"][-1])) < 100 and math.dist((p1[0], p1[1]), _pt(ex["points"][0])) < 100)
                )
                for ex in existing_rails
            )
            if not dup:
                nid = _next_id("L", taken_ids)
                taken_ids.add(nid)
                new_rl = {"id": nid, "room": rl.get("room"), "points": [[r(p[0]), r(p[1]), r(p[2])] for p in rl["points"]], "height": r(rl["height"])}
                if rl.get("style"):
                    new_rl["style"] = rl["style"]
                existing_rails.append(new_rl)
    if existing_rails:
        plan["railings"] = existing_rails
    else:
        plan.pop("railings", None)

    # 坡屋顶：每块按轮廓 + 屋脊 + 形式 + 坡度重算坡面（人改了轮廓或坡度，这里就跟着变）。
    # 轮廓和屋脊是人工画的输入，坡面 / 斜脊 / 山墙是算出来的，每次都覆盖，不保留上一版。
    if plan.get("roofs"):
        plan["roofs"] = _rebuild_roofs(plan["roofs"], warnings)
        if not plan["roofs"]:
            plan.pop("roofs", None)

    if plan.get("site"):
        rebuilt_site = rebuild_site(plan["site"], walls, storey)
        if rebuilt_site and any(rebuilt_site.get(k) for k in ("steps", "ramps", "canopies", "trims", "apron", "plinth_segments")):
            plan["site"] = rebuilt_site
        else:
            plan.pop("site", None)

    counts = {"door": 0, "window": 0, "passage": 0}
    for o in out_openings:
        counts[o.get("type", "door")] = counts.get(o.get("type", "door"), 0) + 1
    summary = dict(plan.get("summary") or {})
    summary.update(
        {
            "walls": len(out_walls),
            "doors": counts["door"],
            "windows": counts["window"],
            "passages": counts["passage"],
            "rooms": len(out_rooms),
            "columns": len(plan.get("columns") or []),
            "stairs": len(out_stairs),
            "railings": len(plan.get("railings") or []),
            "room_area_m2": round(sum(x["area_m2"] for x in out_rooms), 2),
            "room_confidence": {k: sum(1 for x in out_rooms if x.get("confidence") == k) for k in ("high", "medium", "low")},
        }
    )
    plan["summary"] = summary
    walls_by_id = {w["id"]: w for w in out_walls}
    plan["checks"] = [
        {
            "check": "opening_within_wall",
            "target": o["id"],
            "ok": 0 <= o["offset"] and o["offset"] + o["width"] <= walls_by_id[o["wall"]]["length"] + 1,
            "detail": "%s 在 %s 上：%s–%s / 墙长 %s" % (o["id"], o["wall"], o["offset"], r(o["offset"] + o["width"]), walls_by_id[o["wall"]]["length"]),
        }
        for o in out_openings
    ]
    plan["warnings"] = warnings
    problems = plan_core.validate_plan(plan)
    if problems:
        plan["warnings"] = plan["warnings"] + ["校验：" + p for p in problems]
    return plan, warnings


def _rebuild_roofs(blocks, warnings):
    """按每块屋顶的轮廓 / 屋脊 / 形式 / 坡度重算坡面。算不出来的那块原样保留并报警。"""
    out = []
    for k, block in enumerate(blocks):
        name = block.get("name") or "屋面%d" % (k + 1)
        if len(block.get("outline") or []) < 3:
            warnings.append("%s 还没画檐口轮廓，先跳过不建" % name)
            continue
        try:
            result, block_warnings = roof_faces(
                block["outline"],
                form=block.get("form") or "hip",
                pitch=float(block.get("pitch") or 30),
                ridge=block.get("ridge") or None,
                overhang=float(block.get("overhang") or 0),
            )
        except (KeyError, ValueError, TypeError) as error:
            warnings.append("%s 算不出坡面（%s），保留原样" % (name, error))
            out.append(block)
            continue
        warnings.extend("%s：%s" % (name, text) for text in block_warnings)
        item = {
            "outline": [rp(p) for p in block["outline"]],
            "form": block.get("form") or "hip",
            "pitch": float(block.get("pitch") or 30),
            "overhang": float(block.get("overhang") or 0),
            "faces": [[[r(v) for v in p] for p in face["polygon"]] for face in result["faces"]],
            "creases": [{"kind": c["kind"], "points": [[r(v) for v in p] for p in c["points"]]} for c in result["creases"]],
            "gables": [[[r(v) for v in p] for p in gable["polygon"]] for gable in result["gables"]],
            "area_m2": result["area_m2"],
        }
        if block.get("id"):
            item["id"] = block["id"]
        if block.get("ridge"):
            item["ridge"] = [rp(p) for p in block["ridge"]]
        if result.get("ridge"):
            item["ridge_line"] = [[r(v) for v in p] for p in result["ridge"]]
        if block.get("name"):
            item["name"] = block["name"]
        out.append(item)
    return out


def _rebuild_rooms(rooms, walls, columns, stairs, cfg, warnings):
    """人拖过顶点的房间（manual_polygon）保留轮廓；其余从种子点泛洪，取被改过的墙围住的那一片。"""
    regions = room_regions(walls, cfg)
    out, by_region = [], {}
    for room in rooms:
        name = (room.get("name") or "").strip() or room.get("id") or "房间"
        old_poly = [_pt(p) for p in room.get("polygon") or []]
        if room.get("manual_polygon") and len(old_poly) >= 3:
            poly, source, confidence, key = old_poly, "manual", "high", None
        else:
            seed = _pt(room["seed"]) if room.get("seed") else interior_point(old_poly)
            if seed is None:
                warnings.append("房间 %s 既没有轮廓也没有位置，已删除" % name)
                continue
            region = regions.outline(seed) if regions else None
            if region and region["enclosed"] and len(region["polygon"]) >= 3:
                poly, source, confidence, key = [_pt(p) for p in region["polygon"]], "inferred-region", "high", region["key"]
            elif len(old_poly) >= 3:
                poly, source, confidence, key = old_poly, room.get("source") or "kept", "low", None
                warnings.append("房间 %s 所在的地方没被墙围住（可能删了墙或墙没接上），保留原轮廓、置信度标低" % name)
            else:
                warnings.append("新加的房间 %s 落在没被墙围住的地方，没有生成轮廓" % name)
                continue
            if key is not None and key in by_region:
                same = by_region[key]
                if name not in same["name"].split("/"):
                    same["name"] = "%s/%s" % (same["name"], name)
                    same["confidence"] = "medium"
                else:
                    same["confidence"] = "low"
                warnings.append("房间 %s 和 %s（%s）现在在同一片被墙围住的空间里，合成了一间（中间的墙删了或没接上）" % (room.get("id"), same["id"], name))
                continue
        gross = abs(polygon_area(poly)) / 1e6
        cuts = room_column_cuts(poly, columns) if columns else []
        cut_area = sum(abs(polygon_area(piece)) for piece, _ in cuts) / 1e6
        net_area = round(gross - cut_area, 2)
        rtype = room.get("type")
        if not rtype:
            if plan_core.VOID_ROOM_RE.search(name):
                rtype = "void"
            elif plan_core.STAIR_ROOM_RE.search(name):
                rtype = "stair"
            else:
                rtype = "room"
        elif rtype == "room" and plan_core.VOID_ROOM_RE.search(name) and not room.get("manual"):
            rtype = "void"
        is_void = rtype == "void"
        item = {
            "id": room.get("id"),
            "name": name,
            "type": rtype,
            "polygon": [rp(p) for p in poly],
            "area_m2": 0.0 if is_void else net_area,
            "source": source,
            "confidence": confidence,
            "seed": rp(interior_point(poly) if source == "manual" else (room.get("seed") or interior_point(poly))),
        }
        if is_void:
            item["void_area_m2"] = net_area
        for flag in ("manual", "manual_polygon"):
            if room.get(flag):
                item[flag] = True
        if room.get("label_area_m2") is not None:
            item["label_area_m2"] = room["label_area_m2"]
        if cuts:
            item["gross_area_m2"] = round(gross, 2)
            item["column_cuts"] = [{"polygon": [rp(p) for p in piece], "exposed_mm": r(exposed)} for piece, exposed in cuts]
        scuts = stair_cuts_for_room(poly, stairs)
        if scuts:
            item["stair_cuts"] = [{"stair": c["stair"], "polygon": [rp(p) for p in c["polygon"]]} for c in scuts]
        old_area = room.get("area_m2")
        if old_area and source != "manual" and abs(item["area_m2"] - float(old_area)) > max(1.0, float(old_area) * 0.2):
            warnings.append("房间 %s 面积 %s → %s㎡ 变化较大，确认是不是新加的墙把它分开了、另一半没有房间名" % (name, old_area, item["area_m2"]))
        if key is not None:
            by_region[key] = item
        out.append(item)
    return out


# ---------------------------------------------------------------------------
# 修订记录
# ---------------------------------------------------------------------------


def _moved(a, b, tol=1.0):
    return a is None or b is None or math.dist(_pt(a), _pt(b)) > tol


def diff_plans(base, edited):
    """人在编辑框里做了什么（按 id 对比审核前后）：返回 [{kind, id, action, detail}]。"""
    out = []

    def index(plan, key):
        return {str(x.get("id")): x for x in plan.get(key) or []}

    def add(kind, iid, action, detail=""):
        out.append({"kind": kind, "id": iid, "action": action, "detail": detail})

    b, e = index(base, "walls"), index(edited, "walls")
    for iid in e.keys() - b.keys():
        w = e[iid]
        add("wall", iid, "added", "墙厚 %s，长 %s" % (r(float(w["thickness"])), r(math.dist(_pt(w["start"]), _pt(w["end"])))))
    for iid in b.keys() - e.keys():
        add("wall", iid, "removed")
    for iid in b.keys() & e.keys():
        x, y = b[iid], e[iid]
        parts = []
        if _moved(x.get("start"), y.get("start")) or _moved(x.get("end"), y.get("end")):
            parts.append("位置 / 长度")
        if abs(float(x.get("thickness", 0)) - float(y.get("thickness", 0))) > 0.5:
            parts.append("墙厚 %s → %s" % (r(float(x["thickness"])), r(float(y["thickness"]))))
        if x.get("height") is not None and y.get("height") is not None and abs(float(x["height"]) - float(y["height"])) > 0.5:
            parts.append("高度 %s → %s mm" % (r(float(x["height"])), r(float(y["height"]))))
        if parts:
            add("wall", iid, "changed", "，".join(parts))

    b, e = index(base, "openings"), index(edited, "openings")
    names = {"door": "门", "window": "窗", "passage": "过道"}
    for iid in e.keys() - b.keys():
        o = e[iid]
        add("opening", iid, "added", "%s 宽 %s，在墙 %s" % (names.get(o.get("type"), o.get("type")), r(float(o.get("width", 0))), o.get("wall")))
    for iid in b.keys() - e.keys():
        add("opening", iid, "removed")
    for iid in b.keys() & e.keys():
        x, y = b[iid], e[iid]
        parts = []
        if x.get("type") != y.get("type"):
            parts.append("%s → %s" % (names.get(x.get("type"), x.get("type")), names.get(y.get("type"), y.get("type"))))
        for key, label in (("width", "宽"), ("height", "高"), ("sill", "窗台"), ("bay_depth", "飘窗深")):
            if abs(float(x.get(key) or 0) - float(y.get(key) or 0)) > 0.5:
                parts.append("%s %s → %s" % (label, r(float(x.get(key) or 0)), r(float(y.get(key) or 0))))
        if (x.get("window_style") or "") != (y.get("window_style") or ""):
            parts.append("窗式 %s → %s" % (x.get("window_style") or "常规", y.get("window_style") or "常规"))
        if (x.get("style") or "") != (y.get("style") or ""):
            parts.append("门式 %s → %s" % (x.get("style") or "swing", y.get("style") or "swing"))
        if x.get("wall") != y.get("wall") or abs(float(x.get("offset") or 0) - float(y.get("offset") or 0)) > 0.5:
            parts.append("位置")
        if parts:
            add("opening", iid, "changed", "，".join(parts))

    b, e = index(base, "columns"), index(edited, "columns")
    for iid in e.keys() - b.keys():
        add("column", iid, "added", "%s×%s" % (r(float(e[iid]["width"])), r(float(e[iid]["depth"]))))
    for iid in b.keys() - e.keys():
        add("column", iid, "removed")
    for iid in b.keys() & e.keys():
        x, y = b[iid], e[iid]
        parts = []
        if _moved(x.get("center"), y.get("center")):
            parts.append("位置")
        if abs(float(x["width"]) - float(y["width"])) > 0.5 or abs(float(x["depth"]) - float(y["depth"])) > 0.5:
            parts.append("截面 %s×%s → %s×%s" % (r(float(x["width"])), r(float(x["depth"])), r(float(y["width"])), r(float(y["depth"]))))
        if x.get("height") is not None and y.get("height") is not None and abs(float(x["height"]) - float(y["height"])) > 0.5:
            parts.append("高度 %s → %s mm" % (r(float(x["height"])), r(float(y["height"]))))
        if parts:
            add("column", iid, "changed", "，".join(parts))

    b, e = index(base, "rooms"), index(edited, "rooms")
    for iid in e.keys() - b.keys():
        add("room", iid, "added", e[iid].get("name") or "")
    for iid in b.keys() - e.keys():
        add("room", iid, "removed", b[iid].get("name") or "")
    for iid in b.keys() & e.keys():
        x, y = b[iid], e[iid]
        parts = []
        if (x.get("name") or "") != (y.get("name") or ""):
            parts.append("改名 %s → %s" % (x.get("name"), y.get("name")))
        if (x.get("type") or "room") != (y.get("type") or "room"):
            parts.append("类型 %s → %s" % (x.get("type") or "room", y.get("type") or "room"))
        if y.get("manual_polygon") and [list(map(float, p)) for p in x.get("polygon") or []] != [list(map(float, p)) for p in y.get("polygon") or []]:
            parts.append("轮廓")
        if parts:
            add("room", iid, "changed", "，".join(parts))

    b, e = index(base, "stairs"), index(edited, "stairs")
    for iid in b.keys() - e.keys():
        add("stair", iid, "removed")
    for iid in e.keys() - b.keys():
        add("stair", iid, "added")
    for iid in b.keys() & e.keys():
        x, y = b[iid], e[iid]
        parts = []
        if x.get("type") != y.get("type"):
            parts.append("%s → %s" % ("双跑" if x.get("type") == "double" else "直跑", "双跑" if y.get("type") == "double" else "直跑"))
        if (x.get("direction") or 1) != (y.get("direction") or 1):
            parts.append("上楼方向反过来")
        if parts:
            add("stair", iid, "changed", "，".join(parts))

    b, e = index(base, "railings"), index(edited, "railings")
    for iid in b.keys() - e.keys():
        add("railing", iid, "removed")
    for iid in e.keys() - b.keys():
        add("railing", iid, "added")
    for iid in b.keys() & e.keys():
        x, y = b[iid], e[iid]
        parts = []
        if (x.get("style") or "picket") != (y.get("style") or "picket"):
            parts.append("样式 %s → %s" % (x.get("style") or "picket", y.get("style") or "picket"))
        if abs(float(x.get("height") or 0) - float(y.get("height") or 0)) > 0.5:
            parts.append("高 %s → %s" % (r(float(x.get("height") or 0)), r(float(y.get("height") or 0))))
        if parts:
            add("railing", iid, "changed", "，".join(parts))

    def same_poly(p, q):
        if p is None or q is None:
            return p is None and q is None
        if len(p) != len(q):
            return False
        return all(math.dist(_pt(a), _pt(b)) <= 1.0 for a, b in zip(p, q))

    forms = {"hip": "四坡", "gable": "双坡", "shed": "单坡"}
    b, e = index(base, "roofs"), index(edited, "roofs")
    for iid in e.keys() - b.keys():
        add("roof", iid, "added", e[iid].get("name") or "")
    for iid in b.keys() - e.keys():
        add("roof", iid, "removed", b[iid].get("name") or "")
    for iid in b.keys() & e.keys():
        x, y = b[iid], e[iid]
        parts = []
        if not same_poly(x.get("outline"), y.get("outline")):
            parts.append("檐口轮廓")
        if not same_poly(x.get("ridge"), y.get("ridge")):
            parts.append("屋脊")
        if (x.get("form") or "hip") != (y.get("form") or "hip"):
            parts.append("%s → %s" % (forms.get(x.get("form") or "hip"), forms.get(y.get("form") or "hip")))
        for key, label, unit in (("pitch", "坡度", "°"), ("overhang", "挑檐", "")):
            old, new = float(x.get(key) or 0), float(y.get(key) or 0)
            if abs(old - new) > 0.5:
                parts.append("%s %s → %s%s" % (label, r(old), r(new), unit))
        if parts:
            add("roof", iid, "changed", "，".join(parts))

    # 室外场地：台阶 / 坡道 / 雨篷 / 壁柱分开记，id 前缀 ST / RP / CP / TR
    b_site, e_site = base.get("site") or {}, edited.get("site") or {}
    for key, kind, label in (("steps", "site_step", "室外台阶"), ("ramps", "site_ramp", "坡道"), ("canopies", "site_canopy", "雨篷"), ("trims", "site_trim", "壁柱")):
        b = {str(x.get("id")): x for x in b_site.get(key) or []}
        e = {str(x.get("id")): x for x in e_site.get(key) or []}
        for iid in e.keys() - b.keys():
            add(kind, iid, "added", label)
        for iid in b.keys() - e.keys():
            add(kind, iid, "removed", label)
        for iid in b.keys() & e.keys():
            x, y = b[iid], e[iid]
            parts = []
            if x.get("kind") != y.get("kind"):
                parts.append("形式")
            if not same_poly(x.get("box") or x.get("points") or x.get("polygon"), y.get("box") or y.get("points") or y.get("polygon")):
                parts.append("位置")
            for field, field_label in (("count", "级数"), ("z_top", "顶标高"), ("z_bottom", "底标高"), ("z_start", "起点标高"), ("z_end", "终点标高"), ("width", "宽"), ("z", "标高"), ("z0", "底标高"), ("z1", "顶标高")):
                if x.get(field) is None and y.get(field) is None:
                    continue
                old, new = float(x.get(field) or 0), float(y.get(field) or 0)
                if abs(old - new) > 0.5:
                    parts.append("%s %s → %s" % (field_label, r(old), r(new)))
            if parts:
                add(kind, iid, "changed", "，".join(parts))

    # 层高：审核框能改，改了全楼都跟着变
    old_h = float((base.get("storey") or {}).get("height") or 0)
    new_h = float((edited.get("storey") or {}).get("height") or 0)
    if abs(old_h - new_h) > 0.5:
        add("storey", "全楼", "changed", "层高 %s → %s mm" % (r(old_h), r(new_h)))
    return out


KIND_LABEL = {
    "wall": "墙",
    "opening": "门窗",
    "column": "柱",
    "room": "房间",
    "stair": "楼梯",
    "railing": "栏杆",
    "roof": "屋顶",
    "site_step": "室外台阶",
    "site_ramp": "坡道",
    "site_canopy": "雨篷",
    "site_trim": "壁柱",
    "storey": "层高",
}
ACTION_LABEL = {"added": "新增", "removed": "删除", "changed": "修改"}


def describe(revisions):
    return ["%s%s %s%s" % (ACTION_LABEL[x["action"]], KIND_LABEL.get(x["kind"], x["kind"]), x["id"], ("：" + x["detail"]) if x["detail"] else "") for x in revisions]


def mark_manual(revised, revisions):
    """修订记录里出现过的构件打上 manual 标记（编辑框没标到的也补上）。"""
    keys = {"wall": "walls", "opening": "openings", "column": "columns", "room": "rooms", "stair": "stairs", "railing": "railings", "roof": "roofs"}
    touched = {(x["kind"], x["id"]) for x in revisions if x["action"] != "removed"}
    for kind, key in keys.items():
        for item in revised.get(key) or []:
            if (kind, str(item.get("id"))) in touched:
                item["manual"] = True
    # 室外场地构件挂在 site 下面，按各自的 key 打标
    site = revised.get("site") or {}
    for kind, key in (("site_step", "steps"), ("site_ramp", "ramps"), ("site_canopy", "canopies"), ("site_trim", "trims")):
        for item in site.get(key) or []:
            if (kind, str(item.get("id"))) in touched:
                item["manual"] = True


def side_effects(base, revised):
    """连带变化：没被人直接改、但因为墙改了而变了的房间面积，以及房间数、门窗数。"""
    out = []
    old = {str(x.get("id")): x for x in base.get("rooms") or []}
    for room in revised.get("rooms") or []:
        prev = old.get(str(room.get("id")))
        if prev and abs(float(prev.get("area_m2") or 0) - float(room["area_m2"])) >= 0.5:
            out.append("房间 %s 面积 %s → %s㎡" % (room["name"], prev.get("area_m2"), room["area_m2"]))
    bs, rs = base.get("summary") or {}, revised.get("summary") or {}
    for key, label in (("rooms", "房间"), ("doors", "门"), ("windows", "窗"), ("room_area_m2", "房间合计面积")):
        if bs.get(key) != rs.get(key):
            out.append("%s %s → %s" % (label, bs.get(key), rs.get(key)))
    return out


# ---------------------------------------------------------------------------
# 入口
# ---------------------------------------------------------------------------


def revise(base, edited, options=None):
    """对外入口：返回 (revised_plan, report)。"""
    normalize_ids(edited, base)
    _inherit_missing_fields(edited, base)
    revisions = diff_plans(base, edited)
    # 先比较本次原始输入和用户编辑稿，按用户真正改过的字段标注来源，再重建：
    # 明确输入且超出净高的窗高保留请求值并阻断交付；只改窗台导致的自动裁短不把窗高标成人工值。
    base_openings = {str(opening.get("id")): opening for opening in base.get("openings") or []}
    edited_openings = {str(opening.get("id")): opening for opening in edited.get("openings") or []}
    explicit_height_ids, explicit_sill_ids = set(), set()
    for oid, edited_opening in edited_openings.items():
        previous = base_openings.get(oid)
        if previous is None:
            explicit_height_ids.add(oid)
            explicit_sill_ids.add(oid)
            continue
        edited_height = edited_opening.get("height")
        if edited_height is not None and abs(float(edited_height) - float(previous.get("height") or 0)) > 0.5:
            explicit_height_ids.add(oid)
        edited_sill = edited_opening.get("sill")
        if edited_sill is not None and abs(float(edited_sill) - float(previous.get("sill") or 0)) > 0.5:
            explicit_sill_ids.add(oid)
    base_walls = {str(wall.get("id")): wall for wall in base.get("walls") or [] if isinstance(wall, dict)}
    explicit_wall_ids = set()
    auto_height_wall_ids = set()
    switched_to_storey_wall_ids = set()
    for wid, edited_wall in {str(wall.get("id")): wall for wall in edited.get("walls") or [] if isinstance(wall, dict)}.items():
        previous_wall = base_walls.get(wid)
        edited_height = edited_wall.get("height")
        if previous_wall is None:
            source = str(edited_wall.get("height_source") or "").strip().lower()
            if edited_height is None:
                auto_height_wall_ids.add(wid)
            elif source not in plan_storey.COLUMN_STOREY_SOURCES:
                explicit_wall_ids.add(wid)
            continue
        previous_source = str(previous_wall.get("height_source") or "").strip().lower()
        edited_source = str(edited_wall.get("height_source") or "").strip().lower()
        if edited_source in plan_storey.COLUMN_STOREY_SOURCES and previous_source not in plan_storey.COLUMN_STOREY_SOURCES:
            # 显式把人工/未知来源重置为跟随层高：不再当作人工改高锁回 user
            switched_to_storey_wall_ids.add(wid)
            continue
        if edited_height is not None and abs(float(edited_height) - float(previous_wall.get("height") or 0)) > 0.5:
            explicit_wall_ids.add(wid)
    base_columns = {str(column.get("id")): column for column in base.get("columns") or [] if isinstance(column, dict)}
    explicit_column_ids = set()
    auto_height_column_ids = set()
    switched_to_storey_column_ids = set()
    for cid, edited_column in {str(column.get("id")): column for column in edited.get("columns") or [] if isinstance(column, dict)}.items():
        previous_column = base_columns.get(cid)
        edited_height = edited_column.get("height")
        if previous_column is None:
            source = str(edited_column.get("height_source") or "").strip().lower()
            if edited_height is None:
                auto_height_column_ids.add(cid)
            elif source not in plan_storey.COLUMN_STOREY_SOURCES:
                explicit_column_ids.add(cid)
            continue
        previous_source = str(previous_column.get("height_source") or "").strip().lower()
        edited_source = str(edited_column.get("height_source") or "").strip().lower()
        if edited_source in plan_storey.COLUMN_STOREY_SOURCES and previous_source not in plan_storey.COLUMN_STOREY_SOURCES:
            # 显式把人工/未知来源重置为跟随层高：不再当作人工改高锁回 user
            switched_to_storey_column_ids.add(cid)
            continue
        if edited_height is not None and abs(float(edited_height) - float(previous_column.get("height") or 0)) > 0.5:
            explicit_column_ids.add(cid)
    revised, warnings = rebuild_plan(
        edited, options, explicit_height_ids,
        base=base, explicit_wall_ids=explicit_wall_ids, explicit_column_ids=explicit_column_ids,
        auto_height_column_ids=auto_height_column_ids,
    )
    # 重建可能按层高裁短洞口或按墙长截短洞口：这些几何变化也必须进入修订记录
    for opening in revised.get("openings") or []:
        before_rebuild = edited_openings.get(str(opening.get("id")))
        if before_rebuild is None:
            continue
        parts = []
        for key, label in (("height", "高"), ("sill", "窗台"), ("width", "宽")):
            old_val, new_val = float(before_rebuild.get(key) or 0), float(opening.get(key) or 0)
            if abs(old_val - new_val) > 0.5:
                parts.append("%s %s → %s" % (label, r(old_val), r(new_val)))
        if abs(float(before_rebuild.get("offset") or 0) - float(opening.get("offset") or 0)) > 0.5:
            parts.append("位置")
        if parts:
            revisions.append({"kind": "opening", "id": str(opening.get("id")), "action": "changed", "detail": "重建：" + "，".join(parts)})
    # 只按本次用户实际改过的字段写来源；旧数据用修订记录把 manual 迁移成字段来源
    for opening in revised.get("openings") or []:
        oid = str(opening.get("id"))
        previous = base_openings.get(oid)
        if previous is None:
            opening.setdefault("height_source", "user")
            opening.setdefault("sill_source", "user")
            continue
        if oid in explicit_height_ids:
            opening["height_source"] = "user"
        if oid in explicit_sill_ids:
            opening["sill_source"] = "user"
        legacy = dict(opening, manual=bool(opening.get("manual") or previous.get("manual")))
        height_protected, sill_protected = plan_storey.opening_protection(legacy, base)
        if height_protected and not opening.get("height_source"):
            opening["height_source"] = "user"
        if sill_protected and not opening.get("sill_source"):
            opening["sill_source"] = "user"
    mark_manual(revised, revisions)
    # 人工改过高度的墙与明确指定高度的新增墙标为人工来源；未填高度自动补高的新增墙跟随层高
    for wall in revised.get("walls") or []:
        wid = str(wall.get("id"))
        if wid in auto_height_wall_ids or wid in switched_to_storey_wall_ids:
            wall["height_source"] = "storey"
        elif wid in explicit_wall_ids:
            wall["height_source"] = "user"
        elif wid not in base_walls:
            source = str(wall.get("height_source") or "").strip().lower()
            wall["height_source"] = "storey" if source in plan_storey.COLUMN_STOREY_SOURCES else "user"
    # 人工改高或明确指定高度的新增柱标为人工；只放置位置/截面、自动补高的新增柱跟随层高；
    # 新增柱自带 storey 等跟随来源时保留跟随，不强行改成人工来源
    for column in revised.get("columns") or []:
        cid = str(column.get("id"))
        if cid in auto_height_column_ids or cid in switched_to_storey_column_ids:
            column["height_source"] = "storey"
        elif cid in explicit_column_ids:
            column["height_source"] = "user"
        elif cid not in base_columns:
            source = str(column.get("height_source") or "").strip().lower()
            column["height_source"] = "storey" if source in plan_storey.COLUMN_STOREY_SOURCES else "user"
    effects = side_effects(base, revised)
    issue_marks = review_issue_marks(edited)
    revised["storey"] = dict(
        revised.get("storey") or {},
        height_status="confirmed",
        height_source="explicit" if (revised.get("storey") or {}).get("height_source") in (None, "", "default")
        else (revised.get("storey") or {}).get("height_source"),
    )
    revised["review"] = {
        "status": "confirmed",
        "revisions": describe(revisions),
        "count": len(revisions),
        "base_summary": {k: (base.get("summary") or {}).get(k) for k in ("walls", "doors", "windows", "rooms", "room_area_m2")},
        **({"issues": issue_marks} if issue_marks else {}),
    }
    report = {
        "schema": REVIEW_SCHEMA,
        "revisions": revisions,
        "text": describe(revisions),
        "side_effects": effects,
        "warnings": warnings,
        "summary": revised["summary"],
    }
    return revised, report


def main():
    parser = argparse.ArgumentParser(description="合入人工审核后的 plan.json")
    parser.add_argument("--plan", required=True, help="审核前的 plan.json")
    parser.add_argument("--edited", required=True, help="编辑框交回的 plan.json")
    parser.add_argument("--out", help="输出路径，默认覆盖 --plan")
    args = parser.parse_args()
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass

    plan_path = Path(args.plan)
    base = json.loads(plan_path.read_text(encoding="utf-8"))
    edited = json.loads(Path(args.edited).read_text(encoding="utf-8"))
    for doc, label in ((base, "--plan"), (edited, "--edited")):
        if not str(doc.get("schema", "")).startswith("design-agent/plan@"):
            sys.exit("ERROR: %s 不是单层 plan.json（schema=%s）" % (label, doc.get("schema")))
    try:
        revised, report = revise(base, edited)
    except ValueError as error:
        sys.exit("ERROR: %s" % error)

    out = Path(args.out) if args.out else plan_path
    stem = out.name.replace(".plan.json", "").replace(".json", "")
    if out.resolve() == plan_path.resolve() and (base.get("review") or {}).get("status") != "confirmed":
        backup = out.with_name(stem + ".auto.plan.json")
        if not backup.exists():
            shutil.copyfile(plan_path, backup)
            report["auto_backup"] = str(backup.resolve())
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(revised, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    report_path = out.with_name(stem + ".revise.json")
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    s = revised["summary"]
    print("# 合入审核修改：%s" % out.name)
    print("- 已写入 %s（修订记录 %s）" % (out.resolve(), report_path.name))
    if report.get("auto_backup"):
        print("- 自动识别结果备份在 %s" % report["auto_backup"])
    print("- 人工修改 %d 处" % len(report["revisions"]))
    for line in report["text"]:
        print("  - %s" % line)
    if report["side_effects"]:
        print("- 连带变化：" + "；".join(report["side_effects"]))
    print("- 现在：墙 %s、门 %s、窗 %s、柱 %s、楼梯 %s，房间 %s 个 %s㎡" % (s["walls"], s["doors"], s["windows"], s["columns"], s["stairs"], s["rooms"], s["room_area_m2"]))
    for w in report["warnings"]:
        print("- 警告：%s" % w)


if __name__ == "__main__":
    main()
