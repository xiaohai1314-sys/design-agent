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


def parse_schedule_texts(texts):
    """从门窗表区域的文字中解析条目：[{code,width,height,count,kind,row}]。"""
    entries = []
    for row in _rows(texts):
        cells = row["cells"]
        if not cells:
            continue
        joined = " ".join(cells)
        if HEADER_RE.search(joined) and not any(plan_opening.parse_opening_code(cell) for cell in cells):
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
                rest = [value for index, value in numbers if index > size_cell_index and value == int(value) and 0 < value < 10000]
                if rest:
                    count = int(rest[0])
        if width is None or height is None:
            parsed = plan_opening.parse_opening_code(code)
            if parsed:
                width, height = parsed["width"], parsed["height"]
        if width is None or height is None:
            continue
        if count is None:
            for index, cell in enumerate(cells):
                if index in (code_index, size_cell_index):
                    continue
                compact = cell.replace(",", "").strip()
                if NUMBER_RE.match(compact):
                    value = float(compact)
                    if value == int(value) and 0 < value <= 999:
                        count = int(value)
                        break
        parsed = plan_opening.parse_opening_code(code) or {}
        entries.append({
            "code": code,
            "kind": parsed.get("kind") or ("door" if code.upper().startswith("M") else "window"),
            "width": int(width),
            "height": int(height),
            "count": count,
            "row": joined,
        })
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
        entries = parse_schedule_texts(inside)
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


def compare_openings(plan, schedule_entries, *, source=None, tolerance=20):
    """逐条比对平面洞口与门窗表，输出证据与冲突（漏项、数量、尺寸、表外洞口）。"""
    schedule = {}
    for entry in schedule_entries or []:
        key = entry["code"].upper()
        schedule.setdefault(key, []).append(entry)

    evidence = []
    issues = []
    matched_codes = set()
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
        for key, entries in schedule.items():
            expected = entries[0]
            matches = by_code.get(key, [])
            matched_codes.add(key)
            if not matches:
                issues.append({
                    "kind": "missing_in_plan",
                    "severity": "error",
                    "code": expected["code"],
                    "floor": level,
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
                    "floor": level,
                    "message": "门窗表 %s 数量 %d，平面中识别到 %d 个" % (expected["code"], expected_count, len(matches)),
                })
            for opening in matches:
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
                        },
                    ],
                    "matched": size_ok,
                })
        for key, openings in by_code.items():
            if key in schedule:
                continue
            for opening in openings:
                issues.append({
                    "kind": "not_in_schedule",
                    "severity": "warning",
                    "code": opening.get("code"),
                    "floor": level,
                    "opening_id": opening.get("id"),
                    "wall": opening.get("wall"),
                    "message": "平面洞口 %s（%s）未出现在门窗表中" % (opening.get("id"), opening.get("code")),
                })
                evidence.append({
                    "code": opening.get("code"),
                    "floor": level,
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
    return {
        "schema": SCHEMA,
        "source": source,
        "ok": not errors,
        "issues": issues,
        "evidence": evidence,
        "uncoded_openings": uncoded,
        "summary": {
            "schedule_entries": len(schedule_entries or []),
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
