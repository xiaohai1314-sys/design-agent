#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 drafting plan.json 渲染成预览 PNG，供落图前人工核对。

用法：
  python render_plan_preview.py plan.json --output plan_preview.png

依赖 Pillow（随内置 Python 提供）。只做二维正投影预览，不替代 CAD 的正式出图。
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

try:
    from PIL import Image, ImageDraw, ImageFont
except Exception as exc:  # noqa: BLE001
    print(f"缺少 Pillow，无法渲染预览：{exc}", file=sys.stderr)
    raise SystemExit(2)

ACI = {
    "1": "#e5484d",
    "2": "#d4a72c",
    "3": "#30a46c",
    "4": "#0d99c9",
    "5": "#3e63dd",
    "6": "#8e4ec6",
    "7": "#1f2328",
    "8": "#6b7280",
    "9": "#9ca3af",
}
NAMED = {
    "red": "#e5484d",
    "yellow": "#d4a72c",
    "green": "#30a46c",
    "cyan": "#0d99c9",
    "blue": "#3e63dd",
    "magenta": "#8e4ec6",
    "white": "#1f2328",
    "black": "#1f2328",
    "gray": "#6b7280",
    "grey": "#6b7280",
}

MAX_PX = 1600
MARGIN = 48


def layer_color(value) -> str:
    if isinstance(value, (int, float)):
        return ACI.get(str(int(value)), "#1f2328")
    if isinstance(value, str):
        text = value.strip().lower()
        if text.startswith("#") and len(text) == 7:
            return text
        if text in NAMED:
            return NAMED[text]
        if text in ACI:
            return ACI[text]
    return "#1f2328"


def load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        "C:/Windows/Fonts/msyh.ttc",
        "C:/Windows/Fonts/simhei.ttf",
        "C:/Windows/Fonts/simsun.ttc",
        "/System/Library/Fonts/PingFang.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
    for path in candidates:
        try:
            if Path(path).exists():
                return ImageFont.truetype(path, size)
        except Exception:  # noqa: BLE001
            continue
    return ImageFont.load_default()


def entity_points(entity: dict) -> list[tuple[float, float]]:
    kind = entity.get("kind")
    if kind in ("line", "polyline"):
        return [tuple(p) for p in entity.get("points") or []]
    if kind == "rect":
        corner = entity.get("corner") or [0, 0]
        w = float(entity.get("width") or 0)
        h = float(entity.get("height") or 0)
        return [
            (corner[0], corner[1]),
            (corner[0] + w, corner[1] + h),
        ]
    if kind in ("circle", "arc"):
        center = entity.get("center") or [0, 0]
        r = float(entity.get("radius") or 0)
        return [(center[0] - r, center[1] - r), (center[0] + r, center[1] + r)]
    if kind == "text":
        return [tuple(entity.get("position") or [0, 0])]
    if kind == "dimension":
        return [tuple(entity.get("from") or [0, 0]), tuple(entity.get("to") or [0, 0])]
    return []


def render(plan: dict, output: Path) -> dict:
    layers = {layer.get("name"): layer for layer in plan.get("layers") or [] if isinstance(layer, dict)}
    entities = [e for e in plan.get("entities") or [] if isinstance(e, dict)]
    points: list[tuple[float, float]] = []
    for entity in entities:
        points.extend(entity_points(entity))
    if not points:
        raise ValueError("没有可绘制的图元")

    min_x = min(p[0] for p in points)
    min_y = min(p[1] for p in points)
    max_x = max(p[0] for p in points)
    max_y = max(p[1] for p in points)
    width = max(max_x - min_x, 1.0)
    height = max(max_y - min_y, 1.0)
    scale = min((MAX_PX - MARGIN * 2) / width, (MAX_PX - MARGIN * 2) / height)
    img_w = int(width * scale + MARGIN * 2)
    img_h = int(height * scale + MARGIN * 2)

    image = Image.new("RGB", (img_w, img_h), "white")
    draw = ImageDraw.Draw(image)

    def tx(x: float) -> float:
        return MARGIN + (x - min_x) * scale

    def ty(y: float) -> float:
        return img_h - MARGIN - (y - min_y) * scale

    for entity in entities:
        layer = layers.get(entity.get("layer")) or {}
        color = layer_color(layer.get("color"))
        kind = entity.get("kind")
        if kind == "line" or kind == "polyline":
            pts = [(tx(p[0]), ty(p[1])) for p in entity.get("points") or []]
            if len(pts) >= 2:
                if entity.get("closed") and len(pts) >= 3:
                    pts.append(pts[0])
                draw.line(pts, fill=color, width=1)
        elif kind == "rect":
            corner = entity.get("corner") or [0, 0]
            w = float(entity.get("width") or 0)
            h = float(entity.get("height") or 0)
            x0, y0 = tx(corner[0]), ty(corner[1] + h)
            x1, y1 = tx(corner[0] + w), ty(corner[1])
            draw.rectangle([x0, y0, x1, y1], outline=color, width=1)
        elif kind == "circle":
            center = entity.get("center") or [0, 0]
            r = float(entity.get("radius") or 0)
            draw.ellipse(
                [tx(center[0] - r), ty(center[1] + r), tx(center[0] + r), ty(center[1] - r)],
                outline=color,
                width=1,
            )
        elif kind == "arc":
            center = entity.get("center") or [0, 0]
            r = float(entity.get("radius") or 0)
            start = float(entity.get("start_angle") or 0)
            end = float(entity.get("end_angle") or 0)
            draw.arc(
                [tx(center[0] - r), ty(center[1] + r), tx(center[0] + r), ty(center[1] - r)],
                start=-end,
                end=-start,
                fill=color,
                width=1,
            )
        elif kind == "text":
            position = entity.get("position") or [0, 0]
            size = max(8, int(float(entity.get("height") or 250) * scale))
            font = load_font(size)
            draw.text((tx(position[0]), ty(position[1]) - size), str(entity.get("text") or ""), fill=color, font=font)
        elif kind == "dimension":
            start = entity.get("from") or [0, 0]
            end = entity.get("to") or [0, 0]
            x0, y0 = tx(start[0]), ty(start[1])
            x1, y1 = tx(end[0]), ty(end[1])
            draw.line([(x0, y0), (x1, y1)], fill=color, width=1)
            dx, dy = x1 - x0, y1 - y0
            length = math.hypot(dx, dy) or 1.0
            nx, ny = -dy / length * 4, dx / length * 4
            draw.line([(x0 - nx, y0 - ny), (x0 + nx, y0 + ny)], fill=color, width=1)
            draw.line([(x1 - nx, y1 - ny), (x1 + nx, y1 + ny)], fill=color, width=1)
            label = entity.get("text")
            if label:
                font = load_font(12)
                draw.text(((x0 + x1) / 2, (y0 + y1) / 2 - 14), str(label), fill=color, font=font)

    meta = plan.get("meta") or {}
    header = (
        f"{meta.get('drawing_type') or 'general'} · {meta.get('unit') or 'mm'} · "
        f"{len(entities)} 个图元 · 比例 1:{max(1, round(1 / scale))}"
    )
    draw.text((MARGIN, 16), header, fill="#6b7280", font=load_font(14))

    output.parent.mkdir(parents=True, exist_ok=True)
    image.save(output)
    return {
        "ok": True,
        "output": str(output),
        "width": img_w,
        "height": img_h,
        "scale": scale,
        "bbox": {"minX": min_x, "minY": min_y, "maxX": max_x, "maxY": max_y},
        "entities": len(entities),
    }


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
    parser = argparse.ArgumentParser(description="渲染 drafting plan 预览")
    parser.add_argument("plan", help="plan.json 路径")
    parser.add_argument("--output", default="plan_preview.png", help="输出 PNG")
    args = parser.parse_args()

    path = Path(args.plan)
    if not path.exists():
        print(f"文件不存在：{path}", file=sys.stderr)
        return 2
    try:
        plan = json.loads(path.read_text(encoding="utf-8"))
        result = render(plan, Path(args.output))
    except Exception as exc:  # noqa: BLE001
        print(f"渲染失败：{exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
