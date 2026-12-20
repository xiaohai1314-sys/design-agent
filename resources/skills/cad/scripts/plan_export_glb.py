#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""纯 Python 零依赖 glTF 2.0 (.glb) 导出器（plan_export_glb.py）。

把校准好的 plan.json / building.json 直接编译为标准二进制 glTF 2.0 (.glb) 模型：
- 零外部依赖（仅 Python 标准库），不依赖 SketchUp / Blender 即可一键出三维白模；
- 坐标系按 glTF 2.0 规范转为米制、Y 向上（右手系：(x, z, -y) / 1000），水平居中且室内 ±0.000 落于 Y=0；
- 墙体按洞口拆段（墙段 + 窗台 + 过梁），支持精细门窗/飘窗、柱、楼地面（扣挑空）、楼板、楼梯、四样式栏杆、
  平/坡屋顶、外立面勒脚腰线与首层室外台阶/斜楔无障碍坡道/散水/雨篷/壁柱；
- 门窗精细几何在 extras.designAgent.objects 中单独记为 kind=opening 构件（含 component_id、楼层、所在墙、
  宽/高/窗台、材质三角面范围），供 3D 预览点击门窗回查构件证据台账；
- 输出文件可直接在桌面端 3D 预览器、Windows 3D 查看器、Blender、Rhino、D5 中打开。

用法：
  python plan_export_glb.py --input xxx.plan.json [--out xxx.glb]
  python plan_export_glb.py --input xxx.building.json [--out xxx.glb]
"""
import argparse
import json
import math
import re
import struct
import sys
from pathlib import Path

WET_ROOM_RE = re.compile(r"卫生间|卫浴|浴室|洗手间|厕所|厨房|阳台|露台|设备|bath|wc|toilet|kitchen|balcony", re.I)

# PBR 材质表：(name, [r, g, b, a], metallic, roughness, alpha_mode)
MATERIALS = [
    ("DA_Wall", [0.925, 0.918, 0.902, 1.0], 0.0, 0.88, "OPAQUE"),
    ("DA_Wall_Base", [0.714, 0.690, 0.651, 1.0], 0.0, 0.90, "OPAQUE"),
    ("DA_Trim", [0.957, 0.949, 0.933, 1.0], 0.0, 0.80, "OPAQUE"),
    ("DA_Site", [0.776, 0.769, 0.745, 1.0], 0.0, 0.92, "OPAQUE"),
    ("DA_Floor", [0.776, 0.651, 0.502, 1.0], 0.0, 0.78, "OPAQUE"),
    ("DA_FloorTile", [0.839, 0.831, 0.808, 1.0], 0.0, 0.68, "OPAQUE"),
    ("DA_Door", [0.588, 0.439, 0.306, 1.0], 0.0, 0.72, "OPAQUE"),
    ("DA_Frame", [0.235, 0.243, 0.259, 1.0], 0.35, 0.45, "OPAQUE"),
    ("DA_Glass", [0.680, 0.820, 0.890, 0.36], 0.10, 0.12, "BLEND"),
    ("DA_Column", [0.839, 0.824, 0.800, 1.0], 0.0, 0.88, "OPAQUE"),
    ("DA_Stair", [0.808, 0.800, 0.784, 1.0], 0.0, 0.85, "OPAQUE"),
    ("DA_Railing", [0.275, 0.282, 0.298, 1.0], 0.40, 0.48, "OPAQUE"),
    ("DA_Slab", [0.871, 0.863, 0.847, 1.0], 0.0, 0.90, "OPAQUE"),
    ("DA_Roof", [0.690, 0.520, 0.440, 1.0], 0.0, 0.84, "OPAQUE"),
    ("DA_Beam", [0.550, 0.580, 0.630, 1.0], 0.0, 0.72, "OPAQUE"),
    ("DA_Duct", [0.250, 0.550, 0.850, 1.0], 0.10, 0.55, "OPAQUE"),
    ("DA_Pipe", [0.900, 0.420, 0.200, 1.0], 0.15, 0.50, "OPAQUE"),
    ("DA_MepOpening", [0.620, 0.640, 0.680, 0.55], 0.0, 0.70, "BLEND"),
]
MAT_INDEX = {m[0]: idx for idx, m in enumerate(MATERIALS)}


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _sub3(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _norm3(v):
    l = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
    return (v[0] / l, v[1] / l, v[2] / l) if l > 1e-9 else (0.0, 1.0, 0.0)


def _signed_area_2d(pts):
    s = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        s += x1 * y2 - x2 * y1
    return s * 0.5


def _point_in_tri_2d(p, a, b, c):
    def sign(p1, p2, p3):
        return (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1])
    d1, d2, d3 = sign(p, a, b), sign(p, b, c), sign(p, c, a)
    has_neg = (d1 < -1e-6) or (d2 < -1e-6) or (d3 < -1e-6)
    has_pos = (d1 > 1e-6) or (d2 > 1e-6) or (d3 > 1e-6)
    return not (has_neg and has_pos)


def triangulate_2d(poly):
    """耳切法三角化任意简单 2D 多边形（支持凹多边形），返回 CCW 顶点三元组列表 [(a, b, c), ...]。"""
    pts = []
    for p in poly or []:
        q = (float(p[0]), float(p[1]))
        if not pts or math.hypot(q[0] - pts[-1][0], q[1] - pts[-1][1]) > 1.0:
            pts.append(q)
    if len(pts) >= 2 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) <= 1.0:
        pts.pop()
    if len(pts) < 3:
        return []
    if _signed_area_2d(pts) < 0:
        pts.reverse()
    if len(pts) == 3:
        return [(pts[0], pts[1], pts[2])]

    verts = list(range(len(pts)))
    tris = []
    guard = len(verts) * len(verts) + 10
    while len(verts) > 3 and guard > 0:
        guard -= 1
        ear_found = False
        m = len(verts)
        for i in range(m):
            a = pts[verts[(i - 1) % m]]
            b = pts[verts[i]]
            c = pts[verts[(i + 1) % m]]
            cross_z = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
            if cross_z <= 1e-4:
                continue
            blocked = False
            for j in range(m):
                if j in ((i - 1) % m, i, (i + 1) % m):
                    continue
                if _point_in_tri_2d(pts[verts[j]], a, b, c):
                    blocked = True
                    break
            if not blocked:
                tris.append((a, b, c))
                verts.pop(i)
                ear_found = True
                break
        if not ear_found:
            break
    if len(verts) == 3:
        tris.append((pts[verts[0]], pts[verts[1]], pts[verts[2]]))
    elif len(verts) > 3:
        # 退化自交多边形兜底扇形三角化
        v0 = pts[verts[0]]
        for i in range(1, len(verts) - 1):
            tris.append((v0, pts[verts[i]], pts[verts[i + 1]]))
    return tris


class GlbMeshBuilder:
    """按材质分桶累积三角形，最终打包为标准 glTF 2.0 Binary (.glb)。"""

    def __init__(self):
        self.buckets = {m[0]: [] for m in MATERIALS}  # mat_name -> [(p0, p1, p2), ...] in CAD mm
        self.objects = []
        self.level = 1
        self.meta = {}

    def begin_object(self, kind, object_id, **meta):
        record = {
            'kind': kind, 'id': str(object_id), 'level': self.level,
            'ranges': {name: [len(tris), len(tris)] for name, tris in self.buckets.items()},
        }
        for key, value in meta.items():
            if value is not None:
                record[key] = value
        self.objects.append(record)

    def end_object(self):
        record = self.objects[-1]
        for name, tris in self.buckets.items():
            record['ranges'][name][1] = len(tris)
        record['ranges'] = {k: v for k, v in record['ranges'].items() if v[1] > v[0]}

    def add_tri(self, mat, p0, p1, p2):
        e1 = _sub3(p1, p0)
        e2 = _sub3(p2, p0)
        cr = _cross(e1, e2)
        if cr[0] * cr[0] + cr[1] * cr[1] + cr[2] * cr[2] < 1e-6:
            return
        self.buckets[mat].append((p0, p1, p2))

    def add_quad(self, mat, p0, p1, p2, p3):
        self.add_tri(mat, p0, p1, p2)
        self.add_tri(mat, p0, p2, p3)

    def add_prism(self, mat, poly, z0, z1):
        if z1 - z0 < 1.0 or not poly or len(poly) < 3:
            return
        pts = []
        for p in poly:
            q = (float(p[0]), float(p[1]))
            if not pts or math.hypot(q[0] - pts[-1][0], q[1] - pts[-1][1]) > 1.0:
                pts.append(q)
        if len(pts) >= 2 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) <= 1.0:
            pts.pop()
        if len(pts) < 3:
            return
        if _signed_area_2d(pts) < 0:
            pts.reverse()
        tris = triangulate_2d(pts)
        for a, b, c in tris:
            # 顶面 (+Z)
            self.add_tri(mat, (a[0], a[1], z1), (b[0], b[1], z1), (c[0], c[1], z1))
            # 底面 (-Z)
            self.add_tri(mat, (a[0], a[1], z0), (c[0], c[1], z0), (b[0], b[1], z0))
        n = len(pts)
        for i in range(n):
            a = pts[i]
            b = pts[(i + 1) % n]
            self.add_quad(mat, (a[0], a[1], z0), (b[0], b[1], z0), (b[0], b[1], z1), (a[0], a[1], z1))

    def add_cut_floor(self, mat, room, columns, z0, z1):
        from plan_mesh_cuts import floor_grid
        xs, ys, cells, _ = floor_grid(room, columns)
        for i, j in sorted(cells):
            corners = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)]
            top = [(xs[x], ys[y], z1) for x, y in corners]
            bottom = [(xs[x], ys[y], z0) for x, y in corners]
            self.add_quad(mat, *top)
            self.add_quad(mat, *reversed(bottom))
            for k, neighbor in enumerate(((i, j - 1), (i + 1, j), (i, j + 1), (i - 1, j))):
                if neighbor not in cells:
                    end = (k + 1) % 4
                    self.add_quad(mat, bottom[k], bottom[end], top[end], top[k])

    def add_wall_box(self, mat, origin, d, n, u0, u1, z0, z1, v0, v1):
        if u1 - u0 < 1.0 or z1 - z0 < 1.0 or v1 - v0 < 1.0:
            return
        ox, oy = float(origin[0]), float(origin[1])
        dx, dy = float(d[0]), float(d[1])
        nx, ny = float(n[0]), float(n[1])
        poly = [
            (ox + dx * u0 + nx * v0, oy + dy * u0 + ny * v0),
            (ox + dx * u1 + nx * v0, oy + dy * u1 + ny * v0),
            (ox + dx * u1 + nx * v1, oy + dy * u1 + ny * v1),
            (ox + dx * u0 + nx * v1, oy + dy * u0 + ny * v1),
        ]
        self.add_prism(mat, poly, z0, z1)

    def add_wedge(self, mat, p0, p1, width, z0, z1, z_base):
        dx, dy = float(p1[0]) - float(p0[0]), float(p1[1]) - float(p0[1])
        ln = math.hypot(dx, dy)
        if ln < 20.0:
            return
        nx, ny = -dy / ln * (width / 2.0), dx / ln * (width / 2.0)
        zb = min(float(z_base), float(z0) - 40.0, float(z1) - 40.0)
        aL = (float(p0[0]) + nx, float(p0[1]) + ny, float(z0))
        aR = (float(p0[0]) - nx, float(p0[1]) - ny, float(z0))
        bL = (float(p1[0]) + nx, float(p1[1]) + ny, float(z1))
        bR = (float(p1[0]) - nx, float(p1[1]) - ny, float(z1))
        baL = (aL[0], aL[1], zb)
        baR = (aR[0], aR[1], zb)
        bbL = (bL[0], bL[1], zb)
        bbR = (bR[0], bR[1], zb)
        # 顶斜坡、底面、四个侧面
        self.add_quad(mat, aR, bR, bL, aL)
        self.add_quad(mat, baL, bbL, bbR, baR)
        self.add_quad(mat, baR, bbR, bR, aR)
        self.add_quad(mat, bbL, baL, aL, bL)
        self.add_quad(mat, baL, baR, aR, aL)
        self.add_quad(mat, bbR, bbL, bL, bR)

    def add_sloped_panel(self, mat, poly3d, thickness=120.0):
        pts = [(float(p[0]), float(p[1]), float(p[2])) for p in (poly3d or [])]
        if len(pts) < 3:
            return
        e1 = _sub3(pts[1], pts[0])
        e2 = _sub3(pts[2], pts[0])
        nrm = _norm3(_cross(e1, e2))
        if nrm[2] < 0:
            pts.reverse()
            nrm = (-nrm[0], -nrm[1], -nrm[2])
        # 构造局部 2D 投影进行三角化
        bot = [(p[0] - nrm[0] * thickness, p[1] - nrm[1] * thickness, p[2] - nrm[2] * thickness) for p in pts]
        for i in range(1, len(pts) - 1):
            self.add_tri(mat, pts[0], pts[i], pts[i + 1])
            self.add_tri(mat, bot[0], bot[i + 1], bot[i])
        n = len(pts)
        for i in range(n):
            j = (i + 1) % n
            self.add_quad(mat, bot[i], bot[j], pts[j], pts[i])

    def build_glb_bytes(self):
        # 计算全局中心（水平居中，Z=0 保持地面原点）
        xs, ys, zs = [], [], []
        for tris in self.buckets.values():
            for p0, p1, p2 in tris:
                xs.extend((p0[0], p1[0], p2[0]))
                ys.extend((p0[1], p1[1], p2[1]))
                zs.extend((p0[2], p1[2], p2[2]))
        if not xs:
            cx, cy = 0.0, 0.0
            bounds_m = [0.0, 0.0, 0.0]
        else:
            cx = (min(xs) + max(xs)) * 0.5
            cy = (min(ys) + max(ys)) * 0.5
            bounds_m = [round((max(xs) - min(xs)) / 1000.0, 3), round((max(ys) - min(ys)) / 1000.0, 3), round((max(zs) - min(zs)) / 1000.0, 3)]

        def to_gltf(p):
            return ((p[0] - cx) / 1000.0, p[2] / 1000.0, -(p[1] - cy) / 1000.0)

        bin_chunks = bytearray()
        buffer_views = []
        accessors = []
        meshes = []
        nodes = []
        total_verts = 0
        total_tris = 0

        def append_buffer(raw_bytes, target):
            while len(bin_chunks) % 4 != 0:
                bin_chunks.append(0)
            offset = len(bin_chunks)
            bin_chunks.extend(raw_bytes)
            bv_idx = len(buffer_views)
            buffer_views.append({"buffer": 0, "byteOffset": offset, "byteLength": len(raw_bytes), "target": target})
            return bv_idx

        for mat_name, _rgba, _met, _rough, _am in MATERIALS:
            tris = self.buckets.get(mat_name) or []
            if not tris:
                continue
            pos_buf = bytearray()
            nrm_buf = bytearray()
            min_p = [float("inf"), float("inf"), float("inf")]
            max_p = [float("-inf"), float("-inf"), float("-inf")]
            vcount = 0
            for p0, p1, p2 in tris:
                g0, g1, g2 = to_gltf(p0), to_gltf(p1), to_gltf(p2)
                nrm = _norm3(_cross(_sub3(g1, g0), _sub3(g2, g0)))
                for gp in (g0, g1, g2):
                    pos_buf.extend(struct.pack("<fff", gp[0], gp[1], gp[2]))
                    nrm_buf.extend(struct.pack("<fff", nrm[0], nrm[1], nrm[2]))
                    for k in range(3):
                        if gp[k] < min_p[k]:
                            min_p[k] = gp[k]
                        if gp[k] > max_p[k]:
                            max_p[k] = gp[k]
                vcount += 3
                total_tris += 1
            total_verts += vcount

            bv_pos = append_buffer(pos_buf, 34962)
            acc_pos = len(accessors)
            accessors.append({
                "bufferView": bv_pos,
                "componentType": 5126,
                "count": vcount,
                "type": "VEC3",
                "min": [round(v, 5) for v in min_p],
                "max": [round(v, 5) for v in max_p],
            })

            bv_nrm = append_buffer(nrm_buf, 34962)
            acc_nrm = len(accessors)
            accessors.append({
                "bufferView": bv_nrm,
                "componentType": 5126,
                "count": vcount,
                "type": "VEC3",
            })

            mesh_idx = len(meshes)
            meshes.append({
                "name": mat_name,
                "primitives": [{
                    "attributes": {"POSITION": acc_pos, "NORMAL": acc_nrm},
                    "material": MAT_INDEX[mat_name],
                    "mode": 4,
                }],
            })
            nodes.append({"name": mat_name, "mesh": mesh_idx})

        while len(bin_chunks) % 4 != 0:
            bin_chunks.append(0)

        gltf_mats = []
        for mat_name, rgba, met, rough, am in MATERIALS:
            m_obj = {
                "name": mat_name,
                "pbrMetallicRoughness": {
                    "baseColorFactor": rgba,
                    "metallicFactor": met,
                    "roughnessFactor": rough,
                },
                "doubleSided": am == "BLEND",
            }
            if am != "OPAQUE":
                m_obj["alphaMode"] = am
            gltf_mats.append(m_obj)

        gltf_json = {
            "asset": {"version": "2.0", "generator": "DesignAgent plan_export_glb.py"},
            "extras": {"designAgent": {"originMm": [cx, cy, 0], "objects": self.objects, **self.meta}},
            "scene": 0,
            "scenes": [{"name": "DesignAgentModel", "nodes": list(range(len(nodes)))}],
            "nodes": nodes,
            "meshes": meshes,
            "materials": gltf_mats,
            "accessors": accessors,
            "bufferViews": buffer_views,
            "buffers": [{"byteLength": len(bin_chunks)}],
        }
        json_bytes = json.dumps(gltf_json, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        while len(json_bytes) % 4 != 0:
            json_bytes += b" "

        total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_chunks)
        header = struct.pack("<III", 0x46546C67, 2, total_len)
        c0 = struct.pack("<II", len(json_bytes), 0x4E4F534A) + json_bytes
        c1 = struct.pack("<II", len(bin_chunks), 0x004E4942) + bytes(bin_chunks)
        return header + c0 + c1, {
            "vertices": total_verts,
            "triangles": total_tris,
            "meshes": len(meshes),
            "bounds_m": bounds_m,
        }


def _expand_curved_walls(walls, openings=None, step_deg=5.0):
    """把带 curve 的弧形墙按弧线采样成若干段直墙（展开规则与 plan_verify 共用 plan_curve.expand_curved_walls）。"""
    from plan_curve import expand_curved_walls

    return expand_curved_walls(walls, openings, step_deg)


def _emit_floor(mb, plan, z_base, storey_h, is_bottom, is_top):
    walls, openings = _expand_curved_walls(plan.get("walls") or [], plan.get("openings") or [])
    rooms = plan.get("rooms") or []
    columns = plan.get("columns") or []
    stairs = plan.get("stairs") or []
    railings = plan.get("railings") or []
    roof = plan.get("roof")
    roofs = plan.get("roofs") or []
    site = plan.get("site") or {}

    by_wall = {}
    for o in openings:
        by_wall.setdefault(o.get("wall"), []).append(o)

    # 建筑外轮廓中心（判断飘窗朝外方向）
    outline = (roof or {}).get("outline") or []
    if len(outline) >= 3:
        ocx = sum(float(p[0]) for p in outline) / len(outline)
        ocy = sum(float(p[1]) for p in outline) / len(outline)
    else:
        ocx, ocy = 0.0, 0.0

    # 1. 墙体（按洞口拆段 + 窗台 + 过梁）与精细门窗
    for w in walls:
        sx, sy = float(w["start"][0]), float(w["start"][1])
        ex, ey = float(w["end"][0]), float(w["end"][1])
        length = math.hypot(ex - sx, ey - sy)
        if length < 10.0:
            continue
        t = float(w.get("thickness") or 200.0)
        wh = float(w.get("height") or storey_h)
        d = ((ex - sx) / length, (ey - sy) / length)
        n = (-d[1], d[0])
        half = t * 0.5
        ops = list(by_wall.get(w.get("id"), []))
        if w.get("column_spans"):
            from plan_mesh_cuts import validate_spans
            validate_spans(w, columns, ops)
            ops.extend({"offset": a, "width": b - a, "type": "column_cut"} for a, b in w["column_spans"])
        ops.sort(key=lambda x: float(x.get("offset", 0)))

        mb.begin_object('wall', w.get('id'))
        cursor = 0.0
        opening_ops = []
        for o in ops:
            u0 = max(cursor, float(o.get("offset", 0)))
            u1 = min(length, u0 + float(o.get("width", 0)))
            if u1 <= u0 + 1.0:
                continue
            if u0 - cursor > 1.0:
                mb.add_wall_box("DA_Wall", (sx, sy), d, n, cursor, u0, z_base, z_base + wh, -half, half)
            if o.get("type") == "column_cut":
                cursor = u1
                continue
            sill = max(0.0, float(o.get("sill", 0)))
            oh = max(100.0, float(o.get("height", 2100)))
            head = min(wh, sill + oh)
            if sill > 1.0:
                mb.add_wall_box("DA_Wall", (sx, sy), d, n, u0, u1, z_base, z_base + sill, -half, half)
            if wh - head > 1.0:
                mb.add_wall_box("DA_Wall", (sx, sy), d, n, u0, u1, z_base + head, z_base + wh, -half, half)
            opening_ops.append((o, u0, u1, sill, head, u1 - u0))
            cursor = u1
        if length - cursor > 1.0:
            mb.add_wall_box("DA_Wall", (sx, sy), d, n, cursor, length, z_base, z_base + wh, -half, half)
        mb.end_object()

        # 门窗精细几何单独记成 opening 构件，3D 拾取时可回查构件证据
        for o, u0, u1, sill, head, ow in opening_ops:
            otype = o.get("type")
            if otype not in ("door", "window"):
                continue
            mb.begin_object(
                'opening', o.get('id'),
                component_id='%s/%s' % (mb.level, o.get('id')),
                opening_type=otype,
                code=o.get('code'),
                wall=w.get('id'),
                offset=round(float(o.get('offset', 0)), 1),
                width=round(float(o.get('width', 0)), 1),
                height=round(float(o.get('height', 0)), 1),
                sill=round(float(o.get('sill', 0)), 1),
                spanning=o.get('spanning'),
            )
            if otype == "door":
                d_style = o.get("style") or "swing"
                jamb = 45.0
                mb.add_wall_box("DA_Frame", (sx, sy), d, n, u0, u0 + jamb, z_base, z_base + head, -half, half)
                mb.add_wall_box("DA_Frame", (sx, sy), d, n, u1 - jamb, u1, z_base, z_base + head, -half, half)
                mb.add_wall_box("DA_Frame", (sx, sy), d, n, u0, u1, z_base + head - jamb, z_base + head, -half, half)
                if d_style == "sliding":
                    mb.add_wall_box("DA_Glass", (sx, sy), d, n, u0 + jamb, u1 - jamb, z_base + 50, z_base + head - jamb, -12, 12)
                else:
                    mb.add_wall_box("DA_Door", (sx, sy), d, n, u0 + jamb, u1 - jamb, z_base + 5, z_base + head - jamb, -22, 22)
            elif otype == "window":
                w_style = o.get("window_style") or o.get("style") or "casement"
                fw = 55.0
                if w_style == "bay":
                    bdepth = max(350.0, float(o.get("bay_depth") or 600.0))
                    mx = sx + d[0] * (u0 + ow * 0.5)
                    my = sy + d[1] * (u0 + ow * 0.5)
                    sign = 1.0 if (mx - ocx) * n[0] + (my - ocy) * n[1] >= 0 else -1.0
                    v_in = -half if sign > 0 else -half - bdepth
                    v_out = half + bdepth if sign > 0 else half
                    # 飘窗底板 + 顶板 + 三面玻璃
                    mb.add_wall_box("DA_Trim", (sx, sy), d, n, u0 - 40, u1 + 40, z_base + sill - 100, z_base + sill, v_in, v_out)
                    mb.add_wall_box("DA_Trim", (sx, sy), d, n, u0 - 40, u1 + 40, z_base + head, z_base + head + 100, v_in, v_out)
                    v_front = v_out - 35 if sign > 0 else v_in + 35
                    mb.add_wall_box("DA_Glass", (sx, sy), d, n, u0 + fw, u1 - fw, z_base + sill + fw, z_base + head - fw, v_front - 12, v_front + 12)
                    mb.add_wall_box("DA_Frame", (sx, sy), d, n, u0, u0 + fw, z_base + sill, z_base + head, v_front - 28, v_front + 28)
                    mb.add_wall_box("DA_Frame", (sx, sy), d, n, u1 - fw, u1, z_base + sill, z_base + head, v_front - 28, v_front + 28)
                    # 飘窗左右侧玻璃
                    v_sa, v_sb = (half, v_out) if sign > 0 else (v_in, -half)
                    mb.add_wall_box("DA_Glass", (sx, sy), d, n, u0 + 10, u0 + 34, z_base + sill + fw, z_base + head - fw, v_sa, v_sb)
                    mb.add_wall_box("DA_Glass", (sx, sy), d, n, u1 - 34, u1 - 10, z_base + sill + fw, z_base + head - fw, v_sa, v_sb)
                else:
                    # 外框 + 中梃 + 玻璃
                    mb.add_wall_box("DA_Frame", (sx, sy), d, n, u0, u1, z_base + sill, z_base + sill + fw, -35, 35)
                    mb.add_wall_box("DA_Frame", (sx, sy), d, n, u0, u1, z_base + head - fw, z_base + head, -35, 35)
                    mb.add_wall_box("DA_Frame", (sx, sy), d, n, u0, u0 + fw, z_base + sill, z_base + head, -35, 35)
                    mb.add_wall_box("DA_Frame", (sx, sy), d, n, u1 - fw, u1, z_base + sill, z_base + head, -35, 35)
                    cols = max(1, min(6, int(round(ow / 750.0))))
                    for ci in range(1, cols):
                        mu = u0 + ow * ci / cols
                        mb.add_wall_box("DA_Frame", (sx, sy), d, n, mu - 22, mu + 22, z_base + sill + fw, z_base + head - fw, -28, 28)
                    mb.add_wall_box("DA_Glass", (sx, sy), d, n, u0 + fw, u1 - fw, z_base + sill + fw, z_base + head - fw, -10, 10)
            mb.end_object()

    # 2. 结构柱
    for col in columns:
        mb.begin_object('column', col.get('id'))
        cx, cy = float(col["center"][0]), float(col["center"][1])
        cw, cd = float(col.get("width", 400)) * 0.5, float(col.get("depth", 400)) * 0.5
        ch = float(col.get("height") or storey_h)
        mb.add_prism("DA_Column", [(cx - cw, cy - cd), (cx + cw, cy - cd), (cx + cw, cy + cd), (cx - cw, cy + cd)], z_base, z_base + ch)
        mb.end_object()

    # 3. 房间地面（跳过 void 挑空与 stair 梯井）
    for rm in rooms:
        if rm.get("type") in ("void", "stair"):
            continue
        poly = rm.get("polygon") or []
        if len(poly) >= 3:
            mb.begin_object('room', rm.get('id'))
            mat = "DA_FloorTile" if WET_ROOM_RE.search(rm.get("name") or "") else "DA_Floor"
            if rm.get("column_cuts"):
                mb.add_cut_floor(mat, rm, columns, z_base, z_base + 20.0)
            else:
                mb.add_prism(mat, poly, z_base, z_base + 20.0)
            mb.end_object()

    # 4. 非首层楼板（顶层屋面另建）
    if not is_bottom and len(outline) >= 3:
        mb.add_prism("DA_Slab", outline, z_base - 120.0, z_base)

    # 5. 室内楼梯
    for st in stairs:
        mb.begin_object('stair', st.get('id'))
        for flt in st.get("flights") or []:
            for step in flt.get("steps") or []:
                mb.add_prism("DA_Stair", step.get("polygon"), z_base + float(step.get("z0", 0)), z_base + float(step.get("z1", 150)))
        for ld in st.get("landings") or []:
            mb.add_prism("DA_Stair", ld.get("polygon"), z_base + float(ld.get("z0", 0)), z_base + float(ld.get("z1", 150)))
        mb.end_object()

    # 6. 栏杆 / 栏板
    for rl in railings:
        pts = rl.get("points") or []
        rh = float(rl.get("height") or 1100.0)
        rstyle = rl.get("style") or "picket"
        rthick = float(rl.get("thickness") or (120.0 if rstyle == "solid" else 40.0))
        for a, b in zip(pts, pts[1:]):
            dx, dy = float(b[0]) - float(a[0]), float(b[1]) - float(a[1])
            ln = math.hypot(dx, dy)
            if ln < 20.0:
                continue
            d = (dx / ln, dy / ln)
            n = (-d[1], d[0])
            z0 = z_base + float(a[2] if len(a) > 2 else 0.0)
            if rstyle == "solid":
                mb.add_wall_box("DA_Wall", (a[0], a[1]), d, n, 0, ln, z0, z0 + rh, -rthick * 0.5, rthick * 0.5)
            elif rstyle == "glass":
                mb.add_wall_box("DA_Glass", (a[0], a[1]), d, n, 0, ln, z0 + 60, z0 + rh - 50, -10, 10)
                mb.add_wall_box("DA_Railing", (a[0], a[1]), d, n, 0, ln, z0 + rh - 50, z0 + rh, -28, 28)
            else:
                # 扶手 + 下横杆 + 竖向立杆
                mb.add_wall_box("DA_Railing", (a[0], a[1]), d, n, 0, ln, z0 + rh - 45, z0 + rh, -24, 24)
                mb.add_wall_box("DA_Railing", (a[0], a[1]), d, n, 0, ln, z0 + 80, z0 + 115, -18, 18)
                n_posts = max(2, int(ln / 160.0) + 1)
                for pi in range(n_posts):
                    u = ln * pi / max(n_posts - 1, 1)
                    mb.add_wall_box("DA_Railing", (a[0], a[1]), d, n, max(0, u - 14), min(ln, u + 14), z0, z0 + rh - 45, -14, 14)

    # 7. 屋面（坡屋顶优先，否则顶层建平屋面 + 女儿墙）
    if roofs:
        for rf in roofs:
            for face in rf.get("faces") or []:
                raw_poly = face.get("polygon") if isinstance(face, dict) else face
                pts3 = [(p[0], p[1], z_base + storey_h + float(p[2])) for p in (raw_poly or [])]
                if len(pts3) >= 3:
                    mb.add_sloped_panel("DA_Roof", pts3, 120.0)
            for gb in rf.get("gables") or []:
                raw_poly = gb.get("polygon") if isinstance(gb, dict) else gb
                pts3 = [(p[0], p[1], z_base + storey_h + float(p[2])) for p in (raw_poly or [])]
                if len(pts3) >= 3:
                    mb.add_sloped_panel("DA_Wall", pts3, 200.0)
    elif is_top and roof and len(outline) >= 3:
        rthick = float(roof.get("thickness") or 120.0)
        mb.add_prism("DA_Slab", outline, z_base + storey_h, z_base + storey_h + rthick)
        for p in roof.get("parapets") or []:
            sx, sy = float(p["start"][0]), float(p["start"][1])
            ex, ey = float(p["end"][0]), float(p["end"][1])
            ln = math.hypot(ex - sx, ey - sy)
            if ln < 20.0:
                continue
            d = ((ex - sx) / ln, (ey - sy) / ln)
            n = (-d[1], d[0])
            pt = float(p.get("thickness") or 200.0) * 0.5
            ph = float(p.get("height") or 1100.0)
            mb.add_wall_box("DA_Wall", (sx, sy), d, n, 0, ln, z_base + storey_h + rthick, z_base + storey_h + rthick + ph, -pt, pt)

    # 8. 首层室外场地与平面装饰构件
    if site:
        if is_bottom:
            for seg in site.get("plinth_segments") or []:
                p0, p1 = seg["start"], seg["end"]
                ln = math.hypot(float(p1[0]) - float(p0[0]), float(p1[1]) - float(p0[1]))
                if ln < 40.0:
                    continue
                d = ((float(p1[0]) - float(p0[0])) / ln, (float(p1[1]) - float(p0[1])) / ln)
                n = (-d[1], d[0])
                mx, my = (float(p0[0]) + float(p1[0])) * 0.5, (float(p0[1]) + float(p1[1])) * 0.5
                sign = 1.0 if (mx - ocx) * n[0] + (my - ocy) * n[1] >= 0 else -1.0
                v0, v1 = (-200.0, 15.0) if sign > 0 else (-15.0, 200.0)
                mb.add_wall_box("DA_Wall_Base", p0, d, n, 0, ln, z_base + float(seg.get("z0", -450)), z_base + float(seg.get("z1", 0)), v0, v1)
            apron = site.get("apron")
            if apron and len(outline) >= 3:
                aw = max(500.0, float(apron.get("width", 800)))
                az = z_base + float(apron.get("z", 0))
                for i in range(len(outline)):
                    p0, p1 = outline[i], outline[(i + 1) % len(outline)]
                    ln = math.hypot(float(p1[0]) - float(p0[0]), float(p1[1]) - float(p0[1]))
                    if ln < 50.0:
                        continue
                    d = ((float(p1[0]) - float(p0[0])) / ln, (float(p1[1]) - float(p0[1])) / ln)
                    n = (-d[1], d[0])
                    mx, my = (float(p0[0]) + float(p1[0])) * 0.5, (float(p0[1]) + float(p1[1])) * 0.5
                    sign = 1.0 if (mx - ocx) * n[0] + (my - ocy) * n[1] >= 0 else -1.0
                    v0, v1 = (15.0, aw) if sign > 0 else (-aw, -15.0)
                    mb.add_wall_box("DA_Site", p0, d, n, 0, ln, az - 60.0, az, v0, v1)
            for st in site.get("steps") or []:
                if st.get("landing"):
                    ld = st["landing"]
                    mb.add_prism("DA_Site", ld.get("polygon"), z_base + float(ld.get("z0", -450)), z_base + float(ld.get("z1", -20)))
                for trd in st.get("treads") or []:
                    mb.add_prism("DA_Site", trd.get("polygon"), z_base + float(trd.get("z0", -450)), z_base + float(trd.get("z1", -20)))
                for ck in st.get("cheeks") or []:
                    mb.add_prism("DA_Wall_Base", ck.get("polygon"), z_base + float(ck.get("z0", -450)), z_base + float(ck.get("z1", 180)))
            for rm in site.get("ramps") or []:
                for seg in rm.get("segments") or []:
                    mb.add_wedge(
                        "DA_Site",
                        seg["start"],
                        seg["end"],
                        float(seg.get("width", 1500)),
                        z_base + float(seg.get("z0", -450)),
                        z_base + float(seg.get("z1", -20)),
                        z_base + float(seg.get("z_base", -450)),
                    )
                for ld in rm.get("landings") or []:
                    mb.add_prism("DA_Site", ld.get("polygon"), z_base + float(ld.get("z0", -450)), z_base + float(ld.get("z1", -20)))
        for cp in site.get("canopies") or []:
            cz = z_base + float(cp.get("z", 2600))
            ct = float(cp.get("thickness", 160))
            mb.add_prism("DA_Trim", cp.get("polygon"), cz, cz + ct)
        for tm in site.get("trims") or []:
            mb.add_prism("DA_Trim", tm.get("polygon"), z_base + float(tm.get("z0", 0)), z_base + float(tm.get("z1", storey_h)))


def export_plan_or_building_to_glb(input_path, out_path=None):
    src = Path(input_path).resolve()
    data = json.loads(src.read_text(encoding="utf-8"))
    mb = GlbMeshBuilder()

    schema = str(data.get("schema") or "")
    if schema.startswith("design-agent/building@"):
        floors = data.get("floors") or []
        for idx, fl in enumerate(floors):
            mb.level = fl.get('level', idx + 1)
            p_obj = fl.get("plan") if isinstance(fl.get("plan"), dict) else fl
            z_base = float(fl.get("elevation", 0.0))
            sh = float(fl.get("height") or (p_obj.get("storey") or {}).get("height", 2800.0))
            _emit_floor(mb, p_obj, z_base, sh, is_bottom=(idx == 0), is_top=(idx == len(floors) - 1))
        # 整楼立面水平腰线与勒脚
        facade = data.get("facade") or {}
        if floors:
            f0 = floors[0].get("plan") if isinstance(floors[0].get("plan"), dict) else floors[0]
            outline = (f0.get("roof") or {}).get("outline") or []
            if len(outline) >= 3:
                ocx = sum(float(p[0]) for p in outline) / len(outline)
                ocy = sum(float(p[1]) for p in outline) / len(outline)
                for corn in facade.get("cornices") or []:
                    cz = float(corn.get("z", 0))
                    ch = float(corn.get("height", 180))
                    proj = float(corn.get("projection", 160))
                    for i in range(len(outline)):
                        p0, p1 = outline[i], outline[(i + 1) % len(outline)]
                        ln = math.hypot(float(p1[0]) - float(p0[0]), float(p1[1]) - float(p0[1]))
                        if ln < 40.0:
                            continue
                        d = ((float(p1[0]) - float(p0[0])) / ln, (float(p1[1]) - float(p0[1])) / ln)
                        n = (-d[1], d[0])
                        mx, my = (float(p0[0]) + float(p1[0])) * 0.5, (float(p0[1]) + float(p1[1])) * 0.5
                        sign = 1.0 if (mx - ocx) * n[0] + (my - ocy) * n[1] >= 0 else -1.0
                        v0, v1 = (0.0, proj) if sign > 0 else (-proj, 0.0)
                        mb.add_wall_box("DA_Trim", p0, d, n, 0, ln, cz, cz + ch, v0, v1)
    else:
        mb.level = data.get('level', 1)
        sh = float((data.get("storey") or {}).get("height", 2800.0))
        # 单层平面：坡屋顶和平屋面都算顶层，否则平屋面与女儿墙会被漏掉
        has_top = bool(data.get("roofs") or data.get("roof"))
        _emit_floor(mb, data, 0.0, sh, is_bottom=True, is_top=has_top)

    glb_bytes, stats = mb.build_glb_bytes()
    if out_path:
        dest = Path(out_path).resolve()
        if dest.suffix.lower() != ".glb":
            dest = dest.with_suffix(".glb")
    else:
        stem = src.name.replace(".building.json", "").replace(".plan.json", "").replace(".json", "")
        dest = src.with_name(stem + ".glb")
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(glb_bytes)
    return {
        "path": str(dest),
        "bytes": len(glb_bytes),
        "vertices": stats["vertices"],
        "triangles": stats["triangles"],
        "meshes": stats["meshes"],
        "bounds_m": stats["bounds_m"],
    }


def main():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass
    parser = argparse.ArgumentParser(description="将 plan.json / building.json 直接导出为标准 glTF 2.0 (.glb)")
    parser.add_argument("--input", required=True, help="plan.json 或 building.json 路径")
    parser.add_argument("--out", help="输出 .glb 路径（默认同目录同名 .glb）")
    args = parser.parse_args()
    res = export_plan_or_building_to_glb(args.input, args.out)
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
