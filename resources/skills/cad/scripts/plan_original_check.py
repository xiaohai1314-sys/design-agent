#!/usr/bin/env python3
"""原图独立核对：用原始 DWG/DXF 重新提取一份基线，与当前 plan/building 对比，发现漏窗、改尺寸、重叠洞口、无效房间与漏图层。

用法：
  python plan_original_check.py --plan plan.json [--source 原图.dxf] [--frame N] [--out report.json]

核对结果 schema 为 design-agent/original-check@1。人工审核过的修改（review.status=confirmed 或构件 manual=true）
记为 info/warning，不当作错误；未标注的删除、新增或尺寸改动记为 error。
"""
import argparse
import json
import math
import subprocess
import sys
import tempfile
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import cad_core  # noqa: E402
import plan_core  # noqa: E402

SCHEMA = "design-agent/original-check@1"
ROLE_FLAGS = {
    "wall": "--wall-layer",
    "door": "--door-layer",
    "window": "--window-layer",
    "room": "--room-layer",
    "column": "--column-layer",
    "axis": "--axis-layer",
    "stair": "--stair-layer",
    "railing": "--railing-layer",
    "ground": "--ground-layer",
    "canopy": "--canopy-layer",
    "trim": "--trim-layer",
}


def _iter_plans(data):
    if isinstance(data, dict) and data.get("schema") == "design-agent/building@1":
        for index, floor in enumerate(data.get("floors") or []):
            yield str(floor.get("level", index + 1)), floor.get("plan") or {}
    elif isinstance(data, dict):
        yield str(data.get("level", 1)), data


def _is_confirmed(plan):
    return (plan.get("review") or {}).get("status") == "confirmed"


def _extract_baseline(plan, source_file, frame, out_dir, timeout=180):
    out_path = Path(out_dir) / "baseline.plan.json"
    args = [sys.executable, str(SCRIPT_DIR / "plan_extract.py"), str(source_file), "--out", str(out_path), "--force"]
    if frame:
        args.extend(["--frame", str(frame)])
    layers = (plan.get("source") or {}).get("layers") or {}
    for role, names in layers.items():
        flag = ROLE_FLAGS.get(role)
        if flag and names:
            args.extend([flag, ",".join(str(name) for name in names)])
    height = (plan.get("storey") or {}).get("height")
    if height:
        args.extend(["--height", str(height)])
    proc = subprocess.run(
        args, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
        env={**__import__("os").environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"},
    )
    if proc.returncode != 0 or not out_path.exists():
        detail = (proc.stderr or proc.stdout or "").strip().splitlines()[-1:] or ["未知错误"]
        raise RuntimeError(detail[0])
    return json.loads(out_path.read_text(encoding="utf-8"))


def _opening_view(opening):
    return {
        "id": opening.get("id"),
        "type": opening.get("type"),
        "code": opening.get("code"),
        "wall": opening.get("wall"),
        "offset": opening.get("offset"),
        "width": opening.get("width"),
        "height": opening.get("height"),
        "sill": opening.get("sill"),
    }


def _same_opening(left, right, tolerance):
    if str(left.get("type")) != str(right.get("type")):
        return False
    if str(left.get("code") or "").upper() != str(right.get("code") or "").upper():
        return False
    if str(left.get("wall")) != str(right.get("wall")):
        return False
    for key in ("offset", "width", "height", "sill"):
        a, b = left.get(key), right.get(key)
        if a is None and b is None:
            continue
        if a is None or b is None or abs(float(a) - float(b)) > tolerance:
            return False
    return True


def _check_overlaps(level, plan, issues):
    by_wall = {}
    for opening in plan.get("openings") or []:
        by_wall.setdefault(str(opening.get("wall")), []).append(opening)
    for wall_id, openings in by_wall.items():
        for index, first in enumerate(openings):
            for second in openings[index + 1:]:
                horizontal = (
                    min(float(first.get("offset", 0)) + float(first.get("width", 0)),
                        float(second.get("offset", 0)) + float(second.get("width", 0)))
                    > max(float(first.get("offset", 0)), float(second.get("offset", 0)))
                )
                vertical = (
                    min(float(first.get("sill", 0)) + float(first.get("height", 0)),
                        float(second.get("sill", 0)) + float(second.get("height", 0)))
                    > max(float(first.get("sill", 0)), float(second.get("sill", 0)))
                )
                if horizontal and vertical:
                    issues.append({
                        "kind": "overlapping_openings",
                        "severity": "error",
                        "floor": level,
                        "wall": wall_id,
                        "opening_id": first.get("id"),
                        "message": "洞口 %s 与 %s 在墙 %s 上重叠" % (first.get("id"), second.get("id"), wall_id),
                    })


def _check_rooms_and_coverage(level, plan, issues):
    for problem in plan_core.validate_plan(plan):
        # 洞口重叠与越界由本脚本单独给出更具体的定位；其余结构问题统一报出
        if "超出墙" in problem or "高于墙" in problem:
            continue
        issues.append({
            "kind": "invalid_plan",
            "severity": "error",
            "floor": level,
            "message": problem,
        })
    coverage = plan.get("layer_coverage") or {}
    for gap in coverage.get("coverage_gaps") or []:
        if int(gap.get("entity_count") or 0) >= 2:
            issues.append({
                "kind": "coverage_gap",
                "severity": "error",
                "floor": level,
                "layer": gap.get("layer"),
                "message": "图层 `%s` 映射为 %s 但产出 0 个对象（%s 个图元）"
                % (gap.get("layer"), gap.get("role"), gap.get("entity_count")),
            })
    for suspect in coverage.get("unmapped_suspect") or []:
        issues.append({
            "kind": "unmapped_layer",
            "severity": "error",
            "floor": level,
            "layer": suspect.get("layer"),
            "message": "图层 `%s` 有 %s 个图元未映射，疑似遗漏建筑构件层"
            % (suspect.get("layer"), suspect.get("entity_count")),
        })


def has_recorded_source(data):
    """是否存在已记录的原图来源（用于区分手工无来源与来源失联）。"""
    return any(bool((plan.get("source") or {}).get("file")) for _level, plan in _iter_plans(data))


def _unverified_report(level, reason, message, *, source=None, frame=None, plan=None):
    """已记录原图来源但无法核对：返回阻断正式交付的 unverified 报告。"""
    issue = {
        "kind": "original_unverified",
        "severity": "error",
        "reason": reason,
        "floor": level,
        "message": message,
    }
    if source is not None:
        issue["source"] = str(source)
    return {
        "schema": SCHEMA,
        "ok": False,
        "status": "unverified",
        "blocking": True,
        "skipped": message,
        "skipped_reason": reason,
        "source": str(source) if source is not None else None,
        "frame": frame,
        "floor": level,
        "issues": [issue],
        "evidence": [],
        "summary": {
            "errors": 1,
            "warnings": 0,
            "evidence": 0,
            "baseline_openings": 0,
            "plan_openings": len((plan or {}).get("openings") or []),
        },
    }


def check_plan(plan, *, level="1", source_override=None, frame_override=None, tolerance=20, timeout=180):
    """对比单个 plan 与原图重新提取的基线。

    无原图来源视为手工/无来源输入，返回 not_applicable 并跳过；
    已记录来源但原图缺失、不可读、提取失败或超时返回 unverified 错误，阻断正式交付。
    """
    source = plan.get("source") or {}
    source_file = source_override or source.get("file")
    if not source_file:
        return {
            "schema": SCHEMA,
            "ok": True,
            "status": "not_applicable",
            "blocking": False,
            "skipped": "缺少原图来源，未做原图独立核对",
            "skipped_reason": "no_source",
            "issues": [],
            "summary": {"errors": 0, "warnings": 0, "evidence": 0},
        }
    frame = frame_override if frame_override is not None else source.get("frame")
    source_path = Path(source_file)
    try:
        exists = source_path.exists()
        readable = source_path.is_file() if exists else False
    except OSError as error:
        return _unverified_report(
            level, "source_unreadable",
            "已记录原图来源但无法访问：%s（%s）。请恢复原图访问后重新复验，或提供可验证的同版基线" % (source_file, error),
            source=source_path, frame=frame, plan=plan,
        )
    if not exists:
        return _unverified_report(
            level, "source_missing",
            "已记录原图来源但原图不存在：%s。请恢复原图后重新复验，或提供可验证的同版基线" % source_file,
            source=source_path, frame=frame, plan=plan,
        )
    if not readable:
        return _unverified_report(
            level, "source_unreadable",
            "已记录原图来源但不是可读取的文件：%s。请恢复原图后重新复验，或提供可验证的同版基线" % source_file,
            source=source_path, frame=frame, plan=plan,
        )

    issues = []
    evidence = []
    try:
        with tempfile.TemporaryDirectory(prefix="plan-original-check-") as tmp:
            baseline = _extract_baseline(plan, source_path, frame, tmp, timeout=timeout)
    except subprocess.TimeoutExpired:
        return _unverified_report(
            level, "extraction_timeout",
            "已记录原图来源但重新提取超时：%s。请确认原图可读后重新复验" % source_file,
            source=source_path, frame=frame, plan=plan,
        )
    except OSError as error:
        return _unverified_report(
            level, "source_unreadable",
            "已记录原图来源但读取失败：%s（%s）。请恢复原图访问后重新复验，或提供可验证的同版基线" % (source_file, error),
            source=source_path, frame=frame, plan=plan,
        )
    except Exception as error:
        return _unverified_report(
            level, "extraction_failed",
            "已记录原图来源但重新提取失败：%s（%s）。请恢复原图或提供可验证的同版基线后重新复验" % (source_file, error),
            source=source_path, frame=frame, plan=plan,
        )

    confirmed = _is_confirmed(plan)
    baseline_openings = list(baseline.get("openings") or [])
    plan_openings = list(plan.get("openings") or [])
    plan_by_id = {str(item.get("id")): item for item in plan_openings}
    used_plan_ids = set()

    for expected in baseline_openings:
        opening_id = str(expected.get("id"))
        actual = plan_by_id.get(opening_id)
        if actual is not None:
            used_plan_ids.add(opening_id)
            changed = [
                key for key in ("type", "code", "wall", "offset", "width", "height", "sill")
                if key in ("offset", "width", "height", "sill")
                and expected.get(key) is not None and actual.get(key) is not None
                and abs(float(expected.get(key)) - float(actual.get(key))) > tolerance
                or key in ("type", "code", "wall") and str(expected.get(key) or "").upper() != str(actual.get(key) or "").upper()
            ]
            if changed:
                manual = bool(actual.get("manual")) or confirmed
                issues.append({
                    "kind": "manual_opening_change" if manual else "opening_changed",
                    "severity": "info" if manual else "error",
                    "floor": level,
                    "opening_id": opening_id,
                    "wall": actual.get("wall"),
                    "message": "洞口 %s（%s，墙 %s）与原图基线不一致：%s"
                    % (opening_id, actual.get("code") or actual.get("type"), actual.get("wall"), "、".join(changed)),
                })
            evidence.append({"floor": level, "opening_id": opening_id, "code": actual.get("code"), "wall": actual.get("wall"), "matched": not changed, "sources": ["plan", "original"]})
            continue
        # id 变了但几何/编号仍一致：按同类型/编号/墙/尺寸配对，避免把改 id 误判成漏项
        partner = None
        for candidate in plan_openings:
            candidate_id = str(candidate.get("id"))
            if candidate_id in used_plan_ids:
                continue
            if _same_opening(expected, candidate, tolerance):
                partner = candidate
                break
        if partner is not None:
            used_plan_ids.add(str(partner.get("id")))
            evidence.append({"floor": level, "opening_id": partner.get("id"), "code": partner.get("code"), "wall": partner.get("wall"), "matched": True, "sources": ["plan", "original"]})
            continue
        issues.append({
            "kind": "missing_opening",
            "severity": "error",
            "floor": level,
            "opening_id": expected.get("id"),
            "wall": expected.get("wall"),
            "code": expected.get("code"),
            "message": "原图检出但当前平面缺失：%s %s（墙 %s，宽 %s × 高 %s）"
            % ("门" if expected.get("type") == "door" else "窗" if expected.get("type") == "window" else expected.get("type"),
               expected.get("code") or expected.get("id"), expected.get("wall"), expected.get("width"), expected.get("height")),
        })

    for opening in plan_openings:
        opening_id = str(opening.get("id"))
        if opening_id in used_plan_ids:
            continue
        manual = bool(opening.get("manual")) or confirmed
        issues.append({
            "kind": "manual_opening_addition" if manual else "unexpected_opening",
            "severity": "info" if manual else "error",
            "floor": level,
            "opening_id": opening_id,
            "wall": opening.get("wall"),
            "code": opening.get("code"),
            "message": "%s：%s %s（墙 %s），原图基线中未检出"
            % ("人工新增洞口" if manual else "平面存在原图未检出的洞口",
               opening.get("code") or opening.get("type"), opening_id, opening.get("wall")),
        })

    _check_overlaps(level, plan, issues)
    _check_rooms_and_coverage(level, plan, issues)
    errors = [issue for issue in issues if issue["severity"] == "error"]
    return {
        "schema": SCHEMA,
        "ok": not errors,
        "status": "passed" if not errors else "failed",
        "blocking": False,
        "source": str(source_path),
        "frame": frame,
        "floor": level,
        "issues": issues,
        "evidence": evidence,
        "summary": {
            "errors": len(errors),
            "warnings": len([issue for issue in issues if issue["severity"] == "warning"]),
            "evidence": len(evidence),
            "baseline_openings": len(baseline_openings),
            "plan_openings": len(plan_openings),
        },
    }


def check_data(data, *, source_override=None, frame_override=None, tolerance=20, timeout=180):
    """核对单层 plan 或 building；返回合并后的报告。"""
    reports = []
    for level, plan in _iter_plans(data):
        reports.append(check_plan(
            plan, level=level, source_override=source_override, frame_override=frame_override,
            tolerance=tolerance, timeout=timeout,
        ))
    issues = []
    evidence = []
    skipped = []
    unverified = []
    for report in reports:
        issues.extend(report.get("issues") or [])
        evidence.extend(report.get("evidence") or [])
        if report.get("skipped"):
            entry = {
                "floor": report.get("floor"),
                "reason": report["skipped"],
                "code": report.get("skipped_reason"),
                "blocking": bool(report.get("blocking")),
            }
            skipped.append(entry)
            if report.get("blocking"):
                unverified.append({
                    "floor": report.get("floor"),
                    "reason": report.get("skipped_reason"),
                    "source": report.get("source"),
                    "message": report["skipped"],
                })
    errors = [issue for issue in issues if issue["severity"] == "error"]
    if unverified:
        status = "unverified"
    elif errors:
        status = "failed"
    elif any(report.get("status") == "passed" for report in reports):
        status = "passed"
    else:
        status = "not_applicable"
    return {
        "schema": SCHEMA,
        "ok": not errors,
        "status": status,
        "issues": issues,
        "evidence": evidence,
        "skipped": skipped,
        "unverified": unverified,
        "summary": {
            "floors": len(reports),
            "errors": len(errors),
            "warnings": len([issue for issue in issues if issue["severity"] == "warning"]),
            "info": len([issue for issue in issues if issue["severity"] == "info"]),
            "evidence": len(evidence),
            "unverified": len(unverified),
        },
    }


def main():
    cad_core.configure_stdio()
    parser = argparse.ArgumentParser(description="用原始 DWG/DXF 独立核对 plan.json / building.json")
    parser.add_argument("--plan", required=True)
    parser.add_argument("--source", help="覆盖 plan.source.file 的原图路径")
    parser.add_argument("--frame", help="覆盖 plan.source.frame 的图幅编号")
    parser.add_argument("--tolerance", type=float, default=20.0, help="尺寸容差 mm，默认 20")
    parser.add_argument("--out", help="输出 JSON 报告路径")
    args = parser.parse_args()
    data = json.loads(Path(args.plan).read_text(encoding="utf-8-sig"))
    report = check_data(data, source_override=args.source, frame_override=args.frame, tolerance=args.tolerance)
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text + "\n", encoding="utf-8")
    print(text)
    raise SystemExit(0 if report["ok"] else 1)


if __name__ == "__main__":
    main()
