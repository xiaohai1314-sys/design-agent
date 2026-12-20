#!/usr/bin/env python3
"""按 plan.json 计算装修工程量，可套用单价表生成报价单（Excel，金额用公式，改单价即自动重算）。

用法：
  python plan_quantity.py --plan xxx.plan.json [--prices 单价表.json] [--ceiling-height 2600] [--out 报价.xlsx]

- 不给 --prices 时只输出工程量；单价表格式见 resources/presets/price-table.sample.json（其中数值仅为示例，请换成自己的单价）。
- --out 后缀为 .xlsx 时生成 Excel（房间明细 / 工程量汇总 / 报价单三张表），为 .json 时输出 JSON。
- 默认写到 plan.json 同目录的 <图名>.quote.xlsx；stdout 打印工程量汇总与报价合计。
"""
import argparse
import hashlib
import json
import math
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import plan_core  # noqa: E402
import plan_geom as pg  # noqa: E402
from plan_pricing import amount_sum, billed_quantity, fee_amount, line_amount  # noqa: E402


BASIS_LABELS = {
    "floor_area_dry": ("干区地面面积", "㎡"),
    "floor_area_wet": ("湿区地面面积（厨卫阳台）", "㎡"),
    "floor_area_all": ("全部地面面积", "㎡"),
    "wall_area_dry": ("干区墙面面积（扣门窗洞口）", "㎡"),
    "wall_area_wet": ("湿区墙面面积（扣门窗洞口）", "㎡"),
    "ceiling_area_dry": ("干区顶棚面积", "㎡"),
    "ceiling_area_wet": ("湿区顶棚面积", "㎡"),
    "skirting_length": ("踢脚线长度（干区，扣门洞）", "m"),
    "waterproof_area": ("防水面积（湿区地面 + 卫生间墙面 1.8m 高 / 其他湿区 0.3m 高）", "㎡"),
    "door_swing_count": ("平开门", "樘"),
    "door_sliding_count": ("推拉门", "樘"),
    "window_area": ("窗洞面积", "㎡"),
    "window_count": ("窗", "樘"),
    "wall_volume": ("墙体体积（扣洞口）", "m³"),
    "room_count": ("房间数", "间"),
    "lump_sum": ("项", "项"),
}

CONFIDENCE_LABELS = {"high": "高", "medium": "中", "low": "低"}


def height_info(plan):
    """返回 (层高, 来源, 确认状态)；兼容旧版只在 assumptions 里说明默认层高的平面。"""
    storey = plan.get("storey") or {}
    height = storey.get("height")
    source = storey.get("height_source")
    status = storey.get("height_status")
    if not source:
        legacy_default = any(
            str(note).startswith("层高 ") and "为默认值" in str(note)
            for note in (plan.get("assumptions") or [])
        )
        source = "default" if legacy_default else "plan"
    if status not in ("confirmed", "pending"):
        confirmed = source != "default" or (plan.get("review") or {}).get("status") == "confirmed"
        status = "confirmed" if confirmed else "pending"
    return height, source, status


def _boundary_spans(poly, frames):
    """按墙端点切分房间边界，返回段长、所属墙、沿墙坐标范围和是否需要复核（单位 mm）。"""
    for a, b in zip(poly, poly[1:] + poly[:1]):
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = math.hypot(dx, dy)
        if length == 0:
            continue
        ux, uy = dx / length, dy / length
        breaks = {0.0, length}
        spans = []
        for wall, (origin, direction, _, wall_len) in frames:
            # 房间边界可能沿墙中线，也可能沿内皮。仅投影近似平行的墙。
            slope = ux * direction[0] + uy * direction[1]
            if abs(slope) < 0.9999:
                continue
            x, y = origin[0] - a[0], origin[1] - a[1]
            start = x * ux + y * uy
            end = start + wall_len * slope
            lo, hi = max(0.0, min(start, end)), min(length, max(start, end))
            if hi <= lo:
                continue
            # 在实际覆盖范围内量距，长墙的起点可能远在房间之外。
            mid = ((lo + hi) / 2 - start) / slope
            distance = abs((x + mid * direction[0]) * uy - (y + mid * direction[1]) * ux)
            if distance > float(wall.get("thickness") or 0) / 2 + 60:
                continue
            spans.append((lo, hi, distance, wall, start, slope))
            breaks.update((lo, hi))

        points = sorted(breaks)
        for left, right in zip(points, points[1:]):
            matches = [s for s in spans if s[0] <= left and s[1] >= right]
            if not matches:
                yield right - left, None, 0, 0, True
                continue
            # 重叠时只计最近的一面墙。反向墙的洞口仍以原墙起点为基准。
            _, _, _, wall, start, slope = min(matches, key=lambda s: s[2])
            lo, hi = sorted(((left - start) / slope, (right - start) / slope))
            yield right - left, wall, lo, hi, len(matches) > 1


def _compute_building(building, ceiling_height=None, storey_height=None, height_status=None, height_source=None):
    """按整楼 building.json 逐层汇总工程量，避免把整楼文件当空单层算出 0。"""
    floors = building.get("floors")
    if not isinstance(floors, list) or not floors:
        raise ValueError("整楼文件缺少有效楼层平面（floors 为空）")
    float_keys = (
        "floor_area_dry", "floor_area_wet", "floor_area_all",
        "wall_area_dry", "wall_area_wet", "ceiling_area_dry", "ceiling_area_wet",
        "skirting_length", "waterproof_area", "window_area", "wall_volume",
    )
    int_keys = ("door_swing_count", "door_sliding_count", "window_count", "room_count")
    q = {key: 0.0 for key in float_keys}
    for key in int_keys:
        q[key] = 0
    q["lump_sum"] = 1

    rooms = []
    door_schedule = {}
    window_schedule = {}
    assumptions = []
    floor_summaries = []
    per_floor_heights = {}
    statuses = []
    sources = []
    first_params = None

    active_floors = []
    excluded_levels = []
    for idx, floor in enumerate(floors):
        if isinstance(floor, dict) and floor.get("excluded") is True:
            excluded_levels.append(floor.get("level", idx + 1))
            continue
        active_floors.append((idx, floor))
    if not active_floors:
        raise ValueError("整楼文件没有有效未排除楼层（全部楼层均已标记 excluded）")
    if excluded_levels:
        assumptions.append(
            "以下楼层已标记为排除（excluded=true），不计入本次整楼工程量："
            + "、".join("第 %s 层" % lvl for lvl in excluded_levels)
        )

    distinct_floor_heights = set()
    for _idx, floor in active_floors:
        if isinstance(floor, dict) and isinstance(floor.get("plan"), dict):
            fh = (floor["plan"].get("storey") or {}).get("height")
            if fh is None:
                fh = floor.get("height")
            if fh is not None:
                distinct_floor_heights.add(round(float(fh), 1))
    heterogeneous_heights = len(distinct_floor_heights) > 1

    height_conflicts = []
    missing_contour_by_floor = []

    for idx, floor in active_floors:
        if not isinstance(floor, dict) or not isinstance(floor.get("plan"), dict):
            raise ValueError("整楼文件第 %d 项缺少有效 plan 数据" % (idx + 1))
        level = floor.get("level", idx + 1)
        floor_name = floor.get("name") or ("第 %s 层" % level)
        floor_plan = dict(floor["plan"])
        embed_h = (floor_plan.get("storey") or {}).get("height")
        outer_h = floor.get("height")
        height_conflict = (
            isinstance(embed_h, (int, float))
            and isinstance(outer_h, (int, float))
            and abs(float(embed_h) - float(outer_h)) > 0.5
        )
        if embed_h is None and outer_h is not None:
            floor_plan["storey"] = dict(floor_plan.get("storey") or {}, height=outer_h)
        fl_h, fl_src, fl_status = height_info(floor_plan)
        if height_conflict:
            fl_status = "pending"
            conflict_info = {
                "level": level,
                "name": floor_name,
                "outer_height": int(round(float(outer_h))),
                "embedded_height": int(round(float(embed_h))),
            }
            height_conflicts.append(conflict_info)
            assumptions.append(
                "第 %s 层层高冲突：楼层记录为 %s mm，内嵌平面为 %s mm，待核实"
                % (level, conflict_info["outer_height"], conflict_info["embedded_height"])
            )
        floor_has_confirmed_height = fl_h is not None and fl_status == "confirmed" and fl_src != "default"
        use_override = storey_height is not None and not floor_has_confirmed_height and not (heterogeneous_heights and fl_h is not None)
        res = compute(
            floor_plan,
            ceiling_height=ceiling_height,
            storey_height=storey_height if use_override else None,
            height_status="pending" if height_conflict else (height_status if use_override else None),
            height_source=height_source if use_override else None,
        )
        params = res["parameters"]
        if first_params is None:
            first_params = params
        per_floor_heights[str(level)] = params["storey_height"]
        statuses.append(params["storey_height_status"])
        sources.append(params["storey_height_source"])
        fl_missing_contours = params.get("missing_contour_rooms") or []
        if fl_missing_contours:
            missing_contour_by_floor.append({"level": level, "name": floor_name, "rooms": fl_missing_contours})

        fq = res["quantities"]
        for key in float_keys:
            q[key] = round(q[key] + float(fq.get(key) or 0.0), 2)
        for key in int_keys:
            q[key] += int(fq.get(key) or 0)
        for room in res["rooms"]:
            rooms.append({**room, "level": level, "floor_name": floor_name})
        for key, count in (res.get("door_schedule") or {}).items():
            door_schedule[key] = door_schedule.get(key, 0) + count
        for key, count in (res.get("window_schedule") or {}).items():
            window_schedule[key] = window_schedule.get(key, 0) + count
        for note in res.get("assumptions") or []:
            labeled = ("第 %s 层：%s" % (level, note)) if len(active_floors) > 1 else note
            if labeled not in assumptions:
                assumptions.append(labeled)
        fl_summary = {
            "level": level,
            "name": floor_name,
            "storey_height": params["storey_height"],
            "storey_height_status": params["storey_height_status"],
            "quantities": fq,
        }
        if fl_missing_contours:
            fl_summary["missing_contour_rooms"] = fl_missing_contours
        if height_conflict:
            fl_summary["height_conflict"] = conflict_info
        floor_summaries.append(fl_summary)

    unique_sources = list(dict.fromkeys(sources))
    merged_status = "pending" if any(s == "pending" for s in statuses) else "confirmed"
    merged_source = unique_sources[0] if len(unique_sources) == 1 else "mixed"
    out_params = {
        "storey_height": first_params["storey_height"],
        "storey_height_source": merged_source,
        "storey_height_status": merged_status,
        "plan_storey_height": first_params["plan_storey_height"],
        "floor_count": len(active_floors),
        "per_floor_heights": per_floor_heights,
    }
    if excluded_levels:
        out_params["excluded_levels"] = excluded_levels
    if height_conflicts:
        out_params["height_conflicts"] = height_conflicts
    if missing_contour_by_floor:
        out_params["missing_contour_rooms"] = missing_contour_by_floor
    return {
        "assumptions": assumptions,
        "parameters": out_params,
        "floors": floor_summaries,
        "rooms": rooms,
        "quantities": q,
        "door_schedule": door_schedule,
        "window_schedule": window_schedule,
    }


def compute(plan, ceiling_height=None, storey_height=None, height_status=None, height_source=None):
    if isinstance(plan, dict) and str(plan.get("schema") or "").startswith("design-agent/building@"):
        return _compute_building(
            plan,
            ceiling_height=ceiling_height,
            storey_height=storey_height,
            height_status=height_status,
            height_source=height_source,
        )
    plan_height, plan_source, plan_status = height_info(plan)
    effective_height = storey_height if storey_height is not None else plan_height
    source = height_source or ("profile" if storey_height is not None else plan_source)
    status = height_status or plan_status
    storey = float(effective_height if effective_height is not None else 2800)
    clear = float(ceiling_height) if ceiling_height else storey
    walls = {w["id"]: w for w in plan.get("walls", [])}
    frames = [(w, pg.wall_frame(w)) for w in walls.values()]
    openings = {}
    for opening in plan.get("openings", []):
        openings.setdefault(opening["wall"], []).append(opening)

    # 墙面面积与墙体体积按有效层高（档案确认值 / 覆盖层高）计算；但平面里单独改过高度、
    # 与平面层高不同的矮墙/高墙保留自身高度，不能被统一层高覆盖。
    def wall_height(w):
        wall_h = w.get("height")
        if wall_h is None:
            return storey
        wall_h = float(wall_h)
        if plan_height is not None and abs(wall_h - float(plan_height)) > 0.5:
            return wall_h
        return storey

    rooms = []
    low_wall_rooms = []
    uncertain_rooms = []
    missing_contour_rooms = []
    for room in plan.get("rooms", []):
        if room.get("type") == "void":
            continue
        poly = room.get("polygon") or []
        if not isinstance(poly, list) or len(poly) < 3 or pg.polygon_area(poly) <= 1.0:
            missing_contour_rooms.append(str(room.get("name") or room.get("id") or "未命名房间"))
        cuts = room.get("column_cuts", [])
        # 扣掉柱子凸出墙面的部分：地面 / 顶棚减面积，露在房间里的柱边算进周长（墙面抹灰、踢脚线都要包柱）
        area = (pg.polygon_area(poly) - sum(pg.polygon_area(cut["polygon"]) for cut in cuts)) / 1e6
        exposed = sum(float(cut.get("exposed_mm", 0)) for cut in cuts)
        perim = (pg.polygon_perimeter(poly) + exposed) / 1000
        # 面积、开孔先按每个墙段分别限高，最后才合并为房间面积。柱边仍按净高。
        gross_mm2 = exposed * min(clear, storey)
        hole_mm2 = door_mm = 0.0
        low_heights = set()
        uncertain = False
        for length, wall, lo, hi, needs_review in _boundary_spans(poly, frames):
            uncertain |= needs_review and length > 0.5
            height = min(clear, wall_height(wall) if wall else storey)
            gross_mm2 += length * height
            if wall is None:
                continue
            if height < clear - 0.5:
                low_heights.add(round(height))
            for o in openings.get(wall["id"], []):
                start = float(o["offset"])
                width = max(0.0, min(hi, start + float(o["width"])) - max(lo, start))
                sill = float(o.get("sill", 0))
                hole_mm2 += width * max(0.0, min(height, sill + float(o["height"])) - max(0.0, sill))
                if o["type"] in ("door", "passage"):
                    door_mm += width
        if uncertain:
            uncertain_rooms.append(room["name"])
        if low_heights:
            low_wall_rooms.append(room["name"] + " " + "/".join(map(str, sorted(low_heights))) + "mm")
        door_width = door_mm / 1000
        wall_area = max(0.0, gross_mm2 - hole_mm2) / 1e6
        wet = pg.is_wet(room["name"])
        rtype = pg.room_type(room["name"])
        rooms.append(
            {
                "id": room["id"],
                "name": room["name"],
                "type": pg.ROOM_TYPE_LABELS[rtype],
                "wet": wet,
                "confidence": room.get("confidence", "medium"),
                "floor_area": round(area, 2),
                "perimeter": round(perim, 2),
                "wall_area": round(wall_area, 2),
                "ceiling_area": round(area, 2),
                "skirting_length": 0.0 if wet else round(max(0.0, perim - door_width), 2),
                "waterproof_area": round(area + perim * (1.8 if rtype == "bathroom" else 0.3), 2) if wet else 0.0,
            }
        )

    # 扣门窗洞口和柱子占的区段（column_spans）：柱子的体积不算墙。
    wall_volume = sum(
        plan_core.wall_net_volume_mm3(w, plan.get("openings", []), height=wall_height(w))
        for w in walls.values()
    ) / 1e9
    windows = [o for o in plan.get("openings", []) if o["type"] == "window"]
    doors = [o for o in plan.get("openings", []) if o["type"] == "door"]

    def total(key, pred=lambda r: True):
        return round(sum(r[key] for r in rooms if pred(r)), 2)

    q = {
        "floor_area_dry": total("floor_area", lambda r: not r["wet"]),
        "floor_area_wet": total("floor_area", lambda r: r["wet"]),
        "floor_area_all": total("floor_area"),
        "wall_area_dry": total("wall_area", lambda r: not r["wet"]),
        "wall_area_wet": total("wall_area", lambda r: r["wet"]),
        "ceiling_area_dry": total("ceiling_area", lambda r: not r["wet"]),
        "ceiling_area_wet": total("ceiling_area", lambda r: r["wet"]),
        "skirting_length": total("skirting_length"),
        "waterproof_area": total("waterproof_area"),
        "door_swing_count": sum(1 for o in doors if o.get("style") != "sliding"),
        "door_sliding_count": sum(1 for o in doors if o.get("style") == "sliding"),
        "window_area": round(sum(float(o["width"]) * float(o["height"]) for o in windows) / 1e6, 2),
        "window_count": len(windows),
        "wall_volume": round(wall_volume, 2),
        "room_count": len(rooms),
        "lump_sum": 1,
    }
    door_sizes = {}
    for o in doors:
        key = f"{'推拉门' if o.get('style') == 'sliding' else '平开门'} {int(round(float(o['width'])))}×{int(round(float(o['height'])))}"
        door_sizes[key] = door_sizes.get(key, 0) + 1
    window_sizes = {}
    for o in windows:
        key = f"窗 {int(round(float(o['width'])))}×{int(round(float(o['height'])))}"
        window_sizes[key] = window_sizes.get(key, 0) + 1
    assumptions = [
        f"墙面与开孔按净高 {int(clear)} mm 计算" + ("（未指定吊顶后净高，取层高）" if not ceiling_height else ""),
        "湿区按房间名识别：厨房、卫生间、阳台等",
    ]
    if low_wall_rooms:
        assumptions.append("以下房间部分或全部墙段按实际墙高计算墙面与开孔：" + "、".join(low_wall_rooms))
    if uncertain_rooms:
        assumptions.append("以下房间存在缺失或重叠的边墙，缺失段按净高估算，重叠段取最近墙，请复核墙面与洞口："
                           + "、".join(uncertain_rooms))
    low = [r for r in rooms if r["confidence"] == "low"]
    if low:
        assumptions.append(
            "以下房间的面积置信度低（轮廓没被墙完整围住，或与图上标注的面积差得多），这几行的工程量要人工核对："
            + "、".join(f"{r['name']} {r['floor_area']}㎡" for r in low)
        )
    if missing_contour_rooms:
        assumptions.append(
            "以下房间缺少有效轮廓（polygon），地面、墙面、踢脚线与防水工程量无法按几何算全："
            + "、".join(missing_contour_rooms)
        )
    if status == "pending" and not ceiling_height:
        if source == "default":
            assumptions.append("墙面工程量按默认层高估算，实际层高待确认。")
        else:
            assumptions.append(
                "墙面工程量按待确认层高 %d mm 估算，请核对层高来源与平面是否一致。" % int(round(storey))
            )
    params = {
        "storey_height": int(round(storey)),
        "storey_height_source": source,
        "storey_height_status": status,
        "plan_storey_height": plan_height,
    }
    if missing_contour_rooms:
        params["missing_contour_rooms"] = missing_contour_rooms
    return {
        "assumptions": assumptions,
        "parameters": params,
        "rooms": rooms,
        "quantities": q,
        "door_schedule": door_sizes,
        "window_schedule": window_sizes,
    }


ROOM_CONTOUR_BASES = frozenset({
    "floor_area_dry", "floor_area_wet", "floor_area_all",
    "wall_area_dry", "wall_area_wet", "ceiling_area_dry", "ceiling_area_wet",
    "skirting_length", "waterproof_area",
})


def _finite_number(value):
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, str) and not value.strip():
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def price(result, prices):
    q = result["quantities"]
    params = result.get("parameters") or {}
    missing_contours = params.get("missing_contour_rooms") or []
    lines, missing = [], []
    for item in prices.get("items", []):
        basis = item.get("basis", "lump_sum")
        item_name = str(item.get("name") or item.get("code") or "未命名项目")
        # 按项包干（设计费/垃圾清运/成品保护等）没有工程量，数量按 1 计——
        # 之前落到「未知依据」被整条丢弃，报价里会静默少项
        manual_qty = "qty" in item and item.get("qty") is not None
        gaps = []
        if basis == "lump_sum":
            raw_qty = item.get("qty", 1) if manual_qty else 1
            parsed_qty = _finite_number(raw_qty)
            if parsed_qty is None or parsed_qty < 0:
                missing.append(f"{item_name}：工程量无效（{raw_qty}，必须为非负有限数值）")
                gaps.append("工程量无效")
                qty = billed_quantity(parsed_qty) if parsed_qty is not None else 0.0
            else:
                qty = billed_quantity(parsed_qty)
            qty_source = "manual" if manual_qty else "lump_sum"
        elif basis not in q:
            missing.append(f"{item_name}：未知的工程量依据 {basis}")
            continue
        else:
            if manual_qty:
                raw_qty = item["qty"]
                parsed_qty = _finite_number(raw_qty)
                if parsed_qty is None or parsed_qty < 0:
                    missing.append(f"{item_name}：手工工程量无效（{raw_qty}，必须为非负有限数值）")
                    gaps.append("工程量无效")
                    qty = billed_quantity(parsed_qty) if parsed_qty is not None else 0.0
                else:
                    qty = billed_quantity(parsed_qty)
                qty_source = "manual"
            else:
                raw_factor = item.get("factor", 1)
                parsed_factor = _finite_number(raw_factor)
                if parsed_factor is None or parsed_factor < 0:
                    missing.append(f"{item_name}：数量系数无效（{raw_factor}，必须为非负有限数值）")
                    gaps.append("数量系数无效")
                    qty = billed_quantity(q[basis], parsed_factor) if parsed_factor is not None else 0.0
                else:
                    qty = billed_quantity(q[basis], parsed_factor)
                    if qty < 0:
                        missing.append(f"{item_name}：计算工程量为负数（{qty}）")
                        gaps.append("工程量无效")
                qty_source = "auto"
        raw_waste = item.get("waste", 0)
        parsed_waste = _finite_number(raw_waste)
        if parsed_waste is None or parsed_waste < 0:
            missing.append(f"{item_name}：损耗率无效（{raw_waste}，必须为非负有限数值）")
            gaps.append("损耗率无效")
            waste = parsed_waste if parsed_waste is not None else 0.0
        else:
            waste = parsed_waste
        raw_price = item.get("price")
        parsed_price = _finite_number(raw_price) if raw_price is not None else 0.0
        if parsed_price is None:
            missing.append(f"{item_name}：单价无效（{raw_price}，必须为大于 0 的有限数值）")
            gaps.append("单价无效")
            unit_price = 0.0
        else:
            unit_price = parsed_price
            if unit_price < 0:
                missing.append(f"{item_name}：单价为负数（{unit_price}，必须大于 0）")
                gaps.append("负单价无效")
            elif unit_price == 0:
                gaps.append("零价待确认" if raw_price == 0 else "无单价")
        if basis == "lump_sum":
            gaps.append("按项包干")
        elif item.get("basisSource") == "inferred":
            gaps.append("口径自动推断")
        if qty_source == "manual" and basis != "lump_sum":
            gaps.append("手工工程量")
        if missing_contours and basis in ROOM_CONTOUR_BASES and qty_source != "manual":
            gaps.append("房间缺少有效轮廓")
        lines.append(
            {
                "category": item.get("category", ""),
                "code": item.get("code", ""),
                "name": item.get("name", ""),
                "spec": item.get("spec", ""),
                "unit": item.get("unit") or BASIS_LABELS.get(basis, ("", ""))[1],
                "basis": basis,
                "basisLabel": BASIS_LABELS.get(basis, (basis, ""))[0],
                "qtySource": qty_source,
                "qty": qty,
                "waste": waste,
                "price": unit_price,
                "amount": line_amount(qty, waste, unit_price),
                "gap": "、".join(gaps),
            }
        )
    contour_affected = [
        line["name"] or line["basis"]
        for line in lines
        if line["basis"] in ROOM_CONTOUR_BASES and "房间缺少有效轮廓" in line["gap"]
    ]
    if missing_contours and contour_affected:
        affected_text = "、".join(contour_affected)
        for entry in missing_contours:
            if isinstance(entry, dict):
                lvl = entry.get("level")
                rnames = "、".join(str(x) for x in (entry.get("rooms") or []))
                missing.append(f"第 {lvl} 层房间（{rnames}）缺少有效轮廓（polygon），无法算全：{affected_text}")
            else:
                missing.append(f"房间（{entry}）缺少有效轮廓（polygon），无法算全：{affected_text}")
    subtotal = amount_sum(line["amount"] for line in lines)
    fees = []
    for fee in prices.get("fees", []):
        if not isinstance(fee, dict):
            continue
        fee_name = str(fee.get("name") or "未命名费用")
        raw_rate = fee.get("rate")
        parsed_rate = _finite_number(raw_rate)
        if parsed_rate is None or parsed_rate < 0:
            missing.append(f"费用「{fee_name}」：费率无效（{raw_rate}，必须为非负有限数值）")
            rate_val = parsed_rate if parsed_rate is not None else 0.0
        else:
            rate_val = parsed_rate
        fees.append({"name": fee_name, "rate": rate_val, "amount": fee_amount(subtotal, rate_val)})
    priced = sum(1 for line in lines if line["price"] > 0)
    coverage = {
        "total": len(lines),
        "priced": priced,
        "unpriced": [line["name"] for line in lines if line["price"] <= 0],
        "lumpSum": sum(1 for line in lines if line["basis"] == "lump_sum"),
        "inferredBasis": sum(1 for line in lines if "口径自动推断" in line["gap"]),
        "manualQty": sum(1 for line in lines if line.get("qtySource") == "manual"),
    }
    if missing_contours and contour_affected:
        coverage["missingContourRooms"] = missing_contours
        coverage["contourAffectedItems"] = contour_affected
    complete = bool(lines) and not missing and not coverage["unpriced"]
    return {
        "complete": complete,
        "totalLabel": "合计" if complete else "已计价小计（报价不完整）",
        "currency": str(prices.get("currency") or "CNY").strip().upper() or "CNY",
        "note": prices.get("note", ""),
        "lines": lines,
        "subtotal": subtotal,
        "fees": fees,
        "total": amount_sum([subtotal, *(f["amount"] for f in fees)]),
        "missing": missing,
        "coverage": coverage,
    }


def write_xlsx(path, plan_path, result, quote):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    head_fill = PatternFill("solid", fgColor="1F3A5F")
    head_font = Font(bold=True, color="FFFFFF")
    thin = Side(style="thin", color="C9CED6")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)

    def sheet(ws, headers, rows, widths):
        ws.append(headers)
        for cell in ws[1]:
            cell.fill, cell.font, cell.border = head_fill, head_font, border
            cell.alignment = Alignment(horizontal="center", vertical="center")
        for row in rows:
            ws.append(row)
        for row in ws.iter_rows(min_row=2):
            for cell in row:
                cell.border = border
        for i, w in enumerate(widths, start=1):
            ws.column_dimensions[get_column_letter(i)].width = w
        ws.freeze_panes = "A2"

    ws = wb.active
    ws.title = "房间明细"
    multi_floor = bool(result.get("floors") and len(result["floors"]) > 1)
    sheet(
        ws,
        ["编号", "房间", "类型", "湿区", "地面㎡", "周长m", "墙面㎡(扣洞口)", "顶棚㎡", "踢脚线m", "防水㎡", "面积置信度"],
        [
            [
                r["id"],
                (f"{r['floor_name']}·{r['name']}" if multi_floor and r.get("floor_name") else r["name"]),
                r["type"],
                "是" if r["wet"] else "",
                r["floor_area"],
                r["perimeter"],
                r["wall_area"],
                r["ceiling_area"],
                r["skirting_length"],
                r["waterproof_area"],
                CONFIDENCE_LABELS.get(r["confidence"], ""),
            ]
            for r in result["rooms"]
        ],
        [8, 16 if multi_floor else 12, 10, 6, 10, 10, 16, 10, 10, 10, 12],
    )
    n = len(result["rooms"]) + 1
    # 没有房间时 n=1，SUM(E2:E1) 是反向区间（Excel 会报错/给 0）；空表直接写 0
    if result["rooms"]:
        totals = [f"=SUM({col}2:{col}{n})" for col in ("E", "F", "G", "H", "I", "J")]
    else:
        totals = [0] * 6
    ws.append(["合计", "", "", "", *totals])
    for cell in ws[n + 1]:
        cell.font = Font(bold=True)
        cell.border = border

    ws2 = wb.create_sheet("工程量汇总")
    rows = [[BASIS_LABELS[k][0], BASIS_LABELS[k][1], v, k] for k, v in result["quantities"].items() if k != "lump_sum"]
    rows += [["门窗表：" + k, "樘", v, ""] for k, v in {**result["door_schedule"], **result["window_schedule"]}.items()]
    sheet(ws2, ["项目", "单位", "数量", "依据代码"], rows, [44, 8, 12, 20])
    ws2.append([])
    for text in result["assumptions"]:
        ws2.append(["说明：" + text])

    if quote:
        ws3 = wb.create_sheet("报价单", 0)
        # 免责头：这份表是设计阶段的估算底稿，不是可对外出具的报价
        ws3.append([
            "【估算底稿】设计阶段工程量估算与报价草稿：未含地区调差、工艺差异与材料品牌差异，"
            "不可直接对外出具；单价与损耗率请按实际情况核对后使用。"
        ])
        ws3.merge_cells(start_row=1, start_column=1, end_row=1, end_column=11)
        ws3.cell(1, 1).font = Font(bold=True, color="9A3412")
        ws3.cell(1, 1).alignment = Alignment(wrap_text=True, vertical="center")
        ws3.row_dimensions[1].height = 34
        ws3.append([])

        headers = ["分类", "编号", "项目", "规格", "单位", "工程量", "损耗率", "单价", "金额", "工程量口径", "缺口"]
        ws3.append(headers)
        head_row = ws3.max_row
        for cell in ws3[head_row]:
            cell.fill, cell.font, cell.border = head_fill, head_font, border
            cell.alignment = Alignment(horizontal="center", vertical="center")
        for i, w in enumerate([10, 8, 22, 26, 6, 10, 8, 10, 14, 18, 20], start=1):
            ws3.column_dimensions[get_column_letter(i)].width = w
        ws3.freeze_panes = f"A{head_row + 1}"

        for line in quote["lines"]:
            ws3.append([
                line["category"], line["code"], line["name"], line["spec"], line["unit"],
                line["qty"], line["waste"], line["price"], None,
                line.get("basisLabel", ""), line.get("gap", ""),
            ])
            r = ws3.max_row
            ws3.cell(r, 9).value = f"=ROUND(F{r}*(1+G{r})*H{r},2)"
            for c in range(1, 12):
                ws3.cell(r, c).border = border
            ws3.cell(r, 7).number_format = "0%"
            ws3.cell(r, 8).number_format = "#,##0.00"
            ws3.cell(r, 9).number_format = "#,##0.00"
            if line.get("gap"):
                ws3.cell(r, 11).font = Font(color="9A3412")
        first_data = head_row + 1
        last = ws3.max_row
        ws3.append(["", "", "直接费小计", "", "", "", "", "", f"=SUM(I{first_data}:I{last})" if last >= first_data else 0])
        sub_row = ws3.max_row
        fee_rows = []
        for fee in quote["fees"]:
            ws3.append(["", "", fee["name"], "", "", "", fee["rate"], "", f"=ROUND(I{sub_row}*G{ws3.max_row + 1},2)"])
            fee_rows.append(ws3.max_row)
            ws3.cell(ws3.max_row, 7).number_format = "0.0%"
        ws3.append(["", "", quote["totalLabel"], "", "", "", "", "", f"=I{sub_row}" + "".join(f"+I{r}" for r in fee_rows)])
        for r in range(sub_row, ws3.max_row + 1):
            ws3.cell(r, 3).font = Font(bold=True)
            ws3.cell(r, 9).font = Font(bold=True)
            ws3.cell(r, 9).number_format = "#,##0.00"
        ws3.append([])
        for reason in quote.get("missing", []):
            ws3.append([f"未计入：{reason}"])
        cov = quote.get("coverage") or {}
        if cov:
            unpriced = "、".join(cov.get("unpriced", [])[:8])
            more = "…" if len(cov.get("unpriced", [])) > 8 else ""
            ws3.append([
                f"单价覆盖：{cov.get('priced', 0)}/{cov.get('total', 0)} 项有单价"
                f"；按项包干 {cov.get('lumpSum', 0)} 项；口径自动推断 {cov.get('inferredBasis', 0)} 项"
                + (f"；待补单价：{unpriced}{more}" if unpriced else "；待补单价：无")
            ])
            ws3.cell(ws3.max_row, 1).font = Font(bold=True, color="1F3A5F")
        ws3.append([f"币种：{quote['currency']}；工程量依据 {Path(plan_path).name}。单价、损耗率可直接修改，金额自动重算。"])
        if quote.get("note"):
            ws3.append([quote["note"]])
    # 隐藏版本表：汇报阶段据此核验报价单确实由当前平面与当前层高口径生成，防止无关/跨项目 Excel 混入。
    meta = wb.create_sheet("_version")
    meta.append(["key", "value"])
    try:
        plan_sha = hashlib.sha256(Path(plan_path).read_bytes()).hexdigest()
    except OSError:
        plan_sha = None
    params = result.get("parameters") or {}
    meta_rows = [
        ("schema", "design-agent/quote-version@1"),
        ("plan", str(Path(plan_path).resolve())),
        ("planSha256", plan_sha),
        ("storeyHeight", params.get("storey_height")),
        ("heightStatus", params.get("storey_height_status")),
        ("heightSource", params.get("storey_height_source")),
    ]
    if params.get("floor_count") is not None:
        meta_rows.append(("floorCount", params.get("floor_count")))
    if isinstance(params.get("per_floor_heights"), dict):
        meta_rows.append(("perFloorHeights", json.dumps(params["per_floor_heights"], ensure_ascii=False, sort_keys=True)))
    if isinstance(quote, dict):
        meta_rows.append(("currency", str(quote.get("currency") or "CNY").strip().upper() or "CNY"))
        meta_rows.append(("quoteComplete", bool(quote.get("complete"))))
        line_meta = [
            {
                "code": str(line.get("code") or ""),
                "name": str(line.get("name") or ""),
                "basis": str(line.get("basis") or ""),
                "qtySource": str(line.get("qtySource") or "auto"),
                "qty": float(line.get("qty") or 0),
            }
            for line in (quote.get("lines") or [])
            if isinstance(line, dict)
        ]
        line_meta_json = json.dumps(line_meta, ensure_ascii=False, separators=(",", ":"))
        chunk_size = 24000  # 严格低于 Excel 单元格 32,767 字符上限，避免大报价表截断
        if len(line_meta_json) <= chunk_size:
            meta_rows.append(("quoteLineMeta", line_meta_json))
        else:
            chunks = [
                line_meta_json[i : i + chunk_size]
                for i in range(0, len(line_meta_json), chunk_size)
            ]
            meta_rows.append(("quoteLineMetaChunks", len(chunks)))
            meta_rows.append(("quoteLineMetaCount", len(line_meta)))
            meta_rows.append(("quoteLineMetaSha256", hashlib.sha256(line_meta_json.encode("utf-8")).hexdigest()))
            for idx, chunk in enumerate(chunks):
                meta_rows.append((f"quoteLineMeta_{idx}", chunk))
    for key, value in meta_rows:
        meta.append([key, value])
        if isinstance(value, str):
            # 防止以 '=' 开头的字符串（例如分块恰好落在规格中 '=' 处）被 openpyxl 识别为公式，
            # 导致 data_only=True 读取为 None。
            meta.cell(row=meta.max_row, column=2).data_type = "s"
    meta.sheet_state = "hidden"
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    wb.save(path)


def main():
    parser = argparse.ArgumentParser(description="plan.json → 工程量与报价")
    parser.add_argument("--plan", required=True)
    parser.add_argument("--prices", help="单价表 JSON")
    parser.add_argument("--ceiling-height", type=float, help="吊顶后净高（mm），默认取层高")
    parser.add_argument("--storey-height", type=float, help="覆盖层高（mm），通常来自已确认的项目档案层高")
    parser.add_argument("--height-status", choices=["confirmed", "pending"], help="覆盖层高的确认状态")
    parser.add_argument("--height-source", help="覆盖层高的来源标记（user / plan / calibrated）")
    parser.add_argument("--out", help="输出 .xlsx 或 .json")
    args = parser.parse_args()
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass
    try:
        raw_doc = json.loads(Path(args.plan).read_text(encoding="utf-8-sig"))
        schema = str(raw_doc.get("schema", "")) if isinstance(raw_doc, dict) else ""
        if not (schema.startswith("design-agent/plan@") or schema.startswith("design-agent/building@")):
            raise ValueError(f"{args.plan} 不是 plan.json 或 building.json（schema={raw_doc.get('schema') if isinstance(raw_doc, dict) else type(raw_doc).__name__}）")
        plan = raw_doc
    except (OSError, ValueError) as error:
        sys.exit(f"ERROR: {error}")
    result = compute(
        plan,
        args.ceiling_height,
        storey_height=args.storey_height,
        height_status=args.height_status,
        height_source=args.height_source,
    )
    quote = None
    if args.prices:
        quote = price(result, json.loads(Path(args.prices).read_text(encoding="utf-8")))

    plan_path = Path(args.plan)
    stem = plan_path.name.replace(".plan.json", "").replace(".json", "")
    target = Path(args.out) if args.out else plan_path.with_name(f"{stem}.quote.xlsx")
    if target.suffix.lower() == ".json":
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(
            json.dumps(
                {
                    "schema": "design-agent/quantity@1",
                    "source": {
                        "plan": str(plan_path.resolve()),
                        "planSha256": hashlib.sha256(plan_path.read_bytes()).hexdigest(),
                    },
                    "parameters": result["parameters"],
                    "quantities": result,
                    "quote": quote,
                },
                ensure_ascii=False,
                indent=1,
            ),
            encoding="utf-8",
        )
    else:
        write_xlsx(target, plan_path, result, quote)

    q = result["quantities"]
    lines = [
        f"# 工程量：{plan_path.name}",
        f"- 已写入 {target.resolve()}",
        f"- 地面 干区 {q['floor_area_dry']}㎡ / 湿区 {q['floor_area_wet']}㎡；墙面 干区 {q['wall_area_dry']}㎡ / 湿区 {q['wall_area_wet']}㎡；顶棚 {q['ceiling_area_dry'] + q['ceiling_area_wet']:.2f}㎡",
        f"- 踢脚线 {q['skirting_length']}m；防水 {q['waterproof_area']}㎡；平开门 {q['door_swing_count']} 樘、推拉门 {q['door_sliding_count']} 樘；窗 {q['window_count']} 樘 / {q['window_area']}㎡",
    ]
    for text in result["assumptions"]:
        lines.append(f"- 说明：{text}")
    if quote:
        lines.append(f"- 报价：{len(quote['lines'])} 项，直接费 {quote['subtotal']:,.2f}，{quote['totalLabel']} {quote['total']:,.2f} {quote['currency']}")
        for text in quote["missing"]:
            lines.append(f"- 警告：{text}")
        if quote.get("note"):
            lines.append(f"- 单价表说明：{quote['note']}")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
