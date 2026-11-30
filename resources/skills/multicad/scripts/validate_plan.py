#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""校验落图前的 drafting plan.json。

用法：
  python validate_plan.py plan.json --output plan_validation.json

退出码：0 = 无错误；1 = 有错误；2 = 文件/解析错误。
只做结构与几何自检，不判断设计是否合理。
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from collections import Counter
from pathlib import Path

VALID_KINDS = {"line", "polyline", "rect", "circle", "arc", "text", "dimension"}
VALID_DRAWING_TYPES = {"interior_plan", "floor_plan", "elevation", "section", "detail", "general"}


def is_num(value) -> bool:
    return isinstance(value, (int, float)) and math.isfinite(float(value))


def point_ok(value) -> bool:
    return isinstance(value, (list, tuple)) and len(value) == 2 and all(is_num(v) for v in value)


def load_plan(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def validate(doc: dict) -> tuple[list[str], list[str], dict]:
    errors: list[str] = []
    warnings: list[str] = []

    if not isinstance(doc, dict):
        return ["plan 根节点必须是对象"], [], {}
    if doc.get("schema") not in (None, "design-agent/drafting-plan@1"):
        warnings.append(f"未知 schema：{doc.get('schema')}")
    meta = doc.get("meta") or {}
    if not isinstance(meta, dict):
        errors.append("meta 必须是对象")
        meta = {}
    if meta.get("drawing_type") and meta["drawing_type"] not in VALID_DRAWING_TYPES:
        warnings.append(f"drawing_type 不在约定值内：{meta['drawing_type']}")
    if meta.get("unit") not in (None, "mm"):
        warnings.append(f"单位不是 mm：{meta.get('unit')}")

    layers = doc.get("layers") or []
    layer_names: set[str] = set()
    if not isinstance(layers, list):
        errors.append("layers 必须是数组")
        layers = []
    for index, layer in enumerate(layers):
        if not isinstance(layer, dict) or not isinstance(layer.get("name"), str) or not layer["name"].strip():
            errors.append(f"layers[{index}] 缺少 name")
            continue
        if layer["name"] in layer_names:
            errors.append(f"图层重复：{layer['name']}")
        layer_names.add(layer["name"])

    entities = doc.get("entities") or []
    if not isinstance(entities, list):
        errors.append("entities 必须是数组")
        entities = []
    if not entities:
        warnings.append("entities 为空")

    ids: set[str] = set()
    by_kind: Counter[str] = Counter()
    by_layer: Counter[str] = Counter()
    used_layers: set[str] = set()
    xs: list[float] = []
    ys: list[float] = []

    def add_point(p) -> None:
        xs.append(float(p[0]))
        ys.append(float(p[1]))

    for index, entity in enumerate(entities):
        where = f"entities[{index}]"
        if not isinstance(entity, dict):
            errors.append(f"{where} 必须是对象")
            continue
        eid = entity.get("id")
        if not isinstance(eid, str) or not eid.strip():
            errors.append(f"{where} 缺少 id")
        elif eid in ids:
            errors.append(f"id 重复：{eid}")
        else:
            ids.add(eid)
            where = f"{where}({eid})"

        kind = entity.get("kind")
        if kind not in VALID_KINDS:
            errors.append(f"{where} kind 不支持：{kind}")
            continue
        by_kind[kind] += 1

        layer = entity.get("layer")
        if not isinstance(layer, str) or not layer.strip():
            errors.append(f"{where} 缺少 layer")
        else:
            by_layer[layer] += 1
            used_layers.add(layer)
            if layer_names and layer not in layer_names:
                warnings.append(f"{where} 使用了未声明的图层：{layer}")
            if layer == "0":
                warnings.append(f"{where} 画在 0 层")

        source = entity.get("source")
        if source is None:
            warnings.append(f"{where} 缺少 source（explicit / inferred / unresolved）")
        elif source not in ("explicit", "inferred", "unresolved"):
            warnings.append(f"{where} source 不在约定值内：{source}")

        if kind == "line":
            pts = entity.get("points")
            if not isinstance(pts, list) or len(pts) != 2 or not all(point_ok(p) for p in pts):
                errors.append(f"{where} line 需要两个有效 points")
            else:
                for p in pts:
                    add_point(p)
        elif kind == "polyline":
            pts = entity.get("points")
            if not isinstance(pts, list) or len(pts) < 2 or not all(point_ok(p) for p in pts):
                errors.append(f"{where} polyline 至少需要两个有效 points")
            else:
                for p in pts:
                    add_point(p)
            if entity.get("closed") and len(pts) >= 3:
                pass
        elif kind == "rect":
            corner = entity.get("corner")
            width = entity.get("width")
            height = entity.get("height")
            if not point_ok(corner):
                errors.append(f"{where} rect 缺少有效 corner")
            elif not is_num(width) or not is_num(height) or width <= 0 or height <= 0:
                errors.append(f"{where} rect 的 width/height 必须为正数")
            else:
                add_point(corner)
                add_point([corner[0] + width, corner[1] + height])
        elif kind == "circle":
            center = entity.get("center")
            radius = entity.get("radius")
            if not point_ok(center):
                errors.append(f"{where} circle 缺少有效 center")
            elif not is_num(radius) or radius <= 0:
                errors.append(f"{where} circle 的 radius 必须为正数")
            else:
                add_point([center[0] - radius, center[1] - radius])
                add_point([center[0] + radius, center[1] + radius])
        elif kind == "arc":
            center = entity.get("center")
            radius = entity.get("radius")
            start = entity.get("start_angle")
            end = entity.get("end_angle")
            if not point_ok(center):
                errors.append(f"{where} arc 缺少有效 center")
            elif not is_num(radius) or radius <= 0:
                errors.append(f"{where} arc 的 radius 必须为正数")
            elif not is_num(start) or not is_num(end):
                errors.append(f"{where} arc 需要 start_angle / end_angle")
            else:
                add_point([center[0] - radius, center[1] - radius])
                add_point([center[0] + radius, center[1] + radius])
        elif kind == "text":
            position = entity.get("position")
            height = entity.get("height")
            text = entity.get("text")
            if not point_ok(position):
                errors.append(f"{where} text 缺少有效 position")
            else:
                add_point(position)
            if not isinstance(text, str) or not text.strip():
                errors.append(f"{where} text 内容为空")
            if not is_num(height) or height <= 0:
                errors.append(f"{where} text 的 height 必须为正数")
        elif kind == "dimension":
            start = entity.get("from")
            end = entity.get("to")
            if not point_ok(start) or not point_ok(end):
                errors.append(f"{where} dimension 需要有效的 from / to")
            elif start == end:
                errors.append(f"{where} dimension 两端点重合")
            else:
                add_point(start)
                add_point(end)

    for name in layer_names:
        if by_layer.get(name, 0) == 0:
            warnings.append(f"图层没有图元：{name}")

    bbox = None
    if xs and ys:
        bbox = {"minX": min(xs), "minY": min(ys), "maxX": max(xs), "maxY": max(ys)}

    summary = {
        "entities": len(entities),
        "byKind": dict(by_kind),
        "byLayer": dict(by_layer),
        "bbox": bbox,
        "usedLayers": sorted(used_layers),
    }
    return errors, warnings, summary


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
    parser = argparse.ArgumentParser(description="校验 drafting plan.json")
    parser.add_argument("plan", help="plan.json 路径")
    parser.add_argument("--output", help="把校验结果写入 JSON")
    args = parser.parse_args()

    path = Path(args.plan)
    if not path.exists():
        print(f"文件不存在：{path}", file=sys.stderr)
        return 2
    try:
        doc = load_plan(path)
    except Exception as exc:  # noqa: BLE001
        print(f"解析失败：{exc}", file=sys.stderr)
        return 2

    errors, warnings, summary = validate(doc)
    result = {
        "status": "ok" if not errors else "error",
        "errors": errors,
        "warnings": warnings,
        **summary,
    }
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.output:
        Path(args.output).write_text(text + "\n", encoding="utf-8")
    print(text)
    return 0 if not errors else 1


if __name__ == "__main__":
    raise SystemExit(main())
