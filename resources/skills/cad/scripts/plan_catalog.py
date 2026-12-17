#!/usr/bin/env python3
"""项目图纸目录：扫描一个或多个 DWG/DXF，按内容去重并列出每个图框的图种、楼层、修订号与选择理由。

用法：
  python plan_catalog.py <图纸目录或文件...> [--out catalog.json] [--json] [--with-entities]

输出 schema 为 design-agent/drawing-catalog@1。默认只读模型空间图框与文字，不提取平面；
加 --with-entities 会额外统计每个图框内的图元数与主要图层（大图较慢）。
"""
import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import cad_core  # noqa: E402
import plan_frames  # noqa: E402

SCHEMA = "design-agent/drawing-catalog@1"
CAD_EXTENSIONS = (".dwg", ".dxf")
SKIP_DIRS = {".git", ".design-agent", "node_modules", "_out"}


def _sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def discover_files(inputs, *, recursive=True):
    """把文件/目录输入展开成排好序的 DWG/DXF 文件列表；目录默认递归并跳过缓存目录。"""
    found = []
    for raw in inputs:
        path = Path(raw).expanduser().resolve()
        if path.is_file():
            if path.suffix.lower() in CAD_EXTENSIONS:
                found.append(path)
            continue
        if not path.is_dir():
            continue
        iterator = path.rglob("*") if recursive else path.glob("*")
        for child in iterator:
            if not child.is_file() or child.suffix.lower() not in CAD_EXTENSIONS:
                continue
            if any(part in SKIP_DIRS for part in child.parts):
                continue
            found.append(child.resolve())
    return sorted(dict.fromkeys(found), key=lambda item: str(item).casefold())


def inspect_file(path, *, layout="model", with_entities=False):
    """读取单张图纸并返回图框目录条目；读取失败时把错误写进条目而不是中断整批扫描。"""
    entry = {
        "path": str(path),
        "name": path.name,
        "sha256": None,
        "size": None,
        "layout": layout,
        "units": None,
        "warnings": [],
        "error": None,
        "duplicate_of": None,
        "frames": [],
        "selection": {"frame": None, "reason": "未读取"},
    }
    try:
        entry["size"] = path.stat().st_size
        entry["sha256"] = _sha256(path)
    except OSError as error:
        entry["error"] = f"文件读取失败：{error}"
        return entry

    try:
        document, warnings = cad_core.open_document(path)
        entry["warnings"] = list(warnings)
        _code, unit_name = cad_core.drawing_units(document)
        entry["units"] = unit_name
        spec = cad_core.find_layout(document, layout)
        try:
            key = cad_core.source_cache_key(path)
        except OSError:
            key = None
        collected = cad_core.collect_layout_cached(spec, key)
        records = None
        if with_entities:
            records = list(cad_core.iter_geometry(spec, tolerance=1.0, top_level_only=True))
        frames = plan_frames.describe_plans(collected, records, source=path)
        chosen, reason = plan_frames.select_plan_frame(frames)
        entry["frames"] = frames
        entry["selection"] = {"frame": chosen, "reason": reason}
    except Exception as error:  # 单张损坏图纸不应让整批目录失败
        entry["error"] = str(error)
    return entry


def collect_catalog(inputs, *, layout="model", recursive=True, with_entities=False):
    """扫描输入并生成完整图纸目录（按文件内容 sha256 去重，重复文件保留记录但不再列图框）。"""
    files = discover_files(inputs, recursive=recursive)
    entries = []
    seen_hashes = {}
    duplicates = []
    errors = []
    for path in files:
        entry = inspect_file(path, layout=layout, with_entities=with_entities)
        digest = entry.get("sha256")
        if digest and digest in seen_hashes:
            original = seen_hashes[digest]
            entry["duplicate_of"] = original
            entry["frames"] = []
            entry["selection"] = {"frame": None, "reason": "与 %s 内容相同，已去重" % original}
            duplicates.append({"path": entry["path"], "duplicate_of": original})
        elif digest:
            seen_hashes[digest] = entry["path"]
        if entry.get("error"):
            errors.append({"path": entry["path"], "error": entry["error"]})
        entries.append(entry)

    unique_entries = [entry for entry in entries if not entry.get("duplicate_of")]
    by_kind = {"plan": 0, "elevation": 0, "note": 0, "unknown": 0}
    for entry in unique_entries:
        for frame in entry.get("frames", []):
            kind = frame.get("kind") or "unknown"
            by_kind[kind] = by_kind.get(kind, 0) + 1
    summary = {
        "files_found": len(files),
        "files_unique": len(unique_entries),
        "duplicates": duplicates,
        "errors": errors,
        "frames": sum(len(entry.get("frames", [])) for entry in unique_entries),
        "by_kind": by_kind,
        "auto_selected_files": sum(1 for entry in unique_entries if entry.get("selection", {}).get("frame")),
    }
    return {
        "schema": SCHEMA,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "inputs": [str(Path(item).expanduser().resolve()) for item in inputs],
        "summary": summary,
        "files": entries,
    }


KIND_LABELS = {"plan": "平面", "elevation": "立面/剖面", "note": "目录/说明/门窗表", "unknown": "未知"}


def format_catalog(catalog):
    """把目录渲染成便于人或模型阅读的文本摘要。"""
    summary = catalog["summary"]
    kinds = summary["by_kind"]
    lines = [
        "图纸目录（%d 个文件，按内容去重后 %d 个；图框 %d 个：平面 %d、立面/剖面 %d、说明/目录 %d、未知 %d）"
        % (
            summary["files_found"],
            summary["files_unique"],
            summary["frames"],
            kinds.get("plan", 0),
            kinds.get("elevation", 0),
            kinds.get("note", 0),
            kinds.get("unknown", 0),
        )
    ]
    if summary["duplicates"]:
        lines.append("重复文件（已去重）：")
        for item in summary["duplicates"]:
            lines.append("  - %s（与 %s 内容相同）" % (item["path"], item["duplicate_of"]))
    if summary["errors"]:
        lines.append("读取失败：")
        for item in summary["errors"]:
            lines.append("  - %s：%s" % (item["path"], item["error"]))
    for entry in catalog["files"]:
        lines.append("")
        lines.append("文件：%s" % entry["path"])
        if entry.get("duplicate_of"):
            lines.append("  已跳过：与 %s 内容相同" % entry["duplicate_of"])
            continue
        if entry.get("error"):
            lines.append("  读取失败：%s" % entry["error"])
            continue
        details = []
        if entry.get("units"):
            details.append("单位 %s" % entry["units"])
        if entry.get("warnings"):
            details.append("警告 %d" % len(entry["warnings"]))
        if details:
            lines.append("  " + "  ".join(details))
        frames = entry.get("frames") or []
        if not frames:
            lines.append("  未识别到图框")
        for frame in frames:
            width, height = frame.get("size") or [0, 0]
            parts = [
                "%2d." % frame["index"],
                frame.get("label") or "（未识别图名）",
                "[%s]" % KIND_LABELS.get(frame.get("kind"), "未知"),
                "%.1f×%.1f m" % (width / 1000.0, height / 1000.0),
                "文字 %d 条" % int(frame.get("texts") or 0),
            ]
            if frame.get("floor"):
                parts.append("楼层 %s" % frame["floor"])
            if frame.get("revision"):
                parts.append("修订 %s" % frame["revision"])
            if frame.get("drawing_no"):
                parts.append("图号 %s" % frame["drawing_no"])
            if frame.get("scale"):
                parts.append("比例 %s" % frame["scale"])
            if frame.get("date"):
                parts.append("日期 %s" % frame["date"])
            if "entities" in frame:
                parts.append("图元 %d 个" % int(frame["entities"]))
            lines.append("  " + "  ".join(parts))
            if frame.get("auto_selected") and frame.get("selection_reason"):
                lines.append("      自动选择：%s" % frame["selection_reason"])
        selection = entry.get("selection") or {}
        if not selection.get("frame") and selection.get("reason"):
            lines.append("  未自动选择：%s" % selection["reason"])
    return "\n".join(lines)


def main():
    cad_core.configure_stdio()
    parser = argparse.ArgumentParser(description="扫描 DWG/DXF 并生成项目图纸目录")
    parser.add_argument("paths", nargs="+", help="图纸文件或目录，可给多个")
    parser.add_argument("--layout", default="model", help="Layout 名称，默认 model")
    parser.add_argument("--out", help="把 JSON 目录写到该路径")
    parser.add_argument("--json", action="store_true", help="只输出 JSON")
    parser.add_argument("--no-recursive", action="store_true", help="目录只扫描第一层")
    parser.add_argument("--with-entities", action="store_true", help="统计每个图框的图元数与主要图层")
    args = parser.parse_args()

    catalog = collect_catalog(
        args.paths,
        layout=args.layout,
        recursive=not args.no_recursive,
        with_entities=args.with_entities,
    )
    text = json.dumps(catalog, ensure_ascii=False, indent=2)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text + "\n", encoding="utf-8")
    if args.json:
        print(text)
    else:
        print(format_catalog(catalog))
        if args.out:
            print("\nJSON 目录已写入：%s" % Path(args.out).resolve())


if __name__ == "__main__":
    main()
