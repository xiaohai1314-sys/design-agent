#!/usr/bin/env python3
"""把跨专业碰撞模型导出为可点击的 GLB 白模（clash_export_glb.py）。

用法：
  python clash_export_glb.py --model 模型构件.json [--report clash-check.json] [--out 模型.glb]
  python clash_check.py --model 模型构件.json --glb 模型.glb

每个 MEP 构件单独记为 kind=mep 构件，记录楼层、专业、构件类别、碰撞清单与视图，
供桌面端 3D 预览点击梁/风管/管线/洞口时直接显示碰撞记录。
"""
import argparse
import json
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from plan_export_glb import GlbMeshBuilder  # noqa: E402

MATERIAL_BY_KIND = {
    "beam": "DA_Beam",
    "duct": "DA_Duct",
    "pipe": "DA_Pipe",
    "opening": "DA_MepOpening",
}


def _clash_entries(report):
    """按构件编号归集碰撞记录（含复检状态），供 GLB extras 与 3D 点击卡使用。"""
    by_component = {}
    diff = report.get("diff") or {}
    status_by_id = {}
    for status, key in (("new", "new"), ("existing", "existing"), ("resolved", "resolved")):
        for issue in diff.get(key) or []:
            if isinstance(issue, dict) and issue.get("id"):
                status_by_id[issue["id"]] = status

    def add(issue, status=None):
        if not isinstance(issue, dict):
            return
        components = issue.get("components") or []
        details = {item.get("id"): item for item in issue.get("component_details") or [] if isinstance(item, dict)}
        for cid in components:
            other_id = next((value for value in components if value != cid), None)
            other = details.get(other_id) or {}
            entry = {
                "id": issue.get("id"),
                "pair": issue.get("pair"),
                "level": issue.get("level"),
                "overlap_m3": issue.get("overlap_m3"),
                "message": issue.get("message"),
                "other": {
                    "id": other_id,
                    "kind": other.get("kind"),
                    "discipline": other.get("discipline"),
                },
                "view": issue.get("view"),
            }
            if status:
                entry["diff_status"] = status
            by_component.setdefault(str(cid), []).append(entry)

    for issue in report.get("issues") or []:
        add(issue, status_by_id.get(issue.get("id")) if diff else None)
    for issue in diff.get("resolved") or []:
        add(issue, "resolved")
    for issue in diff.get("unverified") or []:
        add(issue, "unverified")
    return by_component


def export_clash_model_to_glb(model, report=None, out_path=None, source_path=None):
    """把 design-agent/clash-model@1 模型与碰撞报告导出为标准 GLB，返回导出统计。"""
    from clash_check import _model_deleted_ids, check_model, normalize_component

    if not isinstance(model, dict):
        raise ValueError("碰撞模型不是有效 JSON 对象")
    if report is None:
        report = check_model(model)
    deleted_ids = _model_deleted_ids(model)
    components = []
    for index, item in enumerate(model.get("components") or model.get("objects") or []):
        comp = normalize_component(item, index)
        if comp.get("deleted") or comp["id"] in deleted_ids:
            continue
        components.append(comp)
    clashes_by_component = _clash_entries(report)

    mb = GlbMeshBuilder()
    mb.meta = {
        "modelKind": "mep-clash",
        "clashSummary": report.get("summary") or {},
    }
    for comp in components:
        box = comp.get("box")
        if not isinstance(box, dict):
            continue
        material = MATERIAL_BY_KIND.get(comp.get("kind"), "DA_Trim")
        clashes = clashes_by_component.get(comp["id"], [])
        mb.begin_object(
            "mep",
            comp["id"],
            level=comp.get("level") or "未标注楼层",
            component_id=comp["id"],
            mep_kind=comp.get("kind"),
            discipline=comp.get("discipline"),
            name=comp.get("name"),
            clashes=clashes,
            clash_count=len(clashes),
        )
        mb.add_prism(
            material,
            [
                (box["min_x"], box["min_y"]),
                (box["max_x"], box["min_y"]),
                (box["max_x"], box["max_y"]),
                (box["min_x"], box["max_y"]),
            ],
            box["min_z"],
            box["max_z"],
        )
        mb.end_object()

    glb_bytes, stats = mb.build_glb_bytes()
    if out_path:
        dest = Path(out_path).resolve()
        if dest.suffix.lower() != ".glb":
            dest = dest.with_suffix(".glb")
    elif source_path:
        src = Path(source_path)
        stem = src.name.replace(".json", "")
        dest = src.with_name(stem + ".glb")
    else:
        dest = Path.cwd() / "clash-model.glb"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(glb_bytes)
    return {
        "path": str(dest),
        "bytes": len(glb_bytes),
        "vertices": stats["vertices"],
        "triangles": stats["triangles"],
        "meshes": stats["meshes"],
        "bounds_m": stats["bounds_m"],
        "component_count": len(components),
        "clash_count": len(report.get("issues") or []),
    }


def main():
    parser = argparse.ArgumentParser(description="把跨专业碰撞模型导出为可点击的 GLB 白模")
    parser.add_argument("--model", required=True, help="构件模型 JSON（design-agent/clash-model@1）")
    parser.add_argument("--report", help="碰撞检查报告 JSON；不给时按默认规则现场检查")
    parser.add_argument("--out", help="输出 .glb 路径（默认模型同目录同名 .glb）")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    args = parser.parse_args()
    try:
        model = json.loads(Path(args.model).read_text(encoding="utf-8-sig"))
        report = json.loads(Path(args.report).read_text(encoding="utf-8-sig")) if args.report else None
    except (OSError, ValueError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 2
    result = export_clash_model_to_glb(model, report, args.out, source_path=args.model)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(
            f"已导出碰撞三维白模：{result['path']}（{result['component_count']} 个构件，"
            f"{result['clash_count']} 处碰撞，{result['triangles']} 三角面）"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
