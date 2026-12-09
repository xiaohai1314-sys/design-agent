#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""黄金样例用：Rhino 斜墙测量（定向包围盒 / 沿墙轴长厚）。"""
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.abspath(os.path.join(HERE, '..', '..', 'resources', 'skills', 'rhino', 'scripts')))

import plan_to_rhino as ptr  # noqa: E402


class Point:
    def __init__(self, x, y, z):
        self.X, self.Y, self.Z = x, y, z


def main() -> int:
    with open(sys.argv[1], 'r', encoding='utf-8') as f:
        p = json.load(f)
    rot = math.radians(float(p.get('angle_deg', 0)))
    length = float(p.get('length', 0))
    thickness = float(p.get('thickness', 0))
    height = float(p.get('height', 0))
    corners = [Point(*c) for c in ptr._box(0, 0, height / 2.0, length, thickness, height, rot, 1.0)]
    start = (0.0, 0.0)
    end = (length * math.cos(rot), length * math.sin(rot))
    spans = ptr.wall_spans_mm(corners, 1.0, start, end)
    xs = [c.X for c in corners]
    ys = [c.Y for c in corners]
    zs = [c.Z for c in corners]
    bounding = [max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs)]
    print(json.dumps({'spans': list(spans), 'bounding': list(bounding)}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
