#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""坡屋面：由檐口轮廓 + 屋脊 + 形式 + 坡度算出每一块坡面、斜脊、天沟和山墙。

做法是「下包络」：每条檐口边定义一张从檐口向内升高的斜面，屋面就是这些斜面里最低的那张。
某条边对应的那块屋面，就是「这张斜面在所有斜面里最低」的区域 —— 而「斜面 i ≤ 斜面 j」
是一个线性不等式（半平面），所以每块屋面 = 檐口轮廓被若干半平面依次裁剪的结果。
精确、不迭代、不依赖直骨架，凹角处天然生成天沟。

form：
  hip    四条檐口边都起坡，脊由几何算出（矩形时就是中间那条）
  gable  只有和屋脊大致平行的边起坡，其余边是垂直山墙
  shed   只有离屋脊最远的那条边起坡，屋面是单坡

坐标：xy 与 plan.json 相同（mm）；z 相对檐口，檐口处为 0，向上为正。
"""
import math

EPS = 1e-6
MIN_AREA = 1e3  # mm²，小于这个面积的碎块丢掉


def _pt(p):
    return (float(p[0]), float(p[1]))


def polygon_area(points):
    return sum(points[i - 1][0] * points[i][1] - points[i][0] * points[i - 1][1] for i in range(len(points))) / 2.0


def point_in_polygon(p, poly):
    x, y = p
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi:
            inside = not inside
        j = i
    return inside


def clean_ring(points):
    """去掉重复点和共线的中间点，统一成逆时针。"""
    pts = [_pt(p) for p in points]
    out = []
    for p in pts:
        if not out or math.dist(p, out[-1]) > 1.0:
            out.append(p)
    while len(out) > 1 and math.dist(out[0], out[-1]) <= 1.0:
        out.pop()
    changed = True
    while changed and len(out) > 3:
        changed = False
        for k in range(len(out)):
            a, b, c = out[k - 1], out[k], out[(k + 1) % len(out)]
            cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
            if abs(cross) <= 1.0 * max(1.0, math.dist(a, b) + math.dist(b, c)):
                out.pop(k)
                changed = True
                break
    if polygon_area(out) < 0:
        out.reverse()
    return out


def offset_ring(points, distance):
    """把逆时针轮廓向外平移 distance（miter 斜接）。返回 (新轮廓, 警告列表)。

    凹角处外扩会在拐角自交，这里只做面积检查：偏移后面积没变大就说明算坏了，退回原轮廓。
    """
    warnings = []
    if distance <= 0:
        return list(points), warnings
    n = len(points)
    out = []
    for k in range(n):
        prev, cur, nxt = points[k - 1], points[k], points[(k + 1) % n]
        d0 = _unit(_sub(cur, prev))
        d1 = _unit(_sub(nxt, cur))
        # 逆时针轮廓的左法向指向内侧，外扩要用反方向
        n0 = (d0[1], -d0[0])
        n1 = (d1[1], -d1[0])
        # 两条偏移后的边求交；夹角太小（接近 180°）时按角平分线外推
        denom = d0[0] * d1[1] - d0[1] * d1[0]
        if abs(denom) < 1e-9:
            out.append((cur[0] + n1[0] * distance, cur[1] + n1[1] * distance))
            continue
        # 边 0 过 prev+n0*d、方向 d0；边 1 过 cur+n1*d、方向 d1
        p0 = (prev[0] + n0[0] * distance, prev[1] + n0[1] * distance)
        p1 = (cur[0] + n1[0] * distance, cur[1] + n1[1] * distance)
        t = ((p1[0] - p0[0]) * d1[1] - (p1[1] - p0[1]) * d1[0]) / denom
        out.append((p0[0] + d0[0] * t, p0[1] + d0[1] * t))
    if abs(polygon_area(out)) <= abs(polygon_area(points)) + 1.0:
        warnings.append("挑檐 %.0f 在凹角处把轮廓算坏了，这一块按没有挑檐处理" % distance)
        return list(points), warnings
    return out, warnings


def _sub(a, b):
    return (a[0] - b[0], a[1] - b[1])


def _unit(v):
    n = math.hypot(v[0], v[1])
    return (v[0] / n, v[1] / n) if n > 1e-12 else (1.0, 0.0)


def _clip(poly, a, b, c):
    """保留 a*x + b*y + c <= 0 的部分（Sutherland–Hodgman，裁剪区是半平面，总是凸的）。"""
    if not poly:
        return []
    out = []
    for k, cur in enumerate(poly):
        prev = poly[k - 1]
        fc = a * cur[0] + b * cur[1] + c
        fp = a * prev[0] + b * prev[1] + c
        if fc <= EPS:
            if fp > EPS:
                out.append(_intersect(prev, cur, fp, fc))
            out.append(cur)
        elif fp <= EPS:
            out.append(_intersect(prev, cur, fp, fc))
    return out


def _intersect(p, q, fp, fq):
    t = fp / (fp - fq)
    return (p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t)


def _planes(edges, pitch_rad):
    """每条檐口边一张斜面：h(x, y) = A*x + B*y + C，从檐口（h=0）向内每米升 tan(pitch)。"""
    k = math.tan(pitch_rad)
    planes = []
    for edge in edges:
        d = _unit(_sub(edge["end"], edge["start"]))
        n = (-d[1], d[0])  # 逆时针轮廓的左法向指向内侧
        c = n[0] * edge["start"][0] + n[1] * edge["start"][1]
        planes.append({"a": k * n[0], "b": k * n[1], "c": -k * c, "edge": edge, "normal": n, "k": k})
    return planes


def _height(plane, p):
    return plane["a"] * p[0] + plane["b"] * p[1] + plane["c"]


def _is_eave_edge(edge, ridge_dir, form):
    """gable 时只有和屋脊大致平行的边起坡；hip 全部起坡；shed 由调用方单独挑。"""
    if form == "hip" or ridge_dir is None:
        return True
    d = _unit(_sub(edge["end"], edge["start"]))
    return abs(d[0] * ridge_dir[0] + d[1] * ridge_dir[1]) >= math.cos(math.radians(45.0))


def _reflex_constraints(edges, all_planes):
    """凹角把相邻两条边的斜面各限在自己一侧：凹角顶点处进入边 e、离开边 f，
    e 那张斜面只在 plane_e >= plane_f 的一侧有效，f 反过来（两者相等的那条线就是天沟）。

    只看「斜面在这里是正的」不够：边的无限延长线会穿过凹角伸到另一翼里，在那里斜面还是正的、而且很低，
    下包络就会被它拉到檐口高度，屋面在两翼交接处断成一道一两米高的崖（L 形、T 形、U 形都会）。
    返回 {边序号: [(a, b, c), ...]}，每项表示 a*x + b*y + c <= 0 才有效。
    """
    n = len(edges)
    out = {k: [] for k in range(n)}
    for k in range(n):
        a, b, c = edges[k - 1]["start"], edges[k]["start"], edges[k]["end"]
        if (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) >= -1e-6:
            continue
        e, f = (k - 1) % n, k
        pe, pf = all_planes[e], all_planes[f]
        out[e].append((pf["a"] - pe["a"], pf["b"] - pe["b"], pf["c"] - pe["c"]))
        out[f].append((pe["a"] - pf["a"], pe["b"] - pf["b"], pe["c"] - pf["c"]))
    return out


def _valid_halfplanes(plane, extra):
    """斜面「有效」的区域：自己是正的，再加凹角约束。都是 a*x + b*y + c <= 0 的半平面，交起来是凸的。"""
    return [(-plane["a"], -plane["b"], -plane["c"])] + list(extra)


def _clip_all(poly, halfplanes):
    for a, b, c in halfplanes:
        poly = _clip(poly, a, b, c)
        if len(poly) < 3:
            return []
    return poly


def _same_plane(p, q, tol=1e-6):
    return abs(p["a"] - q["a"]) <= tol and abs(p["b"] - q["b"]) <= tol and abs(p["c"] - q["c"]) <= max(tol, abs(p["c"]) * 1e-9 + 1e-3)


def _clip_unless_invalid(poly, pi, pj, valid_j, drop_inside=False):
    """斜面 j 有效的地方才要求 plane_i <= plane_j；j 无效的地方 i 不受它约束。

    j 有效区是若干半平面的交，补集拆成互不重叠的几块：第 1 个约束不满足；第 1 个满足、第 2 个不满足；……
    """
    out = []
    rest = poly
    for a, b, c in valid_j:
        outside = _clip(rest, -a, -b, -c)
        if len(outside) >= 3 and abs(polygon_area(outside)) >= MIN_AREA:
            out.append(outside)
        rest = _clip(rest, a, b, c)
        if len(rest) < 3:
            return out
    if drop_inside:
        return out
    inside = _clip(rest, pi["a"] - pj["a"], pi["b"] - pj["b"], pi["c"] - pj["c"])
    if len(inside) >= 3 and abs(polygon_area(inside)) >= MIN_AREA:
        out.append(inside)
    return out


def _clip_active(poly, pi, pj):
    """按「斜面 j 在这里是否有效」条件裁剪。

    j 的斜面在它自己的外侧是负的，这时 j 根本不参与比较（凹角处就是这样：点在 j 的外侧，
    屋面由别的边决定）。所以 poly 要分成两块：plane_j < 0 的部分原样保留，
    plane_j >= 0 的部分才按 plane_i <= plane_j 裁。
    """
    out = []
    pos = _clip(poly, -pj["a"], -pj["b"], -pj["c"])
    if len(pos) >= 3:
        pos = _clip(pos, pi["a"] - pj["a"], pi["b"] - pj["b"], pi["c"] - pj["c"])
        if len(pos) >= 3 and abs(polygon_area(pos)) >= MIN_AREA:
            out.append(pos)
    neg = _clip(poly, pj["a"], pj["b"], pj["c"])
    if len(neg) >= 3 and abs(polygon_area(neg)) >= MIN_AREA:
        out.append(neg)
    return out


def is_convex(points):
    """逆时针轮廓是否凸。凹角处斜面会在轮廓内部变成负值，下包络就不再是屋面。"""
    n = len(points)
    for k in range(n):
        a, b, c = points[k - 1], points[k], points[(k + 1) % n]
        if (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < -1e-6:
            return False
    return True


def roof_faces(outline, form="hip", pitch=30.0, ridge=None, overhang=0.0):
    """返回 (结果, 警告)。结果是 dict：outline / faces / creases / gables / ridge / area_m2。

    z 相对层顶：外墙线处屋面 z=0；有挑檐时檐口外沿 z = -overhang×tan(坡度)。
    """
    warnings = []
    ring = clean_ring(outline)
    if len(ring) < 3:
        raise ValueError("檐口轮廓至少要有 3 个点")
    base = list(ring)  # 外墙线；山墙立在这上面，不立在挑檐外沿
    if overhang > 0:
        ring, warn = offset_ring(ring, overhang)
        warnings.extend(warn)
    # 挑檐出去的那一段是往下走的：外墙线处屋面 = 层顶（z=0），檐口外沿低 overhang×tan(坡度)。
    # 反过来让挑檐外沿 = 层顶的话，外墙顶和屋面板之间会空出一条缝（30° 挑 600 时约 350）
    drop = overhang * math.tan(math.radians(pitch)) if overhang > 0 and len(ring) == len(base) and ring != base else 0.0

    ridge_dir = None
    ridge_pts = None
    if ridge and len(ridge) >= 2:
        r0, r1 = _pt(ridge[0]), _pt(ridge[1])
        if math.dist(r0, r1) > 1.0:
            ridge_dir = _unit(_sub(r1, r0))
            ridge_pts = (r0, r1)

    edges = []
    for k in range(len(ring)):
        edges.append({"index": k, "start": ring[k], "end": ring[(k + 1) % len(ring)]})

    if form == "shed":
        if ridge_pts:
            far = max(edges, key=lambda e: _dist_to_line(_mid(e), ridge_pts[0], ridge_dir))
            sloping = [far]
        else:
            sloping = [max(edges, key=lambda e: math.dist(e["start"], e["end"]))]
    else:
        sloping = [e for e in edges if _is_eave_edge(e, ridge_dir, form)]
    if form in ("gable", "shed") and not is_convex(ring):
        # 一条屋脊盖不住 L / T / U 形：垂直于屋脊的那一翼只有两个短端起坡，坡面会一直升到和另一翼相交，
        # 交接处断成一道几米高的崖。这类平面要按翼分成几块屋顶、各画各的脊（或者改用四坡）
        warnings.append(
            "%s 只支持没有凹角的轮廓：这块轮廓有凹角（L / T / U 形），一条屋脊盖不住，屋面会在两翼交接处断开。"
            "请按翼把它分成几块屋顶、各画一条屋脊，或改用四坡。" % ("双坡" if form == "gable" else "单坡")
        )
    if not sloping:
        raise ValueError("没有一条边起坡，检查一下屋脊方向和形式")
    if form == "shed" and len(sloping) == 1:
        # 单坡：整块轮廓就是这一张斜面的投影，高出轮廓的部分被檐口切断
        planes = _planes(sloping, math.radians(pitch))
        face = list(ring)
        polys = [{"polygon": face, "plane": 0}]
        creases = []
        hfun = lambda p: max(0.0, _height(planes[0], p))  # noqa: E731
        gable_idx = [e["index"] for e in edges if e is not sloping[0]]
        gables = _gable_walls(base, gable_idx, hfun, creases, drop)
        ridge_out = None
        top = max(_height(planes[0], p) for p in ring)
        high = [p for p in ring if _height(planes[0], p) >= top - 1.0]
        if len(high) >= 2:
            ridge_out = [[high[0][0], high[0][1], top], [high[-1][0], high[-1][1], top]]
        return _assemble(ring, polys, planes, creases, gables, ridge_out, warnings, drop)

    planes = _planes(sloping, math.radians(pitch))
    # 凹角约束按全部边算（gable 的山墙边不起坡，但它在凹角处同样把相邻坡面挡在自己一侧）
    all_planes = _planes(edges, math.radians(pitch))
    reflex = _reflex_constraints(edges, all_planes)
    valid = [_valid_halfplanes(plane, reflex[plane["edge"]["index"]]) for plane in planes]
    polys = []
    for i, plane in enumerate(planes):
        first = _clip_all(list(ring), valid[i])
        pieces = [first] if first else []
        for j, other in enumerate(planes):
            if i == j or not pieces:
                continue
            nxt = []
            for poly in pieces:
                if j < i and _same_plane(plane, other):
                    # 共线的两条边（T 形横条下沿被竖条断开成左右两段）是同一张斜面：两个波前在梯井 / 凹口上方汇合后，
                    # 两边都会认领汇合后的那片区域，坡面重叠、面积算两遍。同一张面只让编号小的那条边认领
                    nxt.extend(_clip_unless_invalid(poly, plane, other, valid[j], drop_inside=True))
                else:
                    nxt.extend(_clip_unless_invalid(poly, plane, other, valid[j]))
            pieces = nxt
        for poly in pieces:
            if len(poly) >= 3 and abs(polygon_area(poly)) >= MIN_AREA:
                polys.append({"polygon": poly, "plane": i})

    polys = _merge_coplanar(polys, planes)
    if not polys:
        raise ValueError("算不出坡面：检查檐口轮廓是否自交、坡度和屋脊是否合理")
    covered = sum(abs(polygon_area(p["polygon"])) for p in polys)
    total = abs(polygon_area(ring))
    if covered < total * 0.99:
        warnings.append("坡面只覆盖了轮廓的 %.0f%%，轮廓可能自交或屋脊不合理，请核对。" % (covered / total * 100 if total else 0))

    creases = _creases(polys, planes)
    gables = []
    if form == "gable":
        sloping_idx = {e["index"] for e in sloping}

        def hfun(p):
            best = None
            for plane, halfplanes in zip(planes, valid):
                if all(a * p[0] + b * p[1] + c <= 1e-6 * max(1.0, abs(c)) + 1e-6 for a, b, c in halfplanes):
                    h = _height(plane, p)
                    best = h if best is None else min(best, h)
            return max(0.0, best or 0.0)

        gables = _gable_walls(base, [e["index"] for e in edges if e["index"] not in sloping_idx], hfun, creases, drop)
    ridge_out = _extend_ridge(_top_line(polys, planes), creases)
    return _assemble(ring, polys, planes, creases, gables, ridge_out, warnings, drop)


def _merge_coplanar(polys, planes, tol=1.0):
    """同一张斜面被裁成的相邻碎块拼回一块（共用一整条边才拼），SketchUp 里少很多接缝，折线也只剩真的折线。"""
    items = [dict(p) for p in polys]
    changed = True
    while changed:
        changed = False
        for i in range(len(items)):
            for j in range(i + 1, len(items)):
                pi, pj = planes[items[i]["plane"]], planes[items[j]["plane"]]
                if items[i]["plane"] != items[j]["plane"] and not _same_plane(pi, pj):
                    continue
                merged = _splice(items[i]["polygon"], items[j]["polygon"], tol)
                if merged is None:
                    continue
                items[i] = {"polygon": merged, "plane": min(items[i]["plane"], items[j]["plane"])}
                del items[j]
                changed = True
                break
            if changed:
                break
    return items


def _splice(p, q, tol):
    """p 的边 a→b 和 q 的边 b→a 重合时把两块沿这条边拼起来；只共一个点或只共一段时返回 None。"""
    p = _ccw(_dedupe(p, tol))
    q = _ccw(_dedupe(q, tol))
    for i in range(len(p)):
        a, b = p[i], p[(i + 1) % len(p)]
        for j in range(len(q)):
            c, d = q[j], q[(j + 1) % len(q)]
            if math.dist(a, d) <= tol and math.dist(b, c) <= tol:
                # p: ... a [b ...]  q: ... c(=b) d(=a) ...  → p 从 b 走到 a，再接 q 从 a(=d) 走到 b(=c)
                ring = [p[(i + 1 + k) % len(p)] for k in range(len(p))]  # b ... a
                ring += [q[(j + 2 + k) % len(q)] for k in range(len(q) - 2)]  # d 之后 ... c 之前
                ring = _drop_collinear(ring)
                if len(ring) < 3 or abs(polygon_area(ring)) < abs(polygon_area(p)) + abs(polygon_area(q)) - 1.0:
                    return None
                return ring
    return None


def _ccw(poly):
    return list(reversed(poly)) if polygon_area(poly) < 0 else list(poly)


def _drop_collinear(poly):
    out = list(poly)
    changed = True
    while changed and len(out) > 3:
        changed = False
        for k in range(len(out)):
            a, b, c = out[k - 1], out[k], out[(k + 1) % len(out)]
            cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
            if math.dist(a, b) <= 1.0 or abs(cross) <= 1e-3 * max(1.0, math.dist(a, c)) ** 2 * 1e-3 + 1e-6 * math.dist(a, c):
                out.pop(k)
                changed = True
                break
    return out


def _extend_ridge(ridge, creases, tol=1.0):
    """最高那条公共边可能被拼块断成几段（T 形横条的脊在竖条那儿被天沟切开）：把同高、共线、首尾相接的屋脊段接起来。"""
    if not ridge:
        return ridge
    a, b = (ridge[0][0], ridge[0][1]), (ridge[1][0], ridge[1][1])
    z = min(ridge[0][2], ridge[1][2])
    if abs(ridge[0][2] - ridge[1][2]) > tol or math.dist(a, b) <= tol:
        return ridge
    d = _unit(_sub(b, a))
    lo, hi = 0.0, math.dist(a, b)
    segs = []
    for c in creases:
        p, q = c["points"]
        if abs(p[2] - z) > tol or abs(q[2] - z) > tol:
            continue
        if _dist_to_line((p[0], p[1]), a, d) > tol or _dist_to_line((q[0], q[1]), a, d) > tol:
            continue
        tp = (p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]
        tq = (q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1]
        segs.append((min(tp, tq), max(tp, tq)))
    grown = True
    while grown:
        grown = False
        for s0, s1 in segs:
            if s0 <= hi + tol and s1 > hi + tol:
                hi, grown = s1, True
            if s1 >= lo - tol and s0 < lo - tol:
                lo, grown = s0, True
    return [[a[0] + d[0] * lo, a[1] + d[1] * lo, ridge[0][2]], [a[0] + d[0] * hi, a[1] + d[1] * hi, ridge[1][2]]]


def _mid(edge):
    return ((edge["start"][0] + edge["end"][0]) / 2.0, (edge["start"][1] + edge["end"][1]) / 2.0)


def _centroid2(poly):
    return (sum(p[0] for p in poly) / len(poly), sum(p[1] for p in poly) / len(poly))


def _step_towards(p, q, dist):
    d = _sub(q, p)
    n = math.hypot(d[0], d[1])
    if n < 1e-9:
        return p
    return (p[0] + d[0] / n * dist, p[1] + d[1] / n * dist)


def _dist_to_line(p, a, d):
    return abs((p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0])


def _top_line(polys, planes):
    """屋脊：所有坡面里最高的那条公共边。"""
    best = None
    for k, one in enumerate(polys):
        for other in polys[k + 1:]:
            if one["plane"] == other["plane"]:
                continue
            plane = planes[one["plane"]]
            if _same_plane(plane, planes[other["plane"]]):
                continue
            for a, b in _shared_segments(one["polygon"], other["polygon"]):
                za, zb = _height(plane, a), _height(plane, b)
                # 按两端里较低的那个排：真正的屋脊两端都在最高处，斜脊一端在檐口
                z = min(za, zb)
                if best is None or z > best[0] + 1e-6 or (abs(z - best[0]) <= 1e-6 and math.dist(a, b) > math.dist(*best[1])):
                    best = (z, (a, b), (za, zb))
    if not best:
        return None
    _z, (a, b), (za, zb) = best
    return [[a[0], a[1], za], [b[0], b[1], zb]]


def _shared_segments(p, q, tol=1.0):
    """两个多边形共线重叠的边段（拼块之后两块面常常只共一条边的一部分）。零长度的不算。"""
    out = []
    for i in range(len(p)):
        a, b = p[i - 1], p[i]
        lab = math.dist(a, b)
        if lab <= tol:
            continue
        d = ((b[0] - a[0]) / lab, (b[1] - a[1]) / lab)
        for j in range(len(q)):
            c, e = q[j - 1], q[j]
            if math.dist(c, e) <= tol:
                continue
            if _dist_to_line(c, a, d) > tol or _dist_to_line(e, a, d) > tol:
                continue
            tc = (c[0] - a[0]) * d[0] + (c[1] - a[1]) * d[1]
            te = (e[0] - a[0]) * d[0] + (e[1] - a[1]) * d[1]
            lo, hi = max(0.0, min(tc, te)), min(lab, max(tc, te))
            if hi - lo > tol:
                out.append(((a[0] + d[0] * lo, a[1] + d[1] * lo), (a[0] + d[0] * hi, a[1] + d[1] * hi)))
    return out


def _shared_segment(p, q, tol=1.0):
    """两个多边形的公共边（端点相同或几乎相同）。零长度的不算。"""
    for i in range(len(p)):
        a, b = p[i - 1], p[i]
        if math.dist(a, b) <= tol:
            continue
        for j in range(len(q)):
            c, d = q[j - 1], q[j]
            if math.dist(c, d) <= tol:
                continue
            if (math.dist(a, d) <= tol and math.dist(b, c) <= tol) or (math.dist(a, c) <= tol and math.dist(b, d) <= tol):
                return (a, b)
    return None


def _creases(polys, planes):
    """坡面之间的公共边：凸折线（屋脊 / 斜脊）还是凹折线（天沟）。

    下包络里凸折线两侧都是「自己最低」；天沟是凹角约束切出来的：在 A 面里取一点，B 的斜面延长过来比 A 还低，
    只是 B 在那里无效（被凹角挡住）。所以在 A 侧取点比 B 的高度，低于 A 就是天沟；否则两端等高是屋脊、不等高是斜脊。
    取点沿公共边的法向往 A 那侧偏一点，不往形心偏（形心方向在长条坡面上会跨到别的面去）。
    """
    out = []
    for k, one in enumerate(polys):
        for other in polys[k + 1:]:
            if one["plane"] == other["plane"]:
                continue
            pa, pb = planes[one["plane"]], planes[other["plane"]]
            if _same_plane(pa, pb):
                continue
            for a, b in _shared_segments(one["polygon"], other["polygon"]):
                out.append(_crease(a, b, one, pa, pb))
    return out


def _crease(a, b, one, pa, pb):
    if True:
        if True:
            mid = ((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0)
            d = _unit(_sub(b, a))
            nrm = (-d[1], d[0])
            probe = None
            for sign in (1.0, -1.0):
                q = (mid[0] + nrm[0] * 20.0 * sign, mid[1] + nrm[1] * 20.0 * sign)
                if point_in_polygon(q, one["polygon"]):
                    probe = q
                    break
            za, zb = _height(pa, a), _height(pa, b)
            if probe is not None and _height(pb, probe) < _height(pa, probe) - 0.5:
                kind = "valley"
            elif abs(za - zb) <= 1.0:
                kind = "ridge"
            else:
                kind = "hip"
            return {"kind": kind, "points": [[a[0], a[1], za], [b[0], b[1], zb]]}

def _gable_walls(base, indices, hfun, creases, drop=0.0, tol=1.0):
    """山墙：不起坡的那几条外墙线，从层顶（z=0）一直补到屋面底下。每条边一块竖直多边形。

    屋面沿这条边是分段线性的，折点就是折线（屋脊 / 斜脊）和这条边的交点，所以只在那几个点取高度，不用采样。
    高度为 0 的端点只出一个点（三角形山墙），不能出两个重合点 —— SketchUp 的 add_face 碰到重合点直接报错，
    整块屋顶都会被 attempt 回滚掉。
    """
    out = []
    n = len(base)
    for k in indices:
        a, b = base[k], base[(k + 1) % n]
        length = math.dist(a, b)
        if length < tol:
            continue
        d = _unit(_sub(b, a))
        ts = {0.0, length}
        for c in creases:
            p, q = (c["points"][0][0], c["points"][0][1]), (c["points"][1][0], c["points"][1][1])
            t = _segment_param(a, d, length, p, q, tol)
            if t is not None:
                ts.add(t)
        top = []
        for t in sorted(ts):
            p = (a[0] + d[0] * t, a[1] + d[1] * t)
            top.append((p, hfun(p) - drop))
        if all(h <= tol for _p, h in top):
            continue
        poly = [[a[0], a[1], 0.0], [b[0], b[1], 0.0]]
        for p, h in reversed(top):
            if h <= tol and (math.dist(p, b) <= tol or math.dist(p, a) <= tol):
                continue  # 端点高度为 0：和底边那个点重合，不重复出
            poly.append([p[0], p[1], max(0.0, h)])
        poly = _dedupe3(poly, tol)
        if len(poly) >= 3:
            out.append({"polygon": poly, "edge": k})
    return out


def _segment_param(a, d, length, p, q, tol):
    """线段 pq 和外墙线（a 起、方向 d、长 length）的交点在墙线上的位置；不相交返回 None。"""
    e = _sub(q, p)
    denom = d[0] * e[1] - d[1] * e[0]
    if abs(denom) < 1e-12:
        return None
    w = _sub(p, a)
    t = (w[0] * e[1] - w[1] * e[0]) / denom
    s = (w[0] * d[1] - w[1] * d[0]) / denom
    seg = math.hypot(e[0], e[1])
    if -tol <= t <= length + tol and -tol / max(seg, 1e-9) <= s <= 1 + tol / max(seg, 1e-9):
        return min(max(t, 0.0), length)
    return None


def _dedupe3(poly, tol=1.0):
    out = []
    for p in poly:
        if not out or math.dist(p, out[-1]) > tol:
            out.append(p)
    while len(out) > 1 and math.dist(out[0], out[-1]) <= tol:
        out.pop()
    return out

def _surface_height(p, polys, planes, single_plane=None):
    if single_plane is not None:
        return max(0.0, _height(single_plane, p))
    best = 0.0
    for face in polys:
        if point_in_polygon(p, face["polygon"]):
            best = max(best, _height(planes[face["plane"]], p))
    return best


def _dedupe(poly, tol=1.0):
    """去掉裁剪产生的重复点（相邻两点重合会让 SketchUp 建面失败）。"""
    out = []
    for p in poly:
        if not out or math.dist(p, out[-1]) > tol:
            out.append(p)
    while len(out) > 1 and math.dist(out[0], out[-1]) <= tol:
        out.pop()
    return out


def _assemble(ring, polys, planes, creases, gables, ridge_out, warnings, drop=0.0):
    faces = []
    for face in polys:
        plane = planes[face["plane"]]
        poly = _dedupe(face["polygon"])
        if len(poly) < 3 or abs(polygon_area(poly)) < MIN_AREA:
            continue
        if polygon_area(poly) < 0:
            poly = list(reversed(poly))
        faces.append(
            {
                "polygon": [[p[0], p[1], _height(plane, p) - drop] for p in poly],
                "eave_edge": [list(plane["edge"]["start"]), list(plane["edge"]["end"])],
            }
        )
    eave = [[p[0], p[1], -drop] for p in ring]
    if drop:
        for c in creases:
            c["points"] = [[p[0], p[1], p[2] - drop] for p in c["points"]]
        if ridge_out:
            ridge_out = [[p[0], p[1], p[2] - drop] for p in ridge_out]
    return (
        {
            "outline": eave,
            "faces": faces,
            "creases": creases,
            "gables": gables,
            "ridge": ridge_out,
            "area_m2": round(sum(abs(polygon_area([(p[0], p[1]) for p in f["polygon"]])) for f in faces) / 1e6, 2),
        },
        warnings,
    )


def surface_height(p, result):
    """屋面在 (x, y) 处的高度（相对檐口）；不在屋面上返回 None。用于核对。"""
    for face in result["faces"]:
        poly = [(v[0], v[1]) for v in face["polygon"]]
        if point_in_polygon(p, poly):
            pts = face["polygon"]
            # 平面上取三点定高度
            a, b, c = pts[0], pts[1], pts[2]
            v1 = (b[0] - a[0], b[1] - a[1], b[2] - a[2])
            v2 = (c[0] - a[0], c[1] - a[1], c[2] - a[2])
            nx = v1[1] * v2[2] - v1[2] * v2[1]
            ny = v1[2] * v2[0] - v1[0] * v2[2]
            nz = v1[0] * v2[1] - v1[1] * v2[0]
            if abs(nz) < 1e-9:
                return a[2]
            return a[2] - (nx * (p[0] - a[0]) + ny * (p[1] - a[1])) / nz
    return None
