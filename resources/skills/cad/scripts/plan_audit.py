#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""平面综合审查（plan_audit.py）：几何自相矛盾、尺寸常规、无障碍与多层联合检查。

用法：
  python plan_audit.py --plan xxx.plan.json
  python plan_audit.py --building xxx.building.json          # 逐层 + 多层联合检查
  python plan_audit.py --plan xxx.plan.json --rules 自定义规则.json --out 报告.md

- 几何类（门窗重叠、门窗超出墙长、柱压洞口、墙端头没接上）是图纸自相矛盾，直接判「不满足 / 需注意」。
- 尺寸类（走道净宽、楼梯踏步、坡道坡度）默认按设计常规给「需注意」，clause 留空：
  这些限值随建筑类型和地方标准不同，正式结论前要用 retrieve_regulation_chunks 检索现行条文核对，
  不要拿常规值冒充规范条文。
- 多层联合：上下层柱/墙对位、楼梯洞口衔接、管井对位。各层先按轴网对齐；没有轴网时按外包框，
  会先给一条「多层对齐」提示，结论仅供参考。
- 输出 <图名>.audit.json（与 plan_codecheck 同一套 findings 结构，网页 / PPT / 审图面板可直接读）和同名 .md。
- 退出码：0 = 没有不满足项；1 = 有不满足项。
"""
import argparse
import copy
import json
import math
import re
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import plan_building as pb  # noqa: E402
import plan_geom as pg  # noqa: E402

SCHEMA = "design-agent/plan-audit@1"
CLAUSE_RE = re.compile(r"^\s*(.*?)\s*第\s*([0-9]+(?:\.[0-9]+)*)\s*条")


def clause_ref(text):
    """把「GB 55038-2025 第 4.1.14 条」拆成标准号 + 条号。"""
    m = CLAUSE_RE.match(text or "")
    if not m:
        return None
    standard = m.group(1).strip()
    return {"standard": standard, "article": m.group(2)} if standard else None


def previous_review(json_path):
    """重跑时保留上一次写进结果 JSON 的 review.issues（整改记录），避免一跑就清空。"""
    try:
        old = json.loads(Path(json_path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    review = old.get("review")
    return review if isinstance(review, dict) else None


# ---------------------------------------------------------------------------
# 几何小工具
# ---------------------------------------------------------------------------


def _rect(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def _wall_point(wall, u, v):
    (sx, sy), d, n, _length = pg.wall_frame(wall)
    return (sx + d[0] * u + n[0] * v, sy + d[1] * u + n[1] * v)


def _opening_rect(wall, opening):
    half = float(wall.get("thickness") or 0) / 2.0
    u0 = float(opening.get("offset") or 0)
    u1 = u0 + float(opening.get("width") or 0)
    return [_wall_point(wall, u0, -half), _wall_point(wall, u1, -half), _wall_point(wall, u1, half), _wall_point(wall, u0, half)]


def _column_rect(column):
    cx, cy = column["center"]
    hw = float(column.get("width") or 0) / 2.0
    hd = float(column.get("depth") or 0) / 2.0
    return _rect(cx - hw, cy - hd, cx + hw, cy + hd)


def _clip_polygon(subject, clip):
    """Sutherland–Hodgman：两个凸多边形求交（本脚本里的矩形都是凸的）。"""
    output = list(subject)

    def inside(p, a, b):
        return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= -1e-9

    def intersect(p1, p2, a, b):
        x1, y1 = p1
        x2, y2 = p2
        x3, y3 = a
        x4, y4 = b
        den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4)
        if abs(den) < 1e-12:
            return p2
        t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den
        return (x1 + t * (x2 - x1), y1 + t * (y2 - y1))

    for i in range(len(clip)):
        a, b = clip[i], clip[(i + 1) % len(clip)]
        source = output
        output = []
        if not source:
            break
        s = source[-1]
        for e in source:
            if inside(e, a, b):
                if not inside(s, a, b):
                    output.append(intersect(s, e, a, b))
                output.append(e)
            elif inside(s, a, b):
                output.append(intersect(s, e, a, b))
            s = e
    return output


def _clip_area(a, b):
    clipped = _clip_polygon(a, b)
    return pg.polygon_area(clipped) if len(clipped) >= 3 else 0.0


def _dist_point_segment(p, a, b):
    ax, ay = a
    bx, by = b
    dx, dy = bx - ax, by - ay
    length2 = dx * dx + dy * dy
    if length2 <= 0:
        return math.dist(p, a)
    t = max(0.0, min(1.0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / length2))
    return math.hypot(p[0] - (ax + t * dx), p[1] - (ay + t * dy))


def _on_wall(point, wall):
    """点落在墙的厚度范围内（端头已经接上，不算断开）。"""
    tol = float(wall.get("thickness") or 0) / 2.0 + 5.0
    return _dist_point_segment(point, wall["start"], wall["end"]) <= tol


def _bbox(poly):
    xs = [p[0] for p in poly]
    ys = [p[1] for p in poly]
    return min(xs), min(ys), max(xs), max(ys)


def _bbox_overlap_ratio(a, b):
    ax0, ay0, ax1, ay1 = _bbox(a)
    bx0, by0, bx1, by1 = _bbox(b)
    dx = min(ax1, bx1) - max(ax0, bx0)
    dy = min(ay1, by1) - max(ay0, by0)
    if dx <= 0 or dy <= 0:
        return 0.0
    inter = dx * dy
    smaller = min((ax1 - ax0) * (ay1 - ay0), (bx1 - bx0) * (by1 - by0))
    return inter / smaller if smaller > 0 else 0.0


def _centroid(poly):
    return (sum(p[0] for p in poly) / len(poly), sum(p[1] for p in poly) / len(poly))


# ---------------------------------------------------------------------------
# 逐层检查
# ---------------------------------------------------------------------------


def _finding(status, category, item, location, xy, detail, *, level="should", requirement="", clause="", target=None, floor=None):
    return {
        "status": status,
        "category": category,
        "item": item,
        "location": location,
        "xy": [round(xy[0]), round(xy[1])] if xy else None,
        "detail": detail,
        "clause": clause,
        "clause_ref": clause_ref(clause),
        "requirement": requirement,
        "level": level,
        "target": target,
        **({"floor": floor} if floor is not None else {}),
    }


def check_openings(plan, rules, floor=None):
    findings = []
    tol = float((rules.get("opening") or {}).get("overlap_tol_mm", 1.0))
    walls = {w["id"]: w for w in plan.get("walls") or []}
    by_wall = {}
    for opening in plan.get("openings") or []:
        wall = walls.get(opening.get("wall"))
        if not wall:
            continue
        by_wall.setdefault(wall["id"], []).append(opening)
        length = pg.wall_frame(wall)[3]
        start = float(opening.get("offset") or 0)
        end = start + float(opening.get("width") or 0)
        if start < -tol or end > length + tol:
            findings.append(
                _finding(
                    "fail",
                    "opening",
                    "洞口超出墙长",
                    f"{opening.get('id')}（墙 {wall['id']}）",
                    pg.opening_center(opening, wall),
                    f"洞口 {start:.0f}–{end:.0f}mm，墙长 {length:.0f}mm",
                    level="must",
                    requirement="门窗洞口必须落在所属墙的范围内",
                    target={"kind": "opening", "id": opening.get("id")},
                    floor=floor,
                )
            )
    for wall_id, openings in by_wall.items():
        wall = walls[wall_id]
        ordered = sorted(openings, key=lambda o: float(o.get("offset") or 0))
        for left, right in zip(ordered, ordered[1:]):
            left_end = float(left.get("offset") or 0) + float(left.get("width") or 0)
            overlap = left_end - float(right.get("offset") or 0)
            if overlap > tol:
                findings.append(
                    _finding(
                        "fail",
                        "opening",
                        "门窗重叠",
                        f"{left.get('id')} / {right.get('id')}（墙 {wall_id}）",
                        pg.opening_center(right, wall),
                        f"两个洞口重叠 {overlap:.0f}mm，同一段墙上不能同时开两个洞",
                        level="must",
                        requirement="同一段墙上两个门窗洞口不能重叠",
                        target={"kind": "opening", "id": right.get("id")},
                        floor=floor,
                    )
                )
    return findings


def check_columns_vs_openings(plan, rules, floor=None):
    findings = []
    min_area = float((rules.get("geometry") or {}).get("column_opening_min_mm2", 100.0))
    walls = {w["id"]: w for w in plan.get("walls") or []}
    for column in plan.get("columns") or []:
        if not column.get("center"):
            continue
        crect = _column_rect(column)
        for opening in plan.get("openings") or []:
            wall = walls.get(opening.get("wall"))
            if not wall:
                continue
            area = _clip_area(crect, _opening_rect(wall, opening))
            if area > min_area:
                findings.append(
                    _finding(
                        "fail",
                        "geometry",
                        "柱压门窗洞口",
                        f"{column.get('id')} / {opening.get('id')}",
                        pg.opening_center(opening, wall),
                        f"柱与洞口重叠 {area / 1e6:.2f}㎡，门窗会被柱截断",
                        level="must",
                        requirement="柱不能侵入门窗洞口",
                        target={"kind": "column", "id": column.get("id")},
                        floor=floor,
                    )
                )
    return findings


def check_wall_gaps(plan, rules, floor=None):
    findings = []
    cfg = rules.get("geometry") or {}
    min_gap = float(cfg.get("min_gap_mm", 5.0))
    max_gap = float(cfg.get("wall_gap_mm", 300.0))
    walls = plan.get("walls") or []
    for index, a in enumerate(walls):
        for b in walls[index + 1 :]:
            pair = None
            for pa in (a["start"], a["end"]):
                if _on_wall(pa, b):
                    continue
                for pb in (b["start"], b["end"]):
                    if _on_wall(pb, a):
                        continue
                    gap = math.dist(pa, pb)
                    if min_gap < gap <= max_gap:
                        pair = (pa, pb, gap)
                        break
                if pair:
                    break
            if not pair:
                continue
            pa, pb, gap = pair
            findings.append(
                _finding(
                    "warn",
                    "geometry",
                    "墙体断开",
                    f"{a.get('id')} / {b.get('id')}",
                    ((pa[0] + pb[0]) / 2.0, (pa[1] + pb[1]) / 2.0),
                    f"两端头相距 {gap:.0f}mm，可能没接上（墙没闭合会漏算面积、门窗挂错墙）",
                    requirement="墙与墙交接处应连接闭合",
                    target={"kind": "wall", "id": a.get("id")},
                    floor=floor,
                )
            )
    return findings


def check_corridors(plan, rules, floor=None):
    findings = []
    cfg = rules.get("circulation") or {}
    min_width = float(cfg.get("corridor_min_mm", 1200.0))
    names = cfg.get("corridor_names") or ["走廊", "走道", "过道", "内走道", "连廊"]
    for room in plan.get("rooms") or []:
        name = room.get("name") or ""
        if not any(key in name for key in names):
            continue
        polygon = room.get("polygon") or []
        if len(polygon) < 3:
            continue
        width = pg.min_side(polygon)
        if width and width < min_width:
            findings.append(
                _finding(
                    "warn",
                    "circulation",
                    "走道净宽",
                    name,
                    _centroid(polygon),
                    f"最小净宽约 {width:.0f}mm，常规要求 ≥{min_width:.0f}mm",
                    requirement=f"走道净宽按设计常规不小于 {min_width:.0f}mm；不同建筑类型和地方标准的限值不同，正式结论前检索现行条文核对",
                    target={"kind": "room", "id": room.get("id")},
                    floor=floor,
                )
            )
    return findings


def check_stairs(plan, rules, floor=None):
    findings = []
    cfg = rules.get("stair") or {}
    max_riser = float(cfg.get("max_riser_mm", 175.0))
    min_tread = float(cfg.get("min_tread_mm", 260.0))
    for stair in plan.get("stairs") or []:
        riser = stair.get("riser_height")
        tread = stair.get("tread")
        anchor = stair.get("hole") or stair.get("box")
        center = _centroid(anchor) if anchor else None
        if isinstance(riser, (int, float)) and riser > max_riser:
            findings.append(
                _finding(
                    "warn",
                    "stair",
                    "楼梯踏步高度",
                    f"{stair.get('id')}",
                    center,
                    f"踏步高 {riser:.0f}mm，常规要求 ≤{max_riser:.0f}mm（{stair.get('risers')} 级）",
                    requirement=f"踏步高度按设计常规不大于 {max_riser:.0f}mm；住宅、学校等类型的限值不同，正式结论前检索现行条文核对",
                    target={"kind": "stair", "id": stair.get("id")},
                    floor=floor,
                )
            )
        if isinstance(tread, (int, float)) and tread < min_tread:
            findings.append(
                _finding(
                    "warn",
                    "stair",
                    "楼梯踏步宽度",
                    f"{stair.get('id')}",
                    center,
                    f"踏步宽 {tread:.0f}mm，常规要求 ≥{min_tread:.0f}mm",
                    requirement=f"踏步宽度按设计常规不小于 {min_tread:.0f}mm；正式结论前检索现行条文核对",
                    target={"kind": "stair", "id": stair.get("id")},
                    floor=floor,
                )
            )
    return findings


def check_ramps(plan, rules, floor=None):
    findings = []
    max_slope = float((rules.get("accessibility") or {}).get("max_ramp_slope", 1.0 / 12.0))
    for ramp in (plan.get("site") or {}).get("ramps") or []:
        for segment in ramp.get("segments") or []:
            start = segment.get("start")
            end = segment.get("end")
            if not start or not end:
                continue
            length = math.dist(start, end)
            rise = abs(float(segment.get("z1") or 0) - float(segment.get("z0") or 0))
            if length <= 0 or rise <= 0:
                continue
            slope = rise / length
            if slope > max_slope + 1e-9:
                findings.append(
                    _finding(
                        "warn",
                        "accessibility",
                        "无障碍坡道坡度",
                        f"{ramp.get('id')}",
                        ((start[0] + end[0]) / 2.0, (start[1] + end[1]) / 2.0),
                        f"坡度约 1:{length / rise:.1f}（{rise:.0f}/{length:.0f}mm），要求不大于 1:{1 / max_slope:.0f}",
                        requirement="无障碍坡道坡度不应大于 1:12；正式结论前检索现行条文核对",
                        target={"kind": "site-ramp", "id": ramp.get("id")},
                        floor=floor,
                    )
                )
    return findings


def check_plan(plan, rules, floor=None):
    findings = []
    findings += check_openings(plan, rules, floor)
    findings += check_columns_vs_openings(plan, rules, floor)
    findings += check_wall_gaps(plan, rules, floor)
    findings += check_corridors(plan, rules, floor)
    findings += check_stairs(plan, rules, floor)
    findings += check_ramps(plan, rules, floor)
    return findings


# ---------------------------------------------------------------------------
# 多层联合检查
# ---------------------------------------------------------------------------


def _outline_diff(lower, upper):
    """外包框尺寸相对差；缺尺寸时返回 None。"""
    lb = lower.get("plan", {}).get("bounds") or {}
    ub = upper.get("plan", {}).get("bounds") or {}
    lw, ld = float(lb.get("width") or 0), float(lb.get("depth") or 0)
    uw, ud = float(ub.get("width") or 0), float(ub.get("depth") or 0)
    if not (lw and ld and uw and ud):
        return None
    return max(abs(uw - lw) / lw, abs(ud - ld) / ld)


def check_multi_floor(building, rules):
    """上下层柱/墙对位、楼梯洞口衔接、管井对位。坐标换回各层原图坐标再报告。"""
    findings = []
    cfg = rules.get("multi_floor") or {}
    col_tol = float(cfg.get("column_tol_mm", 50.0))
    wall_tol = float(cfg.get("wall_support_tol_mm", 150.0))
    hole_ratio = float(cfg.get("stair_hole_overlap", 0.5))
    shaft_tol = float(cfg.get("shaft_tol_mm", 300.0))
    outline_tol = float(cfg.get("bounds_outline_tol", 0.05))

    floors = [f for f in copy.deepcopy(building.get("floors") or []) if (f.get("plan") or {}).get("walls")]
    if len(floors) < 2:
        return findings
    warnings, floors = pb.align_floors(floors)
    for text in warnings:
        findings.append(
            _finding(
                "warn",
                "multifloor",
                "多层对齐",
                "全套",
                None,
                text,
                requirement="上下层检查要求各层坐标对齐；轴网缺失或对不上时结果仅供参考",
            )
        )

    def offset_of(floor):
        return tuple((floor.get("alignment") or {}).get("offset") or (0.0, 0.0))

    for lower, upper in zip(floors, floors[1:]):
        lo = lower.get("plan") or {}
        up = upper.get("plan") or {}
        upx, upy = offset_of(upper)
        floor_level = upper.get("level")

        methods = {(lower.get("alignment") or {}).get("method"), (upper.get("alignment") or {}).get("method")}
        if "bounds" in methods:
            diff = _outline_diff(lower, upper)
            if diff is not None and diff > outline_tol:
                findings.append(
                    _finding(
                        "warn",
                        "multifloor",
                        "多层对齐",
                        f"第 {floor_level} 层",
                        None,
                        "第 %s 层和第 %s 层没有可用轴网，只能按外包框左下角对齐；两层外轮廓尺寸相差 %.0f%%，逐项对位检查不可靠，已跳过这一对楼层"
                        % (lower.get("level"), floor_level, diff * 100),
                        requirement="上下层检查要求各层坐标对齐；轴网缺失且外轮廓不一致时无法可靠对齐",
                        floor=floor_level,
                    )
                )
                continue

        lower_cols = [(c["center"][0], c["center"][1]) for c in lo.get("columns") or [] if c.get("center")]
        lower_walls = lo.get("walls") or []
        upper_cols = [c for c in up.get("columns") or [] if c.get("center")]
        if upper_cols and not lower_cols:
            findings.append(
                _finding(
                    "warn",
                    "multifloor",
                    "上下层柱对位",
                    f"第 {floor_level} 层",
                    None,
                    f"下一层（第 {lower.get('level')} 层）没有识别到柱，上下层柱对位没法核对",
                    requirement="上下层竖向构件应对位；下层柱缺失时先核对图纸识别结果",
                    floor=floor_level,
                )
            )
        for column in upper_cols:
            cx, cy = column["center"]
            if any(math.dist((cx, cy), other) <= col_tol for other in lower_cols):
                continue
            if any(_dist_point_segment((cx, cy), wall["start"], wall["end"]) <= float(wall.get("thickness") or 0) / 2.0 + wall_tol for wall in lower_walls):
                continue
            findings.append(
                _finding(
                    "warn",
                    "multifloor",
                    "上下层柱不对位",
                    f"第 {floor_level} 层 {column.get('id')}",
                    (cx - upx, cy - upy),
                    f"正下方（第 {lower.get('level')} 层）没有柱或墙，需核对是否落在梁上",
                    requirement="上下层竖向构件应对位；落在梁上的柱需有梁布置依据",
                    target={"kind": "column", "id": column.get("id")},
                    floor=floor_level,
                )
            )

        lower_holes = [s["hole"] for s in lo.get("stairs") or [] if s.get("hole")]
        for stair in up.get("stairs") or []:
            hole = stair.get("hole")
            if not hole:
                continue
            best = max((_bbox_overlap_ratio(hole, other) for other in lower_holes), default=0.0)
            if best < hole_ratio:
                center = _centroid(hole)
                findings.append(
                    _finding(
                        "warn",
                        "multifloor",
                        "上下层楼梯洞口不对齐",
                        f"第 {floor_level} 层 {stair.get('id')}",
                        (center[0] - upx, center[1] - upy),
                        f"与下一层楼梯洞口重合率约 {best * 100:.0f}%，上下层楼梯接不上",
                        requirement="上下层楼梯洞口应上下贯通、位置一致",
                        target={"kind": "stair", "id": stair.get("id")},
                        floor=floor_level,
                    )
                )

        lower_shafts = [(r["id"], _centroid(r["polygon"])) for r in lo.get("rooms") or [] if "井" in (r.get("name") or "") and r.get("polygon")]
        for room in up.get("rooms") or []:
            if "井" not in (room.get("name") or "") or not room.get("polygon"):
                continue
            center = _centroid(room["polygon"])
            nearest = min((math.dist(center, other) for _id, other in lower_shafts), default=None)
            if nearest is not None and nearest <= shaft_tol:
                continue
            reason = "下一层没有对应管井" if nearest is None else f"与下一层管井中心相差 {nearest:.0f}mm"
            findings.append(
                _finding(
                    "warn",
                    "multifloor",
                    "管井上下不对位",
                    f"第 {floor_level} 层 {room.get('name')}",
                    (center[0] - upx, center[1] - upy),
                    f"{reason}，管井应上下贯通",
                    requirement="管道井、风井等竖向井道应上下对位贯通",
                    target={"kind": "room", "id": room.get("id")},
                    floor=floor_level,
                )
            )
    return findings


# ---------------------------------------------------------------------------
# 输出
# ---------------------------------------------------------------------------


def render_markdown(name, rules, findings, building_mode=False):
    fails = [f for f in findings if f["status"] == "fail"]
    warns = [f for f in findings if f["status"] == "warn"]
    lines = [
        f"# 平面综合审查：{name}",
        "",
        f"> 规则：{rules.get('name', '')}" + (f"（规则版本 {rules['version']}）" if rules.get("version") else ""),
        f"> {rules.get('note', '')}",
        "",
        f"共 {len(findings)} 项：❌ 不满足 {len(fails)}，⚠️ 需注意 {len(warns)}。",
        "",
    ]
    if findings:
        header = "| 楼层 | 状态 | 类别 | 项目 | 位置 | 说明 | 依据 |" if building_mode else "| 状态 | 类别 | 项目 | 位置 | 说明 | 依据 |"
        columns = 7 if building_mode else 6
        lines += [header, "|" + "---|" * columns]
        for f in fails + warns:
            row = [
                "❌ 不满足" if f["status"] == "fail" else "⚠️ 需注意",
                f.get("category", ""),
                f.get("item", ""),
                f.get("location", ""),
                f.get("detail", ""),
                (f"{f['clause']}：{f['requirement']}" if f.get("clause") else (f.get("requirement") or "—")),
            ]
            if building_mode:
                row.insert(0, f"第 {f['floor']} 层" if f.get("floor") is not None else "全套")
            lines.append("| " + " | ".join(row) + " |")
        lines.append("")
    lines += [
        "## 未检查的内容",
        "",
        "- 消防疏散距离、安全出口数量、疏散路径连通性、防火分隔需要建筑整体信息，本工具不判断。",
        "- 无障碍只查坡道坡度；轮椅回转空间、无障碍通行宽度未查。",
        "- 门窗开启方向冲突、走道转弯半径未查。",
        "- 尺寸类限值按设计常规给出，正式结论前请用 retrieve_regulation_chunks 检索现行条文核对。",
    ]
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description="平面综合审查：几何 / 尺寸 / 无障碍 / 多层")
    parser.add_argument("--plan", help="单层 plan.json")
    parser.add_argument("--building", help="多层 building.json（逐层 + 多层联合检查）")
    parser.add_argument("--rules", help="规则 JSON，默认同目录 plan_audit_rules.json")
    parser.add_argument("--out", help="报告 .md 路径，默认与输入同目录")
    args = parser.parse_args()
    if bool(args.plan) == bool(args.building):
        parser.error("--plan 和 --building 二选一")
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass

    try:
        rules_path = Path(args.rules) if args.rules else SCRIPT_DIR / "plan_audit_rules.json"
        rules = json.loads(rules_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        sys.exit(f"ERROR: 规则文件读取失败：{error}")

    if args.plan:
        input_path = Path(args.plan)
        plan = json.loads(input_path.read_text(encoding="utf-8"))
        if not plan.get("walls"):
            sys.exit("ERROR: plan.json 里没有墙，无法审查")
        findings = check_plan(plan, rules)
        floors_meta = []
        building_mode = False
    else:
        input_path = Path(args.building)
        building = json.loads(input_path.read_text(encoding="utf-8"))
        floors = building.get("floors") or []
        if not floors:
            sys.exit("ERROR: building.json 里没有楼层，无法审查")
        findings = []
        for floor in floors:
            findings += check_plan(floor.get("plan") or {}, rules, floor.get("level"))
        findings += check_multi_floor(building, rules)
        floors_meta = [{"level": f.get("level"), "name": f.get("name")} for f in floors]
        building_mode = True

    stem = input_path.name.replace(".plan.json", "").replace(".building.json", "").replace(".json", "")
    md_path = Path(args.out) if args.out else input_path.with_name(f"{stem}.audit.md")
    md_path.parent.mkdir(parents=True, exist_ok=True)
    md_path.write_text(render_markdown(input_path.name, rules, findings, building_mode), encoding="utf-8")
    json_path = md_path.with_suffix(".json")
    review = previous_review(json_path)
    json_path.write_text(
        json.dumps(
            {
                "schema": SCHEMA,
                "rules": rules.get("name"),
                "rulesVersion": rules.get("version"),
                "covered": True,
                "judged": True,
                "plan": str(input_path.resolve()) if args.plan else None,
                "building": str(input_path.resolve()) if args.building else None,
                "image": None,
                "floors": floors_meta,
                "findings": findings,
                **({"review": review} if review else {}),
            },
            ensure_ascii=False,
            indent=1,
        ),
        encoding="utf-8",
    )

    fails = [f for f in findings if f["status"] == "fail"]
    warns = [f for f in findings if f["status"] == "warn"]
    print(f"# 平面综合审查：{input_path.name}")
    print(f"- 已写入 {md_path.resolve()}")
    print(f"- 共 {len(findings)} 项：不满足 {len(fails)}，需注意 {len(warns)}")
    for f in fails + warns:
        print(f"- {'❌' if f['status'] == 'fail' else '⚠️'} {f['item']}｜{f.get('location', '')}｜{f['detail']}")
    print("- 说明：几何类为图纸自相矛盾；尺寸类为设计常规，正式结论前请检索现行条文核对。")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
