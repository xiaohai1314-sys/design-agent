#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""层高调整与楼层竖向连续性的共用规则。

设计变更（project_change.py）、立面校准（plan_elevation.py）、楼层合并（plan_building.py）
与自动建模验收（plan_model_pipeline.py）共用这里的判定，避免同一条柱高保护规则或标高连续性
在不同入口得出不同结论。

- 柱高来源：显式设计来源（user/manual/explicit/design/custom/calibrated）始终保留；
  storey/auto/default 或未标来源的柱，只有高度仍等于旧层高时才随层高同步；
  标记与实值矛盾（如标 storey 但被改成异高）时保留原值并提示核实。
- 层高调整：同步墙高、柱高、洞口高度与楼梯踏步/平台/栏杆/楼板洞。
- 竖向连续性：只对有连续性依据的相邻楼层检查（自动累加、立面校准、变更前原本连续）；
  明确标注错层/独立标高、没有通高墙（非通高墙/挑空）或屋顶层不强制连续。
"""
import re

from plan_geom import r, rp
from plan_vertical import relayout_stair, stair_cuts_for_room

COLUMN_EXPLICIT_SOURCES = {"user", "manual", "explicit", "design", "custom", "calibrated"}
COLUMN_STOREY_SOURCES = {"storey", "auto", "default"}
# 明确独立/错层来源：既不参与层间连续约束，也不随层高自动重算覆盖
ELEVATION_EXPLICIT_SOURCES = {"user", "manual", "explicit", "design", "custom", "split", "offset", "independent"}
# 立面/剖面校准来源：层间连续性仍需核对，但标高值本身不静默改写
ELEVATION_CALIBRATED_SOURCES = {"elevation", "calibrated"}
ELEVATION_PRESERVE_SOURCES = ELEVATION_EXPLICIT_SOURCES | ELEVATION_CALIBRATED_SOURCES
OPENING_PROTECTED_SOURCES = {"user", "manual", "explicit", "design", "custom", "calibrated", "elevation", "schedule", "drawing"}


def opening_protection(opening, plan=None):
    """返回 (height_protected, sill_protected)：洞口高度/窗台是否属于人工或图纸等受保护尺寸。

    优先看 height_source / sill_source；旧数据只有 manual 标记时，结合 review.revisions
    中该洞口的修订记录判断具体改过哪些尺寸，避免把只改过位置/宽度的洞口所有属性都锁住。
    """
    if not isinstance(opening, dict):
        return False, False
    height_source = str(opening.get("height_source") or "").strip().lower()
    sill_source = str(opening.get("sill_source") or "").strip().lower()
    height_protected = height_source in OPENING_PROTECTED_SOURCES
    sill_protected = sill_source in OPENING_PROTECTED_SOURCES
    if not opening.get("manual") or not plan:
        return height_protected, sill_protected
    oid = str(opening.get("id") or "")
    if not oid:
        return height_protected, sill_protected
    pattern = re.compile(r"(?:门窗|opening)\s+%s(?=$|[：，,、\s])" % re.escape(oid))
    for text in (plan.get("review") or {}).get("revisions") or []:
        text = str(text)
        if "重建：" in text or "重建:" in text:
            # 系统重建产生的自动裁短不是用户输入，不能当作人工改高证据
            continue
        if not pattern.search(text):
            continue
        if "新增" in text:
            height_protected = True
            sill_protected = True
        if re.search(r"(?:^|[：，,、\s])高(?:度)?\s*[0-9]", text):
            height_protected = True
        if "窗台" in text:
            sill_protected = True
    return height_protected, sill_protected


def is_elevation_conflict_warning(text):
    """是否为自动生成的相邻楼层标高不连续动态告警（可随实时冲突解除而移除）。"""
    text = str(text or "")
    return "不连续" in text and "请调整层高或楼层标高后重新核对" in text


def resolve_wall_height(wall, old_height, new_height, explicit=False):
    """返回 (action, warning)：墙高是否随层高同步。

    本次手工改过高度的墙（explicit）或带显式设计来源的墙保留原值；其余墙仅在高度
    未填或仍等于旧层高时随新层高同步，独立矮墙/异高墙保留原高度。
    """
    if explicit:
        return "keep", None
    source = str(wall.get("height_source") or "").strip().lower()
    if source in COLUMN_EXPLICIT_SOURCES:
        return "keep", None
    height = wall.get("height")
    if height is None:
        return "follow", None
    try:
        numeric = float(height)
    except (TypeError, ValueError):
        return "keep", None
    if old_height is not None and abs(numeric - float(old_height)) <= 1.0:
        return "follow", None
    return "keep", None


def resolve_column_height(column, old_height, new_height):
    """返回 (action, warning)：action 为 follow（随新层高同步）或 keep（保留原值）。

    显式来源（user/manual/explicit/design/custom/calibrated）保留原值，不提示；
    其余来源在高度仍等于旧层高（或未填）时随层高同步；标记与实值矛盾或来源不明时
    保留原值并给出带构件编号的核实提示。
    """
    source = str(column.get("height_source") or "").strip().lower()
    height = column.get("height")
    if source in COLUMN_EXPLICIT_SOURCES:
        return "keep", None
    try:
        numeric = None if height is None else float(height)
    except (TypeError, ValueError):
        return "keep", "柱 %s 高度 %r 无效，已保留原值，请核实" % (column.get("id"), height)
    if numeric is None or (old_height is not None and abs(numeric - float(old_height)) <= 1.0):
        return "follow", None
    if source in COLUMN_STOREY_SOURCES:
        return "keep", "柱 %s 标注高度来源为 %s，但高度 %s 与层高 %s 不一致，已保留原值，请核实" % (
            column.get("id"), source, height, r(old_height))
    if not source:
        return "keep", "柱 %s 高度 %s 与层高 %s 不一致且未标注来源，已保留原值，请核实" % (
            column.get("id"), height, r(old_height))
    return "keep", "柱 %s 高度 %s 与层高 %s 不一致（来源 %s 无法确认是否随层高调整），已保留原值，请核实" % (
        column.get("id"), height, r(old_height), source)


def _serialize_stair(stair):
    return {
        "id": stair["id"],
        "type": stair["type"],
        "run_axis": stair["run_axis"],
        "direction": stair["direction"],
        "risers": stair["risers"],
        "riser_height": r(stair["riser_height"], 1),
        "tread": r(stair["tread"]),
        "box": [rp(p) for p in stair["box"]],
        "hole": [rp(p) for p in stair["hole"]],
        "flights": [{"steps": [{"polygon": [rp(p) for p in step["polygon"]], "z0": r(step["z0"], 1), "z1": r(step["z1"], 1)} for step in flight["steps"]]} for flight in stair["flights"]],
        "landings": [{"polygon": [rp(p) for p in landing["polygon"]], "z0": r(landing["z0"], 1), "z1": r(landing["z1"], 1)} for landing in stair["landings"]],
        "railings": [dict(rail, points=[[r(p[0]), r(p[1]), r(p[2])] for p in rail["points"]], height=r(rail["height"])) for rail in stair["railings"]],
    }


def relayout_plan_stairs(plan, storey_height, warnings=None):
    """按新层高重排平面内全部楼梯踏步、平台、栏杆与楼板洞，并同步房间楼梯洞。

    返回无法重排的楼梯提示；失败时保留原楼梯（验收会因总升高不一致而阻止正式交付）。
    """
    failures = []
    new_stairs = []
    for stair in plan.get("stairs") or []:
        sid = stair.get("id", "?")
        try:
            relaid, layout_warnings = relayout_stair(stair, storey_height, kind=stair.get("type"))
        except Exception as error:  # noqa: BLE001
            new_stairs.append(stair)
            failures.append("楼梯 %s 无法按层高 %s mm 重排（%s），保留原踏步，请人工调整后重新验收" % (
                sid, r(storey_height), error))
            continue
        if warnings is not None:
            warnings.extend(layout_warnings)
        new_stairs.append(_serialize_stair(relaid))
    if new_stairs:
        plan["stairs"] = new_stairs
        for room in plan.get("rooms") or []:
            cuts = stair_cuts_for_room(room["polygon"], new_stairs)
            if cuts:
                room["stair_cuts"] = [{"stair": cut["stair"], "polygon": [rp(p) for p in cut["polygon"]]} for cut in cuts]
            else:
                room.pop("stair_cuts", None)
    return failures


def apply_storey_height(plan, new_height, *, source="calibrated", status="confirmed", confirm=True, warnings=None):
    """把单层平面的层高改为 new_height，同步墙/柱/洞口/楼梯。

    confirm=False 时只调整几何与层高数值，不改 height_source/height_status（保留默认/待确认状态）；
    返回 (old_height, messages)，messages 同时写入 plan["warnings"] 与传入的 warnings 列表。
    """
    old_height = float((plan.get("storey") or {}).get("height") or new_height)
    messages = []
    if confirm:
        storey = dict(plan.get("storey") or {}, height=r(new_height), height_source=source, height_status=status)
        storey.pop("height_plan", None)
        plan["storey"] = storey
    else:
        storey = dict(plan.get("storey") or {})
        storey["height"] = r(new_height)
        plan["storey"] = storey
    if abs(float(new_height) - old_height) < 1.0:
        return old_height, messages
    for wall in plan.get("walls") or []:
        if not isinstance(wall, dict):
            continue
        action, _message = resolve_wall_height(wall, old_height, new_height)
        if action == "follow":
            wall["height"] = r(new_height)
            if not wall.get("height_source"):
                wall["height_source"] = "storey"
    for column in plan.get("columns") or []:
        if not isinstance(column, dict):
            continue
        action, message = resolve_column_height(column, old_height, new_height)
        if action == "follow":
            column["height"] = r(new_height)
            if not column.get("height_source"):
                column["height_source"] = "storey"
        elif message:
            messages.append(message)
    for opening in plan.get("openings") or []:
        sill = float(opening.get("sill") or 0)
        height = float(opening.get("height") or 0)
        if sill + height <= float(new_height):
            continue
        available = max(0.0, float(new_height) - sill)
        height_protected, _sill_protected = opening_protection(opening, plan)
        if height_protected:
            messages.append(
                "洞口 %s 高度 %s mm（窗台 %s mm）超出新层高 %s mm，可用净高仅 %s mm，已保留原尺寸，请裁决后重新验收"
                % (opening.get("id"), height, sill, r(new_height), r(available))
            )
            continue
        opening["height"] = r(max(200.0, available))
        messages.append(
            "洞口 %s 高度 %s mm 超出新层高 %s mm，已按可用净高 %s mm 裁短，请核实"
            % (opening.get("id"), height, r(new_height), r(max(200.0, available)))
        )
    layout_warnings = []
    messages.extend(relayout_plan_stairs(plan, new_height, layout_warnings))
    messages.extend(layout_warnings)
    if messages:
        existing = plan.setdefault("warnings", [])
        for message in messages:
            if message not in existing:
                existing.append(message)
        if warnings is not None and warnings is not existing:
            for message in messages:
                if message not in warnings:
                    warnings.append(message)
    return old_height, messages


def _floor_level_int(floor):
    try:
        return int(floor.get("level"))
    except (TypeError, ValueError):
        return None


def _floor_height(floor):
    height = floor.get("height")
    if height is None:
        height = ((floor.get("plan") or {}).get("storey") or {}).get("height")
    try:
        return float(height)
    except (TypeError, ValueError):
        return None


def _floor_elevation(floor):
    try:
        value = floor.get("elevation")
        return None if value is None else float(value)
    except (TypeError, ValueError):
        return None


def elevation_source(floor):
    return str((floor or {}).get("elevation_source") or "").strip().lower()


def is_independent_elevation(floor):
    """楼层标高是否保留原值（人工/错层/独立来源或立面校准来源），不随层高自动累加覆盖。"""
    return elevation_source(floor) in ELEVATION_PRESERVE_SOURCES


def recompute_building_elevations(data, *, keep_per_floor=None, preserve=None, base_offset=None):
    """按当前各层有效层高重算自动累加标高与 storey 汇总；独立/校准/手工标高保留其数值与来源。

    变更、回滚与校准台共用同一规则，避免不同入口对 elevation_source=split/independent 等处理不一致。
    """
    floors = [floor for floor in (data.get("floors") or []) if isinstance(floor, dict)]
    if not floors:
        return
    preserve = {str(level): value for level, value in (preserve or {}).items() if value is not None}

    def level_number(floor):
        try:
            return int(floor.get("level"))
        except (TypeError, ValueError):
            return 0

    def plan_height(floor):
        return ((floor.get("plan") or {}).get("storey") or {}).get("height")

    above = sorted((floor for floor in floors if level_number(floor) >= 1), key=level_number)
    below = sorted((floor for floor in floors if level_number(floor) < 1), key=lambda floor: -level_number(floor))
    current = float(base_offset) if base_offset is not None else 0.0
    for floor in above:
        height = float(floor.get("height") or plan_height(floor) or 0.0)
        level_key = str(floor.get("level"))
        if level_key in preserve and floor.get("elevation") is not None:
            floor["elevation"] = preserve[level_key]
            current = float(floor["elevation"]) + height
        elif is_independent_elevation(floor) and floor.get("elevation") is not None:
            current = float(floor["elevation"]) + height
        else:
            floor["elevation"] = round(current, 1)
            current += height
    current = 0.0
    for floor in below:
        height = float(floor.get("height") or plan_height(floor) or 0.0)
        level_key = str(floor.get("level"))
        if level_key in preserve and floor.get("elevation") is not None:
            floor["elevation"] = preserve[level_key]
            current = float(floor["elevation"])
        elif is_independent_elevation(floor) and floor.get("elevation") is not None:
            current = float(floor["elevation"])
        else:
            current -= height
            floor["elevation"] = round(current, 1)
    heights = {str(floor.get("level")): floor.get("height") for floor in floors}
    unique = sorted(set(heights.values()))
    storey = data.setdefault("storey", {})
    if len(unique) == 1:
        storey["height"] = unique[0]
        if keep_per_floor:
            storey["per_floor"] = heights
        else:
            storey.pop("per_floor", None)
    else:
        storey["height"] = floors[0].get("height")
        storey["per_floor"] = heights


def _continuity_expected(lower, upper):
    """相邻楼层是否应有连续楼面：有明确错层/独立标高依据或下层没有通高墙时不强制。"""
    for floor in (lower, upper):
        if not isinstance(floor, dict):
            return False
        if floor.get("elevation_continuity") is False or floor.get("split_level") or floor.get("non_continuous"):
            return False
        source = elevation_source(floor)
        if source in ELEVATION_EXPLICIT_SOURCES:
            return False
    if lower.get("kind") == "roof":
        # 屋顶层 / 机房层的墙多为女儿墙等非通高墙，不按通高墙顶约束
        return False
    lower_plan = lower.get("plan") or {}
    walls = [wall for wall in lower_plan.get("walls") or [] if isinstance(wall, dict)]
    if walls:
        lower_h = _floor_height(lower)
        full_height = [
            wall for wall in walls
            if wall.get("height") is None or lower_h is None or abs(float(wall["height"]) - lower_h) <= 1.0
        ]
        if not full_height:
            return False
    return True


def building_elevation_conflicts(data, tolerance=1.0):
    """检查整楼相邻楼层墙顶与上层楼面的竖向连续性，返回重叠/断开冲突列表。"""
    floors = [floor for floor in (data.get("floors") or []) if isinstance(floor, dict)]
    by_level = {}
    for floor in floors:
        level = _floor_level_int(floor)
        if level is not None and level not in by_level:
            by_level[level] = floor
    above = [by_level[level] for level in sorted(level for level in by_level if level >= 1)]
    below = [by_level[level] for level in sorted(level for level in by_level if level < 1)]
    # 相邻楼面按竖向顺序排列：地下最低层 → … → 地下一层 → 首层 → 地上各层，跨地下室/首层交界同样核对
    ordered = below + above
    pairs = list(zip(ordered, ordered[1:]))
    conflicts = []
    for lower, upper in pairs:
        if not _continuity_expected(lower, upper):
            continue
        lower_elevation = _floor_elevation(lower)
        upper_elevation = _floor_elevation(upper)
        lower_height = _floor_height(lower)
        if lower_elevation is None or upper_elevation is None or lower_height is None:
            continue
        top = lower_elevation + lower_height
        deviation = top - upper_elevation
        if abs(deviation) <= tolerance:
            continue
        kind = "overlap" if deviation > 0 else "gap"
        action = "重叠" if deviation > 0 else "断开"
        conflicts.append({
            "lower_level": lower.get("level"),
            "upper_level": upper.get("level"),
            "kind": kind,
            "deviation_mm": round(deviation, 1),
            "message": "第 %s 层墙顶 %.0f mm 与第 %s 层楼面 %.0f mm 不连续（%s %.0f mm），请调整层高或楼层标高后重新核对" % (
                lower.get("level"), top, upper.get("level"), upper_elevation, action, abs(deviation)),
        })
    return conflicts
