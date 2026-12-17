#!/usr/bin/env python3
"""构件证据台账：为每个门窗洞口汇总平面、门窗表、立面校准的来源、定位与冲突。

用法：
  python plan_evidence.py --plan plan.json [--source 图纸.dxf] [--frame 门窗表] [--out evidence.json]
  python plan_evidence.py --plan building.json --source 图纸.dxf

输出 schema 为 design-agent/component-evidence@1：
- components：逐构件记录楼层、所在墙、沿墙范围、宽/高/窗台取值及各自来源（plan / schedule / elevation）；
- conflicts：同一构件在平面与门窗表之间的尺寸冲突；issues 保留漏项/数量/表外洞口等问题；
- summary：构件数、已匹配数、冲突数、仅平面来源数。

plan.json 已内嵌 opening_evidence（plan_extract 自动解析门窗表）时可直接使用；指定 --source 时重新解析门窗表。
"""
import argparse
import json
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import plan_schedule  # noqa: E402

SCHEMA = "design-agent/component-evidence@1"
TOLERANCE_MM = 20.0


def _load_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def _iter_floors(plan):
    if isinstance(plan, dict) and plan.get("schema") == "design-agent/building@1":
        for index, floor in enumerate(plan.get("floors") or []):
            level = str(floor.get("level", index + 1))
            floor_plan = floor.get("plan") if isinstance(floor.get("plan"), dict) else floor
            yield level, floor_plan
    elif isinstance(plan, dict):
        yield str(plan.get("level", 1)), plan


def _wall_lookup(floor_plan):
    return {str(wall.get("id")): wall for wall in floor_plan.get("walls") or [] if isinstance(wall, dict)}


def _opening_location(level, opening, walls):
    wall = walls.get(str(opening.get("wall")))
    offset = opening.get("offset")
    width = opening.get("width")
    location = {
        "floor": level,
        "wall": opening.get("wall"),
        "offset_mm": offset,
        "span_mm": [offset, (float(offset) + float(width))] if isinstance(offset, (int, float)) and isinstance(width, (int, float)) else None,
        "type": opening.get("type"),
        "code": opening.get("code"),
    }
    if wall:
        location["wall_start"] = wall.get("start")
        location["wall_end"] = wall.get("end")
    return location


def _embedded_evidence(floor_plan):
    """读取 plan_extract 写入的 opening_evidence（兼容单层与整楼）。"""
    rows, issues = [], []
    for evidence_key in ("opening_evidence",):
        evidence = floor_plan.get(evidence_key)
        if isinstance(evidence, dict):
            rows.extend(evidence.get("evidence") or [])
            issues.extend(evidence.get("issues") or [])
    return rows, issues


def build_evidence(plan, source=None, schedule_entries=None, frame=None, tolerance=TOLERANCE_MM):
    # 1) 收集门窗表对照行与问题：显式 source 优先，其次 plan 内嵌 opening_evidence
    schedule_rows = {}
    issues = []
    schedule_source_file = source
    if schedule_entries is not None:
        comparison = plan_schedule.compare_openings(plan, schedule_entries, source=source, tolerance=tolerance)
        issues.extend(comparison.get("issues") or [])
        for row in comparison.get("evidence") or []:
            key = (str(row.get("floor")), str(row.get("opening_id")))
            schedule_rows[key] = row
    else:
        for level, floor_plan in _iter_floors(plan):
            rows, embedded_issues = _embedded_evidence(floor_plan)
            for issue in embedded_issues:
                issue = dict(issue)
                issue.setdefault("floor", level)
                issues.append(issue)
            for row in rows:
                key = (str(row.get("floor") or level), str(row.get("opening_id")))
                schedule_rows[key] = row

    components = []
    for level, floor_plan in _iter_floors(plan):
        walls = _wall_lookup(floor_plan)
        for opening in floor_plan.get("openings") or []:
            if not isinstance(opening, dict):
                continue
            opening_id = str(opening.get("id") or "")
            code = str(opening.get("code") or "").strip()
            width = opening.get("width")
            height = opening.get("height")
            sill = opening.get("sill")
            schedule_row = schedule_rows.get((level, opening_id))
            schedule_source = None
            if schedule_row:
                for entry in schedule_row.get("sources") or []:
                    if entry.get("kind") == "schedule":
                        schedule_source = entry
                        break
            conflicts = []
            if schedule_source:
                expected_width = schedule_source.get("width")
                expected_height = schedule_source.get("height")
                if isinstance(width, (int, float)) and isinstance(expected_width, (int, float)) and abs(float(width) - float(expected_width)) > tolerance:
                    conflicts.append({
                        "field": "width",
                        "plan": width,
                        "schedule": expected_width,
                        "delta": round(float(width) - float(expected_width), 2),
                        "message": f"宽度冲突：平面 {width}mm，门窗表 {expected_width}mm",
                    })
                if isinstance(height, (int, float)) and isinstance(expected_height, (int, float)) and abs(float(height) - float(expected_height)) > tolerance:
                    conflicts.append({
                        "field": "height",
                        "plan": height,
                        "schedule": expected_height,
                        "delta": round(float(height) - float(expected_height), 2),
                        "message": f"高度冲突：平面 {height}mm，门窗表 {expected_height}mm",
                    })

            sources = [{
                "kind": "plan",
                "file": (floor_plan.get("source") or {}).get("file") if isinstance(floor_plan.get("source"), dict) else None,
                "floor": level,
                "opening_id": opening.get("id"),
                "wall": opening.get("wall"),
                "offset": opening.get("offset"),
                "width": width,
                "height": height,
                "sill": sill,
                "sill_source": opening.get("sill_source"),
                "height_source": opening.get("height_source"),
            }]
            if schedule_source:
                sources.append({
                    "kind": "schedule",
                    "file": schedule_source_file or (schedule_row.get("sources") or [{}])[0].get("file"),
                    "floor": level,
                    "code": schedule_source.get("code") or code,
                    "width": schedule_source.get("width"),
                    "height": schedule_source.get("height"),
                    "count": schedule_source.get("count"),
                })
            elevation_used = opening.get("sill_source") == "elevation" or opening.get("height_source") == "elevation"
            if elevation_used:
                sources.append({
                    "kind": "elevation",
                    "file": opening.get("elevation_source") or None,
                    "frame": opening.get("elevation_frame") or None,
                    "frame_label": opening.get("elevation_frame_label") or None,
                    "title": opening.get("elevation_title") or None,
                    "floor": level,
                    "sill": sill,
                    "sill_source": opening.get("sill_source"),
                    "height": height,
                    "height_source": opening.get("height_source"),
                    "note": "立面/剖面校准结果",
                })

            width_sources = ["plan"] + (["schedule"] if schedule_source else [])
            height_from_elevation = opening.get("height_source") == "elevation"
            height_sources = ["plan"] + (["schedule"] if schedule_source else []) + (["elevation"] if height_from_elevation else [])
            sill_sources = ["plan"] + (["elevation"] if elevation_used else [])
            values = {
                "width": {"value": width, "unit": "mm", "sources": width_sources,
                          "consistent": not any(item["field"] == "width" for item in conflicts)},
                "height": {"value": height, "unit": "mm", "sources": height_sources,
                           "source": opening.get("height_source") or "plan",
                           "consistent": not any(item["field"] == "height" for item in conflicts)},
                "sill": {"value": sill, "unit": "mm", "sources": sill_sources,
                         "source": opening.get("sill_source") or "plan"},
            }
            if conflicts:
                status = "conflict"
            elif schedule_source:
                status = "matched"
            else:
                status = "plan_only"
            components.append({
                "component_id": f"{level}/{opening.get('id')}",
                "opening_id": opening.get("id"),
                "code": code or None,
                "floor": level,
                "type": opening.get("type"),
                "location": _opening_location(level, opening, walls),
                "width": width,
                "height": height,
                "sill": sill,
                "values": values,
                "sources": sources,
                "conflicts": conflicts,
                "status": status,
            })

    # 把构件级冲突同步进 issues（已有同构件 size_mismatch 时不重复追加）
    existing_mismatch = {
        (str(issue.get("floor")), str(issue.get("opening_id")))
        for issue in issues if issue.get("kind") == "size_mismatch"
    }
    for component in components:
        for conflict in component["conflicts"]:
            key = (str(component["floor"]), str(component["opening_id"]))
            if key in existing_mismatch:
                continue
            issues.append({
                "kind": "size_mismatch",
                "severity": "error",
                "code": component.get("code"),
                "floor": component["floor"],
                "opening_id": component["opening_id"],
                "wall": component["location"].get("wall"),
                "field": conflict["field"],
                "message": f"{component['component_id']} {conflict['message']}",
            })

    by_kind = {}
    for component in components:
        for source_entry in component["sources"]:
            kind = source_entry.get("kind")
            by_kind[kind] = by_kind.get(kind, 0) + 1
    return {
        "schema": SCHEMA,
        "ok": not any(issue.get("severity") == "error" for issue in issues),
        "plan_schema": plan.get("schema") if isinstance(plan, dict) else None,
        "schedule_source": schedule_source_file,
        "schedule_frame": frame,
        "components": components,
        "issues": issues,
        "summary": {
            "components": len(components),
            "matched": sum(1 for item in components if item["status"] == "matched"),
            "conflicts": sum(1 for item in components if item["status"] == "conflict"),
            "plan_only": sum(1 for item in components if item["status"] == "plan_only"),
            "issues": len(issues),
            "errors": sum(1 for issue in issues if issue.get("severity") == "error"),
            "warnings": sum(1 for issue in issues if issue.get("severity") != "error"),
            "source_kinds": by_kind,
        },
    }


def format_text(report):
    summary = report["summary"]
    lines = ["# 构件证据台账"]
    lines.append(
        f"- 构件 {summary['components']} 个：已匹配 {summary['matched']}，冲突 {summary['conflicts']}，"
        f"仅平面来源 {summary['plan_only']}；问题 {summary['issues']}（错误 {summary['errors']}）"
    )
    if report.get("schedule_source"):
        lines.append(f"- 门窗表来源：{report['schedule_source']}" + (f"（图幅 {report['schedule_frame']}）" if report.get("schedule_frame") else ""))
    for component in report["components"]:
        loc = component["location"]
        loc_text = f"{component['floor']} 墙 {loc.get('wall')} 偏移 {loc.get('offset_mm')}mm"
        if loc.get("span_mm"):
            loc_text += f"（范围 {loc['span_mm'][0]}–{loc['span_mm'][1]}mm）"
        source_labels = "/".join(entry["kind"] for entry in component["sources"])
        lines.append(
            f"- {component['component_id']} {component.get('code') or '无编号'} [{component['status']}] "
            f"{loc_text}；宽 {component['width']} 高 {component['height']} 窗台 {component['sill']}；来源 {source_labels}"
        )
        for conflict in component["conflicts"]:
            lines.append(f"  - 冲突：{conflict['message']}")
        values = component["values"]
        lines.append(
            f"  - 来源明细：宽 {','.join(values['width']['sources'])}；高 {','.join(values['height']['sources'])}；"
            f"窗台 {','.join(values['sill']['sources'])}（{values['sill']['source']}）"
        )
        elev_source = next((entry for entry in component["sources"] if entry.get("kind") == "elevation"), None)
        if elev_source:
            file_name = elev_source.get("file") or "未记录文件"
            extra = []
            if elev_source.get("frame_label") or elev_source.get("frame"):
                extra.append("图幅 " + str(elev_source.get("frame_label") or elev_source.get("frame")))
            if elev_source.get("title"):
                extra.append(str(elev_source.get("title")))
            lines.append(f"  - 立面来源：{file_name}" + (f"（{'，'.join(extra)}）" if extra else ""))
    other_issues = [issue for issue in report["issues"] if issue.get("kind") != "size_mismatch"]
    if other_issues:
        lines.append("")
        lines.append("## 其他问题")
        for issue in other_issues:
            lines.append(f"- [{issue.get('severity')}] {issue.get('kind')}：{issue.get('message')}")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description="门窗洞口构件证据台账")
    parser.add_argument("--plan", required=True, help="plan.json 或 building.json")
    parser.add_argument("--source", help="含门窗表的 DWG/DXF；不给时使用 plan 内嵌 opening_evidence")
    parser.add_argument("--frame", help="门窗表图幅编号")
    parser.add_argument("--tolerance", type=float, default=TOLERANCE_MM, help="尺寸容差 mm，默认 20")
    parser.add_argument("--out", help="输出 JSON 路径")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    args = parser.parse_args()
    try:
        plan = _load_json(args.plan)
        schedule_entries = None
        if args.source:
            schedule = plan_schedule.extract_schedule(args.source, frame=args.frame)
            schedule_entries = schedule.get("entries") or []
    except (OSError, ValueError, RuntimeError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 2
    report = build_evidence(plan, args.source, schedule_entries, args.frame, args.tolerance)
    if args.out:
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(format_text(report))
        if args.out:
            print(f"- 已写入 {Path(args.out).resolve()}")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
