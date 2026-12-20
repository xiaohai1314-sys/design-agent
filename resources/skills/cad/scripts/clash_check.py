#!/usr/bin/env python3
"""跨专业碰撞检查：梁与风管、管线与洞口等跨专业构件的空间冲突检查与复检差异。

用法：
  python clash_check.py --model 模型构件.json [--previous 上次检查.json] [--out 报告.json]
  python clash_check.py --model 模型构件.json --rules beam:duct,pipe:opening --min-volume 1000

输入模型 schema 为 design-agent/clash-model@1：
  {
    "schema": "design-agent/clash-model@1",
    "levels": [{"id": "1F", "elevation_mm": 0}],
    "components": [
      {"id": "B-101", "discipline": "structure", "kind": "beam", "level": "1F",
       "box": {"min_x": 0, "min_y": 0, "min_z": 2400, "max_x": 6000, "max_y": 300, "max_z": 2900}},
      {"id": "D-201", "discipline": "hvac", "kind": "duct", "level": "1F", "box": {...}},
      {"id": "P-301", "discipline": "plumbing", "kind": "pipe", "level": "1F",
       "start": [1000, 1000, 2600], "end": [5000, 1000, 2600], "diameter": 100},
      {"id": "O-401", "discipline": "architecture", "kind": "opening", "level": "1F", "box": {...}}
    ]
  }

输出 schema 为 design-agent/clash-check@1。每条冲突带构件编号、楼层、重叠坐标中心与包围盒、
可定位视图（level / center / bounds / label），复检用 --previous 区分 new / existing / resolved。
"""
import argparse
import json
import math
import sys
from itertools import combinations
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from geometry_lint_core import aabb_overlap_volume  # noqa: E402

SCHEMA = "design-agent/clash-check@1"
MODEL_SCHEMA = "design-agent/clash-model@1"
DEFAULT_PAIRS = ("beam:duct", "pipe:opening")
DISCIPLINE_BY_KIND = {
    "beam": "structure",
    "duct": "hvac",
    "pipe": "plumbing",
    "opening": "architecture",
}


def _num(value, default=0.0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return float(default)


def _point_box(start, end, radius):
    xs = [_num(start[0]), _num(end[0])]
    ys = [_num(start[1]), _num(end[1])]
    zs = [_num(start[2] if len(start) > 2 else 0), _num(end[2] if len(end) > 2 else 0)]
    return {
        "min_x": min(xs) - radius,
        "max_x": max(xs) + radius,
        "min_y": min(ys) - radius,
        "max_y": max(ys) + radius,
        "min_z": min(zs) - radius,
        "max_z": max(zs) + radius,
    }


BOX_KEYS = ("min_x", "min_y", "min_z", "max_x", "max_y", "max_z")


def _valid_box(box):
    if not isinstance(box, dict):
        return False
    if any(key not in box for key in BOX_KEYS):
        return False
    try:
        values = {key: float(box[key]) for key in BOX_KEYS}
    except (TypeError, ValueError):
        return False
    if any(not math.isfinite(value) for value in values.values()):
        return False
    return all(values[f"max_{axis}"] > values[f"min_{axis}"] for axis in ("x", "y", "z"))


def normalize_component(raw, index):
    item = dict(raw or {})
    kind = str(item.get("kind") or item.get("type") or "").strip().lower()
    discipline = str(item.get("discipline") or item.get("trade") or DISCIPLINE_BY_KIND.get(kind, "")).strip().lower()
    box = item.get("box")
    geometry_error = None
    if not isinstance(box, dict) and item.get("start") is not None and item.get("end") is not None:
        radius = item.get("radius")
        if radius is None:
            diameter = item.get("diameter", item.get("width", 100))
            radius = _num(diameter, 100) / 2.0
        try:
            box = _point_box(item["start"], item["end"], _num(radius, 50))
        except (TypeError, ValueError, IndexError, KeyError):
            box = None
            geometry_error = "管线起止点无效"
    if isinstance(box, dict):
        if all(key in box for key in BOX_KEYS):
            try:
                normalized_box = {key: float(box[key]) for key in BOX_KEYS}
            except (TypeError, ValueError):
                normalized_box = None
                geometry_error = "包围盒字段不是数字"
            if normalized_box is not None:
                if all(math.isfinite(value) for value in normalized_box.values()):
                    box = normalized_box
                else:
                    box = None
                    geometry_error = "包围盒包含非法数值"
        else:
            box = None
            geometry_error = "包围盒字段不完整"
    if box is not None and not _valid_box(box):
        box = None
        geometry_error = geometry_error or "包围盒尺寸无效"
    if box is None and geometry_error is None:
        geometry_error = "缺少包围盒或管线起止点"
    return {
        "id": str(item.get("id") or f"{kind or 'component'}-{index + 1}"),
        "kind": kind,
        "discipline": discipline,
        "level": str(item.get("level") or item.get("floor") or "未标注楼层"),
        "name": item.get("name") or item.get("label") or item.get("id"),
        "box": box,
        "geometry_error": geometry_error,
        "deleted": bool(item.get("deleted") or item.get("removed") or str(item.get("status") or "").lower() == "deleted"),
        "ref": item.get("ref"),
    }


def _model_deleted_ids(model):
    ids = set()
    for key in ("deleted_components", "deleted", "removed_components", "deletions"):
        value = model.get(key)
        if not isinstance(value, list):
            continue
        for entry in value:
            if isinstance(entry, str) and entry.strip():
                ids.add(entry.strip())
            elif isinstance(entry, dict):
                for field in ("id", "component_id", "component"):
                    if entry.get(field) is not None and str(entry.get(field)).strip():
                        ids.add(str(entry[field]).strip())
                        break
    return ids


def _rule_pair_key(text):
    parts = [part.strip().lower() for part in str(text or "").replace(":", "/").split("/") if part.strip()]
    if len(parts) != 2:
        return None
    return "/".join(sorted(parts))


def parse_rules(text):
    if not text:
        return list(DEFAULT_PAIRS)
    rules = []
    for part in str(text).split(","):
        if not part.strip():
            continue
        if ":" in part:
            left, right = part.split(":", 1)
        elif "/" in part:
            left, right = part.split("/", 1)
        else:
            continue
        rules.append(f"{left.strip().lower()}:{right.strip().lower()}")
    return rules or list(DEFAULT_PAIRS)


def _canonical_level(level):
    text = str(level or "").strip()
    if "/" not in text:
        return text
    parts = [part.strip() for part in text.split("/") if part.strip()]
    if len(parts) <= 1:
        return parts[0] if parts else ""
    return "/".join(sorted(parts))


def _issue_key(pair, a_id, b_id, level):
    left, right = sorted((a_id, b_id))
    return f"{pair}|{_canonical_level(level)}|{left}|{right}"


def _issue_view(level, a, b, overlap_box, center):
    return {
        "level": level,
        "center": [round(center[0], 1), round(center[1], 1), round(center[2], 1)],
        "bounds": {key: round(value, 1) for key, value in overlap_box.items()},
        "label": f"{level} {a['kind']} {a['id']} × {b['kind']} {b['id']} @ ({center[0]:.0f}, {center[1]:.0f}, {center[2]:.0f})",
        "focus_components": [a["id"], b["id"]],
    }


def check_model(model, rules=None, min_volume_mm3=1.0):
    if not isinstance(model, dict):
        return {"schema": SCHEMA, "ok": False, "errors": ["模型文件不是有效 JSON 对象"], "issues": []}
    raw_components = model.get("components") or model.get("objects") or []
    if not isinstance(raw_components, list):
        return {"schema": SCHEMA, "ok": False, "errors": ["模型缺少 components 数组"], "issues": []}
    deleted_ids = _model_deleted_ids(model)
    components = []
    for index, item in enumerate(raw_components):
        normalized = normalize_component(item, index)
        if normalized.get("deleted") or normalized["id"] in deleted_ids:
            deleted_ids.add(normalized["id"])
            continue
        components.append(normalized)
    pair_rules = parse_rules(",".join(rules) if isinstance(rules, (list, tuple)) else rules)
    forbidden = {frozenset(part.split(":", 1)) for part in pair_rules if ":" in part}
    relevant_kinds = {kind for part in forbidden for kind in part}
    incomplete = [
        {
            "id": item["id"],
            "kind": item["kind"],
            "level": item["level"],
            "reason": item.get("geometry_error") or "缺少有效几何",
        }
        for item in components
        if item["kind"] in relevant_kinds and not item.get("box")
    ]
    errors = [
        "构件 %s（%s）%s，无法参与碰撞检查" % (item["id"], item["kind"], item["reason"])
        for item in incomplete
    ]
    issues = []
    seen_keys = set()
    for a, b in combinations(components, 2):
        pair_set = frozenset((a["kind"], b["kind"]))
        if pair_set not in forbidden:
            continue
        if not a["box"] or not b["box"]:
            continue
        if a["id"] == b["id"]:
            continue
        volume = aabb_overlap_volume(a["box"], b["box"])
        if volume <= min_volume_mm3:
            continue
        overlap_box = {
            "min_x": max(a["box"]["min_x"], b["box"]["min_x"]),
            "min_y": max(a["box"]["min_y"], b["box"]["min_y"]),
            "min_z": max(a["box"]["min_z"], b["box"]["min_z"]),
            "max_x": min(a["box"]["max_x"], b["box"]["max_x"]),
            "max_y": min(a["box"]["max_y"], b["box"]["max_y"]),
            "max_z": min(a["box"]["max_z"], b["box"]["max_z"]),
        }
        center = (
            (overlap_box["min_x"] + overlap_box["max_x"]) / 2.0,
            (overlap_box["min_y"] + overlap_box["max_y"]) / 2.0,
            (overlap_box["min_z"] + overlap_box["max_z"]) / 2.0,
        )
        level = a["level"] if a["level"] == b["level"] else _canonical_level(f"{a['level']}/{b['level']}")
        pair = "/".join(sorted((a["kind"], b["kind"])))
        key = _issue_key(pair, a["id"], b["id"], level)
        if key in seen_keys:
            continue
        seen_keys.add(key)
        issue = {
            "id": key,
            "kind": "clash",
            "severity": "high",
            "pair": pair,
            "level": level,
            "components": [a["id"], b["id"]],
            "detected_min_volume_mm3": min_volume_mm3,
            "component_details": [
                {"id": a["id"], "kind": a["kind"], "discipline": a["discipline"], "level": a["level"], "name": a["name"]},
                {"id": b["id"], "kind": b["kind"], "discipline": b["discipline"], "level": b["level"], "name": b["name"]},
            ],
            "overlap_mm3": round(volume, 1),
            "overlap_m3": round(volume / 1e9, 4),
            "location": {
                "x": round(center[0], 1),
                "y": round(center[1], 1),
                "z": round(center[2], 1),
                "bbox": {key: round(value, 1) for key, value in overlap_box.items()},
            },
            "view": _issue_view(level, a, b, overlap_box, center),
            "message": (
                f"{level} {a['id']}（{a['kind']}）与 {b['id']}（{b['kind']}）碰撞，"
                f"重叠 {volume / 1e9:.4f}m³，位置 ({center[0]:.0f}, {center[1]:.0f}, {center[2]:.0f})"
            ),
        }
        issues.append(issue)
    issues.sort(key=lambda item: (item["level"], item["pair"], item["components"][0], item["components"][1]))
    by_pair = {}
    by_level = {}
    for issue in issues:
        by_pair[issue["pair"]] = by_pair.get(issue["pair"], 0) + 1
        by_level[issue["level"]] = by_level.get(issue["level"], 0) + 1
    return {
        "schema": SCHEMA,
        "model_schema": model.get("schema") or MODEL_SCHEMA,
        "ok": len(issues) == 0 and not errors,
        "rules": pair_rules,
        "min_volume_mm3": min_volume_mm3,
        "levels": model.get("levels") or sorted({item["level"] for item in components}),
        "component_count": len(components),
        "components": [
            {
                "id": item["id"],
                "kind": item["kind"],
                "discipline": item["discipline"],
                "level": item["level"],
                "name": item["name"],
                "has_geometry": bool(item.get("box")),
                **({"geometry_error": item["geometry_error"]} if item.get("geometry_error") else {}),
            }
            for item in components
        ],
        "incomplete_components": incomplete,
        "deleted_components": sorted(deleted_ids),
        "issues": issues,
        "summary": {"total": len(issues), "by_pair": by_pair, "by_level": by_level},
        "errors": errors,
    }


def recheck(current, previous):
    """对比两次检查结果：按冲突稳定键区分新增 / 仍存在 / 已消除 / 无法复核。

    只有两件构件都在本次导出中且几何有效、不再相交（或缺失构件有明确删除记录）时才关闭旧碰撞；
    构件缺失且无删除记录、几何缺失、规则未覆盖或阈值变化时标记为 unverified，不得当作已消除。
    """
    prev_issues = list((previous or {}).get("issues") or []) if isinstance(previous, dict) else []
    if isinstance(previous, dict):
        prev_diff = previous.get("diff") if isinstance(previous.get("diff"), dict) else {}
        # 上一轮无法复核的旧碰撞要继续追踪，不能因为本轮 issues 为空就被遗忘而误判通过
        prev_issues.extend(item for item in prev_diff.get("unverified") or [] if isinstance(item, dict))
    prev_by_key = {}
    for issue in prev_issues:
        if not isinstance(issue, dict):
            continue
        comps = issue.get("components") or []
        if len(comps) >= 2 and issue.get("pair"):
            key = _issue_key(issue.get("pair", ""), comps[0], comps[-1], issue.get("level", ""))
        else:
            key = issue.get("id") or _issue_key(
                issue.get("pair", ""),
                (comps or ["", ""])[0],
                (comps or ["", ""])[-1],
                issue.get("level", ""),
            )
        prev_by_key[key] = issue
    current_by_key = {}
    for issue in current.get("issues") or []:
        comps = issue.get("components") or []
        key = _issue_key(issue.get("pair", ""), comps[0], comps[-1], issue.get("level", "")) if len(comps) >= 2 and issue.get("pair") else issue["id"]
        current_by_key[key] = issue
    new_issues = [current_by_key[key] for key in sorted(current_by_key) if key not in prev_by_key]
    existing = [current_by_key[key] for key in sorted(current_by_key) if key in prev_by_key]

    raw_components = current.get("components")
    current_components = None
    if isinstance(raw_components, list):
        current_components = {str(item.get("id")): item for item in raw_components if isinstance(item, dict)}
    deleted_ids = set()
    for key in ("deleted_components", "deleted", "removed_components"):
        value = current.get(key)
        if isinstance(value, list):
            for entry in value:
                if isinstance(entry, str):
                    deleted_ids.add(entry)
                elif isinstance(entry, dict) and entry.get("id") is not None:
                    deleted_ids.add(str(entry["id"]))
    current_rules = {
        pair for pair in (_rule_pair_key(rule) for rule in current.get("rules") or []) if pair
    }
    prev_min = (previous or {}).get("min_volume_mm3") if isinstance(previous, dict) else None
    cur_min = current.get("min_volume_mm3")

    resolved = []
    unverified = []
    for key in sorted(prev_by_key):
        if key in current_by_key:
            continue
        issue = prev_by_key[key]
        pair = _rule_pair_key(issue.get("pair")) or ""
        # 每条旧碰撞记录其检出时的阈值；连续复检时不能只看上一轮报告的阈值，否则阈值提高后
        # 第二轮会误以为阈值没变而把旧碰撞判为已消除
        issue_min = issue.get("detected_min_volume_mm3")
        if not isinstance(issue_min, (int, float)):
            issue_min = prev_min
        threshold_raised = (
            isinstance(issue_min, (int, float))
            and isinstance(cur_min, (int, float))
            and float(cur_min) > float(issue_min) + 1e-9
        )
        reason = None
        if current_rules and pair and pair not in current_rules:
            reason = "本次检查规则未覆盖 %s，无法确认原碰撞已消除" % issue.get("pair")
        elif threshold_raised:
            reason = "最小重叠体积阈值提高（%s → %s），无法确认原碰撞已消除" % (issue_min, cur_min)
        elif current_components is None:
            reason = "本次检查报告缺少构件清单，无法确认碰撞构件状态"
        else:
            ids = [str(item) for item in (issue.get("components") or [])]
            if len(ids) < 2:
                ids = [str(item.get("id")) for item in issue.get("component_details") or [] if isinstance(item, dict)]
            if len(ids) < 2:
                reason = "上次碰撞记录缺少构件编号，无法复核"
            else:
                for cid in ids:
                    info = current_components.get(cid)
                    if info is None:
                        if cid in deleted_ids:
                            continue
                        reason = "构件 %s 未出现在本次导出中且无删除记录，无法确认碰撞已消除" % cid
                        break
                    has_geometry = info.get("has_geometry")
                    if has_geometry is None:
                        has_geometry = bool(info.get("geometry_valid")) or bool(info.get("box"))
                    if not has_geometry:
                        reason = "构件 %s 缺少有效几何，无法复核碰撞是否消除" % cid
                        break
        if reason:
            carried = {**issue, "unverified_reason": reason}
            if isinstance(issue_min, (int, float)):
                carried["detected_min_volume_mm3"] = issue_min
            unverified.append(carried)
        else:
            resolved.append(issue)

    result = dict(current)
    result["previous_summary"] = (previous or {}).get("summary") if isinstance(previous, dict) else None
    result["diff"] = {
        "new": new_issues,
        "existing": existing,
        "resolved": resolved,
        "unverified": unverified,
        "counts": {
            "new": len(new_issues),
            "existing": len(existing),
            "resolved": len(resolved),
            "unverified": len(unverified),
        },
    }
    if unverified:
        result["ok"] = False
        result["status"] = "unverified"
        result["errors"] = list(result.get("errors") or []) + [
            "有 %d 项上次碰撞无法复核：%s" % (len(unverified), "；".join(item["unverified_reason"] for item in unverified))
        ]
    return result


def format_text(report):
    lines = ["# 跨专业碰撞检查"]
    if report.get("errors"):
        lines.append("- 错误：" + "；".join(report["errors"]))
        return "\n".join(lines)
    summary = report.get("summary") or {}
    lines.append(
        f"- 构件 {report.get('component_count', 0)} 个，检查配对 {', '.join(report.get('rules') or [])}，"
        f"发现碰撞 {summary.get('total', 0)} 处"
    )
    for issue in report.get("issues") or []:
        view = issue.get("view") or {}
        lines.append(
            f"- [{issue['pair']}] {issue['message']}；视图：{view.get('label', issue['level'])}"
        )
    diff = report.get("diff")
    if diff:
        counts = diff.get("counts") or {}
        lines.append("")
        lines.append(
            f"## 复检差异：新增 {counts.get('new', 0)}，仍存在 {counts.get('existing', 0)}，"
            f"已消除 {counts.get('resolved', 0)}，无法复核 {counts.get('unverified', 0)}"
        )
        for label, key in (("新增", "new"), ("仍存在", "existing"), ("已消除", "resolved"), ("无法复核", "unverified")):
            items = diff.get(key) or []
            if items:
                lines.append(f"- {label}：")
                for issue in items:
                    suffix = f"（{issue['unverified_reason']}）" if key == "unverified" and issue.get("unverified_reason") else ""
                    lines.append(f"  - {issue.get('message') or issue.get('id')}{suffix}")
    if not report.get("issues"):
        lines.append("- 未发现碰撞。")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description="跨专业碰撞检查与复检")
    parser.add_argument("--model", required=True, help="构件模型 JSON（design-agent/clash-model@1）")
    parser.add_argument("--previous", help="上次检查报告 JSON，用于复检差异")
    parser.add_argument("--rules", help="碰撞配对，如 beam:duct,pipe:opening（默认两者）")
    parser.add_argument("--min-volume", type=float, default=1.0, help="最小重叠体积 mm³，默认 1")
    parser.add_argument("--out", help="输出报告 JSON")
    parser.add_argument("--glb", help="可选：同时输出机电碰撞三维白模 GLB，供 3D 预览点击构件回查")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    args = parser.parse_args()
    try:
        model = json.loads(Path(args.model).read_text(encoding="utf-8-sig"))
        previous = json.loads(Path(args.previous).read_text(encoding="utf-8-sig")) if args.previous else None
    except (OSError, ValueError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 2
    rules = parse_rules(args.rules) if args.rules else None
    report = check_model(model, rules, args.min_volume)
    if previous is not None:
        report = recheck(report, previous)
    if args.glb:
        report["glb"] = str(Path(args.glb).resolve())
    if args.out:
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    glb_result = None
    if args.glb:
        from clash_export_glb import export_clash_model_to_glb

        glb_result = export_clash_model_to_glb(model, report, args.glb, source_path=args.model)
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(format_text(report))
        if args.out:
            print(f"- 已写入 {Path(args.out).resolve()}")
        if glb_result:
            print(f"- 三维白模：{Path(glb_result['path']).resolve()}")
    return 0 if report.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
