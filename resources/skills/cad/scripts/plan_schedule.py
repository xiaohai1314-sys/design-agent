#!/usr/bin/env python3
"""门窗表解析与平面洞口核对：把图纸里的门窗表条目与 plan.json 的洞口逐项比对，输出证据与冲突。

用法：
  python plan_schedule.py <图纸.dwg|dxf> [--plan plan.json] [--frame 门窗表图幅] [--out evidence.json]

不传 --plan 时只解析门窗表；传入 --plan 时输出 design-agent/opening-evidence@1：
每条洞口记录平面来源与门窗表来源（编号、宽高、数量），冲突项区分漏项、数量不符、尺寸不符与表外洞口。
"""
import argparse
import json
import re
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import cad_core  # noqa: E402
import plan_frames  # noqa: E402
import plan_opening  # noqa: E402

SCHEMA = "design-agent/opening-evidence@1"
SIZE_RE = re.compile(r"(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)")
NUMBER_RE = re.compile(r"^\d+(?:\.\d+)?$")
HEADER_RE = re.compile(r"编号|代号|门窗|洞口|尺寸|宽|高|数量|备注|楼层|图集")


def _clean(value):
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _to_mm(value):
    number = float(value)
    # 门窗表尺寸通常直接写毫米；写成 0.9×2.1 这类米制数值时换算到毫米
    if number < 50:
        number *= 1000.0
    return int(round(number))


def _rows(texts):
    """把图框内文字按基线 y 分组为表格行，行内按 x 从左到右排序。"""
    items = [text for text in texts if text.get("anchor") and _clean(text.get("text"))]
    if not items:
        return []
    heights = [float(text.get("height") or 0) for text in items if float(text.get("height") or 0) > 0]
    heights.sort()
    median_height = heights[len(heights) // 2] if heights else 250.0
    tolerance = max(40.0, median_height * 0.6)
    ordered = sorted(items, key=lambda text: (-float(text["anchor"][1]), float(text["anchor"][0])))
    rows = []
    for text in ordered:
        y = float(text["anchor"][1])
        if not rows or abs(rows[-1]["y"] - y) > tolerance:
            rows.append({"y": y, "items": [text]})
        else:
            rows[-1]["items"].append(text)
    result = []
    for row in rows:
        cells = sorted(row["items"], key=lambda text: float(text["anchor"][0]))
        result.append({"y": row["y"], "cells": [_clean(cell.get("text")) for cell in cells if _clean(cell.get("text"))]})
    return result


CHINESE_FLOOR_NUMBERS = {
    "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10,
    "十一": 11, "十二": 12, "十三": 13, "十四": 14, "十五": 15, "十六": 16, "十七": 17, "十八": 18,
    "十九": 19, "二十": 20,
}
_FLOOR_NUM = r"(?:地下|负)?(?:第)?(?:-?\d+|[一二三四五六七八九十]+)\s*(?:层|F|f|楼)?"
_FLOOR_B = r"[Bb]-?\d+(?:层|F|f|楼)?"
_FLOOR_WORD = r"首层|底层"
FLOOR_TOKEN = rf"(?:{_FLOOR_NUM}|{_FLOOR_B}|{_FLOOR_WORD})"
# 楼层范围必须带明确的楼层后缀（如 1~3层、1-3F），避免把“1-3号楼”“建施02-05”当成层号范围
_FLOOR_RANGE_START = rf"(?:{_FLOOR_NUM}|{_FLOOR_B}|{_FLOOR_WORD})"
_FLOOR_RANGE_END = r"(?:(?:地下|负)?(?:第)?(?:-?\d+|[一二三四五六七八九十]+)\s*(?:层|F|f)|[Bb]-?\d+\s*(?:层|F|f))"
FLOOR_RANGE_RE = re.compile(rf"({_FLOOR_RANGE_START})\s*[~～至到—–-]\s*({_FLOOR_RANGE_END})")
FLOOR_RANGE_UNITLESS_RE = re.compile(r"^(\d+)\s*[~～至到—–-]\s*(\d+)$")
SINGLE_FLOOR_RE = re.compile(
    r"(?:(?:地下|负)?(?:第)?(?:-?\d+|[一二三四五六七八九十]+)(?:层|F|f|楼)|[Ll]\d+|[Bb]-?\d+(?:层|F|f|楼)?|首层|底层)"
)
EXPLICIT_FLOOR_RE = re.compile(
    r"^(?:(?:地下|负)?(?:第)?(?:-?\d+|[一二三四五六七八九十]+)(?:层|F|f|楼)|[Ll]\d+|首层|底层|[Bb]-?\d+(?:层|F|f|楼)?)$"
)


def _normalize_floor(value):
    """把 1 / "1" / "1F" / "一层" / "地下一层" / "B1层" / "首层" 统一成整数楼层号；无法识别返回 None。"""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return int(value) if float(value).is_integer() else None
    text = re.sub(r"\s+", "", str(value))
    if not text:
        return None
    if text in ("首层", "底层", "一层"):
        return 1
    match = re.match(r"^[Bb](-?\d+)(?:层|F|f|楼)?$", text)
    if match:
        return -abs(int(match.group(1)))
    underground = text.startswith("地下") or text.startswith("负") or text.startswith("-")
    text = text.replace("地下", "").replace("负", "-")
    match = re.match(r"^[Bb](-?\d+)(?:层|F|f|楼)?$", text)
    if match:
        return -abs(int(match.group(1)))
    match = re.match(r"^[Ll]?(-?\d+)(?:层|F|f|楼)?$", text)
    if match:
        number = int(match.group(1))
        return -abs(number) if underground else number
    match = re.match(r"^(?:第)?-?([一二三四五六七八九十]+)(?:层|楼)?$", text)
    if match and match.group(1) in CHINESE_FLOOR_NUMBERS:
        number = CHINESE_FLOOR_NUMBERS[match.group(1)]
        return -number if underground else number
    return None


def _parse_floor_range(value, allow_unitless=False):
    """解析 "1~3层" / "1-3F" / "地下一层~三层" 为楼层号列表；不是范围返回 None。

    allow_unitless 仅用于明确是「楼层」列的单元格，例如 "1~3"；图名与普通单元格必须带层/F 后缀，
    避免把楼号区间（1-3号楼）或图号区间（建施02-05）误识别为楼层范围。
    """
    if value is None or isinstance(value, (int, float, list, tuple)):
        return None
    text = re.sub(r"\s+", "", str(value))
    if not text:
        return None
    match = FLOOR_RANGE_RE.search(text)
    if match:
        start = _normalize_floor(match.group(1))
        end = _normalize_floor(match.group(2))
    elif allow_unitless:
        bare = FLOOR_RANGE_UNITLESS_RE.match(text)
        if not bare:
            return None
        start, end = int(bare.group(1)), int(bare.group(2))
    else:
        return None
    if start is None or end is None:
        return None
    low, high = sorted((start, end))
    floors = [number for number in range(low, high + 1) if number != 0]
    return floors or None


def _floor_key(value):
    normalized = _normalize_floor(value)
    return str(normalized) if normalized is not None else str(value).strip()


def _scope_from_label(label):
    """从图幅图名判断门窗表范围：整楼表、分层表、楼层范围表或未明。"""
    text = re.sub(r"\s+", "", str(label or ""))
    if not text:
        return None, None
    if any(word in text for word in ("整楼", "全楼", "总门窗表", "门窗表总", "汇总")):
        return "building", None
    floors = _parse_floor_range(text)
    if floors:
        if len(floors) == 1:
            return "floor", floors[0]
        return "floor_range", floors
    match = SINGLE_FLOOR_RE.search(text)
    if match:
        floor = _normalize_floor(match.group(0))
        if floor is not None:
            return "floor", floor
    return None, None


def parse_schedule_texts(texts, *, frame=None, frame_label=None):
    """从门窗表区域的文字中解析条目：[{code,width,height,count,kind,row}]。

    识别到「楼层」列或图名/行内楼层标记时写入 floor；图名明确为整楼表时写入 scope=building。
    """
    label_scope, label_value = _scope_from_label(frame_label)
    label_floor = label_value if label_scope == "floor" else None
    label_floors = label_value if label_scope == "floor_range" else None
    entries = []
    floor_column = None
    count_column = None
    for row in _rows(texts):
        cells = row["cells"]
        if not cells:
            continue
        joined = " ".join(cells)
        if HEADER_RE.search(joined) and not any(plan_opening.parse_opening_code(cell) for cell in cells):
            for index, cell in enumerate(cells):
                compact = re.sub(r"\s+", "", cell)
                if floor_column is None and ("楼层" in compact or compact in ("层", "层号")):
                    floor_column = index
                if count_column is None and ("数量" in compact or compact in ("樘数", "个数")):
                    count_column = index
            continue
        code = None
        code_index = None
        for index, cell in enumerate(cells):
            compact = cell.replace(" ", "")
            if plan_opening.parse_opening_code(compact):
                code = compact
                code_index = index
                break
        if not code:
            continue
        width = height = None
        count = None
        size_cell_index = None
        for index, cell in enumerate(cells):
            match = SIZE_RE.search(cell)
            if match:
                width, height = _to_mm(match.group(1)), _to_mm(match.group(2))
                size_cell_index = index
                break
        if width is None:
            numbers = []
            for index, cell in enumerate(cells):
                if index == code_index:
                    continue
                compact = cell.replace(",", "").strip()
                if NUMBER_RE.match(compact):
                    numbers.append((index, float(compact)))
            dims = [(index, value) for index, value in numbers if value >= 200]
            if len(dims) >= 2:
                width, height = int(round(dims[0][1])), int(round(dims[1][1]))
                size_cell_index = dims[1][0]
                rest = [
                    value for index, value in numbers
                    if index > size_cell_index and index != floor_column
                    and value == int(value) and 0 < value < 10000
                ]
                if rest and count_column is None:
                    count = int(rest[0])
        if width is None or height is None:
            parsed = plan_opening.parse_opening_code(code)
            if parsed:
                width, height = parsed["width"], parsed["height"]
        if width is None or height is None:
            continue
        if count is None and count_column is not None and count_column < len(cells):
            compact = cells[count_column].replace(",", "").strip()
            match = re.match(r"^(\d+)(?:樘|扇|个)?$", compact)
            if match:
                count = int(match.group(1))
        if count is None:
            for index, cell in enumerate(cells):
                if index in (code_index, size_cell_index, floor_column):
                    continue
                compact = cell.replace(",", "").strip()
                if NUMBER_RE.match(compact):
                    value = float(compact)
                    if value == int(value) and 0 < value <= 999:
                        count = int(value)
                        break
        parsed = plan_opening.parse_opening_code(code) or {}
        row_floor = None
        row_floors = None
        if floor_column is not None and floor_column < len(cells):
            floor_cell = cells[floor_column]
            row_floors = _parse_floor_range(floor_cell, allow_unitless=True)
            if row_floors is None:
                row_floor = _normalize_floor(floor_cell)
        if row_floor is None and row_floors is None:
            for index, cell in enumerate(cells):
                if index in (code_index, size_cell_index):
                    continue
                compact = re.sub(r"\s+", "", cell.strip())
                if not compact:
                    continue
                floors = _parse_floor_range(compact)
                if floors:
                    row_floors = floors
                    break
                if EXPLICIT_FLOOR_RE.match(compact):
                    row_floor = _normalize_floor(compact)
                    if row_floor is not None:
                        break
        if row_floor is None and row_floors is None and label_scope == "floor":
            row_floor = label_floor
        entry = {
            "code": code,
            "kind": parsed.get("kind") or ("door" if code.upper().startswith("M") else "window"),
            "width": int(width),
            "height": int(height),
            "count": count,
            "row": joined,
        }
        if row_floor is not None:
            entry["floor"] = row_floor
        if row_floors:
            if len(row_floors) == 1:
                entry["floor"] = row_floors[0]
            else:
                entry["scope"] = "floor_range"
                entry["floors"] = row_floors
                entry["floor_range"] = [row_floors[0], row_floors[-1]]
        if label_scope == "building":
            entry["scope"] = "building"
        elif label_scope == "floor_range" and row_floor is None and not row_floors:
            entry["scope"] = "floor_range"
            entry["floors"] = list(label_floors or [])
            if label_floors:
                entry["floor_range"] = [label_floors[0], label_floors[-1]]
        if frame:
            entry["frame"] = frame
        if frame_label:
            entry["frame_label"] = frame_label
        entries.append(entry)
    return entries


def schedule_from_collected(collected, *, frame=None):
    """从已遍历的图纸数据里找门窗表图框并解析条目（不重新打开图纸）。"""
    texts = collected.get("texts") or []
    frames = cad_core.top_level_frames(collected)
    if frame:
        wanted = str(frame).strip().casefold()
        frames = [item for item in frames if wanted in (
            item["id"].casefold(), item["id"].split(":", 1)[-1].casefold()
        )]
    found = []
    all_entries = []
    for item in frames:
        label = item.get("label") or item.get("largestText") or ""
        if frame is None and "门窗表" not in re.sub(r"\s+", "", label):
            continue
        box = item["bbox"]
        inside = [
            text for text in texts
            if text.get("anchor") and cad_core.point_in_bbox(text["anchor"], box)
        ]
        entries = parse_schedule_texts(inside, frame=item["id"], frame_label=label)
        found.append({
            "frame": item["id"],
            "label": label,
            "entries": entries,
        })
        all_entries.extend(entries)
    return {
        "schema": "design-agent/opening-schedule@1",
        "frames": found,
        "entries": all_entries,
    }


def extract_schedule(source, *, frame=None, layout="model"):
    """读取 DWG/DXF 并解析其中的门窗表图框。"""
    source = Path(source).resolve()
    document, warnings = cad_core.open_document(source)
    spec = cad_core.find_layout(document, layout)
    try:
        key = cad_core.source_cache_key(source)
    except OSError:
        key = None
    collected = cad_core.collect_layout_cached(spec, key)
    result = schedule_from_collected(collected, frame=frame)
    result["source"] = str(source)
    result["warnings"] = list(warnings)
    return result


def _plan_floors(plan):
    if isinstance(plan, dict) and plan.get("schema") == "design-agent/building@1":
        for index, floor in enumerate(plan.get("floors") or []):
            yield str(floor.get("level", index + 1)), floor.get("plan") or {}
    else:
        yield str(plan.get("level", 1) if isinstance(plan, dict) else 1), plan if isinstance(plan, dict) else {}


def _entry_scope(entry, default_scope=None):
    """返回 (scope, floor_key)：scope 为 building / floor / floor_range / unknown / None。"""
    raw = str(entry.get("scope") or "").strip().lower()
    floor_raw = entry.get("floor")
    if floor_raw is None:
        floor_raw = entry.get("level")
    if floor_raw is None:
        floor_raw = entry.get("storey")
    floor = _normalize_floor(floor_raw)
    range_raw = entry.get("floors")
    if range_raw is None:
        range_raw = entry.get("floor_range")
    range_floors = None
    if floor is None and isinstance(floor_raw, (list, tuple)):
        range_raw = floor_raw
    elif floor is None and floor_raw is not None and range_raw is None:
        # 条目直接把 "1~3层" 写在 floor 字段里
        parsed_floor_range = _parse_floor_range(floor_raw)
        if parsed_floor_range:
            range_floors = parsed_floor_range
    if range_floors is None and isinstance(range_raw, list):
        normalized = []
        for item in range_raw:
            number = _normalize_floor(item)
            if number is not None and number not in normalized:
                normalized.append(number)
        if normalized:
            range_floors = normalized
    elif range_floors is None and range_raw is not None:
        range_floors = _parse_floor_range(range_raw)
    if raw in ("building", "whole", "all", "整楼", "全楼", "总表"):
        return "building", None
    if raw in ("unknown", "unspecified", "未明", "范围未明"):
        return "unknown", None
    if raw in ("floor_range", "range", "floors", "分层范围", "楼层范围"):
        return ("floor_range", range_floors) if range_floors else ("unknown", None)
    if raw in ("floor", "storey", "分层", "楼层"):
        return ("floor", str(floor)) if floor is not None else ("unknown", None)
    if floor is not None:
        return "floor", str(floor)
    if range_floors:
        return "floor_range", range_floors
    label_scope, label_value = _scope_from_label(entry.get("frame_label") or entry.get("label"))
    if label_scope == "building":
        return "building", None
    if label_scope == "floor_range":
        return "floor_range", label_value
    if label_scope == "floor" and label_value is not None:
        return "floor", str(label_value)
    if default_scope:
        if isinstance(default_scope, tuple):
            return default_scope
        if default_scope == "floor":
            return "unknown", None
        return default_scope, None
    return None, None


def compare_openings(plan, schedule_entries, *, source=None, tolerance=20, schedule_scope=None):
    """逐条比对平面洞口与门窗表，输出证据与冲突（漏项、数量、尺寸、表外洞口）。

    范围规则：整楼表（显式 scope=building，或整楼输入下未注明楼层的表）先汇总各层再核对总数；
    分层表（条目带 floor/level 或图名注明楼层）只核对对应楼层；范围未明时只给出待确认提示，不逐层误报。
    """
    floors = []
    evidence = []
    issues = []
    uncoded = []
    for level, floor_plan in _plan_floors(plan):
        by_code = {}
        for opening in floor_plan.get("openings") or []:
            code = str(opening.get("code") or "").strip()
            if not code:
                uncoded.append({
                    "floor": level,
                    "id": opening.get("id"),
                    "wall": opening.get("wall"),
                    "type": opening.get("type"),
                    "width": opening.get("width"),
                    "height": opening.get("height"),
                })
                continue
            by_code.setdefault(code.upper(), []).append(opening)
        floors.append({"level": str(level), "key": _floor_key(level), "plan": floor_plan, "by_code": by_code})
    floor_by_key = {floor["key"]: floor for floor in floors}
    is_building = isinstance(plan, dict) and plan.get("schema") == "design-agent/building@1"
    multi_floor = is_building and len(floors) > 1
    if schedule_scope is None:
        if multi_floor:
            default_scope = ("building", None)
        elif len(floors) == 1:
            default_scope = ("floor", floors[0]["key"])
        else:
            default_scope = None
    elif schedule_scope == "building":
        default_scope = ("building", None)
    elif schedule_scope == "floor":
        default_scope = ("floor", floors[0]["key"]) if len(floors) == 1 else ("unknown", None)
    else:
        default_scope = ("unknown", None)

    whole_entries = []
    floor_groups = {}
    range_groups = {}
    unknown_entries = []
    missing_floor_entries = []
    direct_floor_used = False
    range_used = False
    for entry in schedule_entries or []:
        if not isinstance(entry, dict) or not entry.get("code"):
            continue
        scope, floor_key = _entry_scope(entry, default_scope)
        if scope is None:
            scope = "building" if multi_floor else "floor"
        if scope == "building":
            whole_entries.append(entry)
        elif scope == "floor":
            if floor_key is None:
                unknown_entries.append(entry)
            elif floor_key not in floor_by_key:
                missing_floor_entries.append((entry, floor_key))
            else:
                direct_floor_used = True
                floor_groups.setdefault(floor_key, []).append(entry)
        elif scope == "floor_range":
            keys = floor_key if isinstance(floor_key, list) else []
            if not keys:
                unknown_entries.append(entry)
                continue
            existing_keys = []
            for key in keys:
                key_text = str(key)
                if key_text not in floor_by_key:
                    missing_floor_entries.append((entry, key_text))
                else:
                    range_used = True
                    if key_text not in existing_keys:
                        existing_keys.append(key_text)
            if existing_keys:
                # 楼层范围表按范围内各层合计数量核对（例如 1~3 层表数量为三层合计）
                range_groups.setdefault(tuple(existing_keys), []).append(entry)
        else:
            unknown_entries.append(entry)

    def index_entries(entries):
        grouped = {}
        for entry in entries:
            grouped.setdefault(str(entry["code"]).upper(), []).append(entry)
        return grouped

    def record_match(level, opening, expected, schedule_scope_label):
        width = float(opening.get("width") or 0)
        height = float(opening.get("height") or 0)
        size_ok = abs(width - expected["width"]) <= tolerance and abs(height - expected["height"]) <= tolerance
        if not size_ok:
            issues.append({
                "kind": "size_mismatch",
                "severity": "error",
                "code": expected["code"],
                "floor": level,
                "opening_id": opening.get("id"),
                "wall": opening.get("wall"),
                "message": "门窗表 %s 为 %s×%s，平面洞口 %s（墙 %s）为 %s×%s"
                % (expected["code"], expected["width"], expected["height"], opening.get("id"),
                   opening.get("wall"), width, height),
            })
        evidence.append({
            "code": expected["code"],
            "floor": level,
            "opening_id": opening.get("id"),
            "wall": opening.get("wall"),
            "type": opening.get("type"),
            "offset": opening.get("offset"),
            "width": width,
            "height": height,
            "sill": opening.get("sill"),
            "sill_source": opening.get("sill_source"),
            "height_source": opening.get("height_source"),
            "sources": [
                {
                    "kind": "plan",
                    "file": source,
                    "width": width,
                    "height": height,
                    "sill": opening.get("sill"),
                    "sill_source": opening.get("sill_source"),
                    "height_source": opening.get("height_source"),
                },
                {
                    "kind": "schedule",
                    "file": source,
                    "code": expected["code"],
                    "width": expected["width"],
                    "height": expected["height"],
                    "count": expected.get("count"),
                    "scope": schedule_scope_label,
                },
            ],
            "matched": size_ok,
        })

    # 整楼表：先汇总全部楼层同编号洞口，再核对总数
    whole_by_code = index_entries(whole_entries)
    aggregated = {}
    for floor in floors:
        for code, openings in floor["by_code"].items():
            for opening in openings:
                aggregated.setdefault(code, []).append((floor["level"], opening))
    for key, entries in whole_by_code.items():
        expected = entries[0]
        matches = aggregated.get(key, [])
        if not matches:
            issues.append({
                "kind": "missing_in_plan",
                "severity": "error",
                "code": expected["code"],
                "floor": "整楼",
                "message": "门窗表有 %s（%s×%s，数量 %s），平面中未找到对应洞口"
                % (expected["code"], expected["width"], expected["height"], expected.get("count") or "未注"),
            })
            continue
        expected_count = expected.get("count")
        if expected_count is not None and len(matches) != expected_count:
            issues.append({
                "kind": "count_mismatch",
                "severity": "error",
                "code": expected["code"],
                "floor": "整楼",
                "message": "门窗表 %s 整楼数量 %d，平面中识别到 %d 个" % (expected["code"], expected_count, len(matches)),
            })
        for level, opening in matches:
            record_match(level, opening, expected, "building")

    # 分层表：只核对条目指定的楼层
    floor_indexes = {}
    for floor_key, entries in floor_groups.items():
        floor = floor_by_key[floor_key]
        by_code = index_entries(entries)
        floor_indexes[floor_key] = by_code
        for key, entries_for_code in by_code.items():
            expected = entries_for_code[0]
            matches = floor["by_code"].get(key, [])
            if not matches:
                issues.append({
                    "kind": "missing_in_plan",
                    "severity": "error",
                    "code": expected["code"],
                    "floor": floor["level"],
                    "message": "门窗表有 %s（%s×%s，数量 %s），平面中未找到对应洞口"
                    % (expected["code"], expected["width"], expected["height"], expected.get("count") or "未注"),
                })
                continue
            expected_count = expected.get("count")
            if expected_count is not None and len(matches) != expected_count:
                issues.append({
                    "kind": "count_mismatch",
                    "severity": "error",
                    "code": expected["code"],
                    "floor": floor["level"],
                    "message": "门窗表 %s 数量 %d，平面中识别到 %d 个" % (expected["code"], expected_count, len(matches)),
                })
            for opening in matches:
                record_match(floor["level"], opening, expected, "floor")

    # 楼层范围表：汇总范围内各层同编号洞口后核对合计数量（与整楼表口径一致，但只覆盖指定楼层范围）
    range_floor_codes = {}
    for range_keys, entries in range_groups.items():
        range_floors = [floor_by_key[key] for key in range_keys]
        range_levels = [floor["level"] for floor in range_floors]
        range_label = (
            "%s~%s层" % (range_levels[0], range_levels[-1])
            if len(range_levels) > 1 else str(range_levels[0])
        )
        by_code = index_entries(entries)
        range_aggregated = {}
        for floor in range_floors:
            for code, openings in floor["by_code"].items():
                for opening in openings:
                    range_aggregated.setdefault(code, []).append((floor["level"], opening))
        for key, entries_for_code in by_code.items():
            expected = entries_for_code[0]
            matches = range_aggregated.get(key, [])
            if not matches:
                issues.append({
                    "kind": "missing_in_plan",
                    "severity": "error",
                    "code": expected["code"],
                    "floor": range_label,
                    "message": "门窗表有 %s（%s×%s，数量 %s），%s 平面中未找到对应洞口"
                    % (expected["code"], expected["width"], expected["height"], expected.get("count") or "未注", range_label),
                })
                continue
            expected_count = expected.get("count")
            if expected_count is not None and len(matches) != expected_count:
                issues.append({
                    "kind": "count_mismatch",
                    "severity": "error",
                    "code": expected["code"],
                    "floor": range_label,
                    "message": "门窗表 %s 在 %s 合计数量 %d，平面中识别到 %d 个"
                    % (expected["code"], range_label, expected_count, len(matches)),
                })
            for level, opening in matches:
                record_match(level, opening, expected, "floor_range")
            for floor in range_floors:
                range_floor_codes.setdefault(floor["key"], set()).add(key)

    for entry in unknown_entries:
        issues.append({
            "kind": "schedule_scope_unknown",
            "severity": "warning",
            "code": entry.get("code"),
            "floor": entry.get("floor"),
            "message": "门窗表 %s 未注明楼层范围，无法确认是整楼表还是分层表，请确认后核对"
            % entry.get("code"),
        })
    for entry, floor_key in missing_floor_entries:
        issues.append({
            "kind": "schedule_floor_not_found",
            "severity": "warning",
            "code": entry.get("code"),
            "floor": floor_key,
            "message": "门窗表 %s 指定楼层 %s 在平面中不存在，请确认门窗表归属"
            % (entry.get("code"), floor_key),
        })

    # 表外洞口：只对已有适用门窗表范围的楼层检查，避免未提供分层表的楼层被误报
    for floor in floors:
        has_floor_schedule = floor["key"] in floor_indexes or floor["key"] in range_floor_codes
        if not whole_by_code and not has_floor_schedule:
            continue
        known_codes = set(whole_by_code)
        if floor["key"] in floor_indexes:
            known_codes.update(floor_indexes[floor["key"]])
        if floor["key"] in range_floor_codes:
            known_codes.update(range_floor_codes[floor["key"]])
        for key, openings in floor["by_code"].items():
            if key in known_codes:
                continue
            for opening in openings:
                issues.append({
                    "kind": "not_in_schedule",
                    "severity": "warning",
                    "code": opening.get("code"),
                    "floor": floor["level"],
                    "opening_id": opening.get("id"),
                    "wall": opening.get("wall"),
                    "message": "平面洞口 %s（%s）未出现在门窗表中" % (opening.get("id"), opening.get("code")),
                })
                evidence.append({
                    "code": opening.get("code"),
                    "floor": floor["level"],
                    "opening_id": opening.get("id"),
                    "wall": opening.get("wall"),
                    "type": opening.get("type"),
                    "offset": opening.get("offset"),
                    "width": opening.get("width"),
                    "height": opening.get("height"),
                    "sill": opening.get("sill"),
                    "sill_source": opening.get("sill_source"),
                    "height_source": opening.get("height_source"),
                    "sources": [
                        {
                            "kind": "plan",
                            "file": source,
                            "width": opening.get("width"),
                            "height": opening.get("height"),
                            "sill": opening.get("sill"),
                            "sill_source": opening.get("sill_source"),
                            "height_source": opening.get("height_source"),
                        },
                    ],
                    "matched": None,
                })

    errors = [issue for issue in issues if issue["severity"] == "error"]
    scopes = set()
    if whole_by_code:
        scopes.add("building")
    if direct_floor_used:
        scopes.add("floor")
    if range_used:
        scopes.add("floor_range")
    if unknown_entries or missing_floor_entries:
        scopes.add("unknown")
    if len(scopes) > 1:
        resolved_scope = "mixed"
    elif scopes:
        resolved_scope = next(iter(scopes))
    else:
        resolved_scope = "none"
    needs_confirmation = bool(unknown_entries or missing_floor_entries)
    return {
        "schema": SCHEMA,
        "source": source,
        "ok": not errors,
        "schedule_scope": resolved_scope,
        "needs_confirmation": needs_confirmation,
        "issues": issues,
        "evidence": evidence,
        "uncoded_openings": uncoded,
        "summary": {
            "schedule_entries": len(schedule_entries or []),
            "scope": resolved_scope,
            "needs_confirmation": needs_confirmation,
            "evidence": len(evidence),
            "errors": len(errors),
            "warnings": len(issues) - len(errors),
            "uncoded_openings": len(uncoded),
        },
    }


def main():
    cad_core.configure_stdio()
    parser = argparse.ArgumentParser(description="解析门窗表并与 plan.json 洞口核对")
    parser.add_argument("source", help="包含门窗表的 DWG/DXF 路径")
    parser.add_argument("--plan", help="要核对的 plan.json / building.json")
    parser.add_argument("--frame", help="指定门窗表图幅编号（默认自动查找图名含「门窗表」的图框）")
    parser.add_argument("--layout", default="model")
    parser.add_argument("--out", help="输出 JSON 路径")
    args = parser.parse_args()

    schedule = extract_schedule(args.source, frame=args.frame, layout=args.layout)
    if args.plan:
        plan_path = Path(args.plan)
        plan = json.loads(plan_path.read_text(encoding="utf-8-sig"))
        report = compare_openings(plan, schedule["entries"], source=str(plan_path))
        report["schedule_frames"] = schedule["frames"]
        output = report
    else:
        output = schedule
    text = json.dumps(output, ensure_ascii=False, indent=2)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text + "\n", encoding="utf-8")
    print(text)
    if args.plan and not output["ok"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
