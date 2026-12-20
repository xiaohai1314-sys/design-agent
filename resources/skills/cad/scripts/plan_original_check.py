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


def _wall_length(wall):
    if not isinstance(wall, dict):
        return None
    start, end = wall.get("start"), wall.get("end")
    if isinstance(start, (list, tuple)) and isinstance(end, (list, tuple)) and len(start) >= 2 and len(end) >= 2:
        try:
            return math.hypot(float(end[0]) - float(start[0]), float(end[1]) - float(start[1]))
        except (TypeError, ValueError):
            return None
    length = wall.get("length")
    try:
        return None if length is None else float(length)
    except (TypeError, ValueError):
        return None


def _wall_geometry_relation(left, right, tolerance=1.0):
    """比较两段直墙位置、长度、厚度是否一致：返回 'forward'、'reverse' 或 None；弧墙不参与。"""
    if not isinstance(left, dict) or not isinstance(right, dict):
        return None
    if left.get("curve") or right.get("curve"):
        return None

    def close(a, b):
        return a is not None and b is not None and abs(float(a) - float(b)) <= tolerance

    def pt_close(p, q):
        return (
            isinstance(p, (list, tuple)) and isinstance(q, (list, tuple))
            and len(p) >= 2 and len(q) >= 2
            and close(p[0], q[0]) and close(p[1], q[1])
        )

    if not close(left.get("thickness"), right.get("thickness")):
        return None
    if pt_close(left.get("start"), right.get("start")) and pt_close(left.get("end"), right.get("end")):
        return "forward"
    if pt_close(left.get("start"), right.get("end")) and pt_close(left.get("end"), right.get("start")):
        return "reverse"
    return None


def _same_wall_geometry(left, right, tolerance=1.0):
    """两段直墙位置、长度、厚度一致（允许起止点反向），弧墙不参与原位重画配对。"""
    return _wall_geometry_relation(left, right, tolerance) is not None


def _match_wall_for_opening(expected_wall_id, candidate_wall_id, baseline, plan, tolerance=1.0):
    """返回 (matched_wall, relation)：relation 为 'forward' / 'reverse' 或 None。

    同编号墙若起止点原地反向返回 'reverse'，其余返回 'forward'；
    异编号墙仅在原墙已消失、候选墙为新编号且唯一与原墙直墙几何一致时配对。
    """
    expected_id = str(expected_wall_id)
    candidate_id = str(candidate_wall_id)
    baseline_walls = [w for w in baseline.get("walls") or [] if isinstance(w, dict)]
    plan_walls = [w for w in plan.get("walls") or [] if isinstance(w, dict)]
    old_matches = [w for w in baseline_walls if str(w.get("id")) == expected_id]
    if candidate_id == expected_id:
        new_matches = [w for w in plan_walls if str(w.get("id")) == candidate_id]
        if len(old_matches) == 1 and len(new_matches) == 1:
            rel = _wall_geometry_relation(old_matches[0], new_matches[0], tolerance)
            if rel == "reverse":
                return new_matches[0], "reverse"
        return (new_matches[0] if len(new_matches) == 1 else None), "forward"
    if len(old_matches) != 1:
        return None, None
    old_wall = old_matches[0]
    if old_wall.get("curve"):
        return None, None
    if any(str(w.get("id")) == expected_id for w in plan_walls):
        return None, None
    if any(str(w.get("id")) == candidate_id for w in baseline_walls):
        return None, None
    coincident = [
        (w, rel)
        for w in plan_walls
        for rel in (_wall_geometry_relation(old_wall, w, tolerance),)
        if rel is not None
    ]
    if len(coincident) == 1 and str(coincident[0][0].get("id")) == candidate_id:
        return coincident[0]
    return None, None


def _renumbered_wall_match(expected_wall_id, candidate_wall_id, baseline, plan, tolerance=1.0):
    """原墙编号已消失、当前平面唯一新墙与原墙几何完全一致时，允许跨编号配对洞口。

    只处理直墙原位重画；原墙仍在、候选墙不唯一、位置/厚度变化或编号在原图已存在时不配对，
    真实漏门、墙移位与门移位仍按缺失/异常拦截。
    """
    _, relation = _match_wall_for_opening(expected_wall_id, candidate_wall_id, baseline, plan, tolerance)
    return relation is not None


def _normalize_opening_for_wall(opening, expected_wall_id, matched_wall, relation):
    """把候选洞口换算到基线墙坐标系：反向绘制墙按 墙长 - offset - width 换算偏移量。"""
    compared = dict(opening)
    if expected_wall_id is not None:
        compared["wall"] = expected_wall_id
    if relation == "reverse":
        length = _wall_length(matched_wall)
        offset = opening.get("offset")
        width = opening.get("width")
        if length is not None and offset is not None and width is not None:
            try:
                compared["offset"] = length - float(offset) - float(width)
            except (TypeError, ValueError):
                pass
    return compared


def _opening_diff_fields(expected, compared, tolerance):
    """返回单个洞口与原图基线不一致的字段列表。"""
    return [
        key for key in ("type", "code", "wall", "offset", "width", "height", "sill")
        if (
            key in ("offset", "width", "height", "sill")
            and expected.get(key) is not None and compared.get(key) is not None
            and abs(float(expected.get(key)) - float(compared.get(key))) > tolerance
        )
        or (
            key in ("type", "code", "wall")
            and str(expected.get(key) or "").upper() != str(compared.get(key) or "").upper()
        )
    ]


def _opening_sort_key(opening):
    def num(value):
        try:
            return (0, float(value)) if value is not None else (1, 0.0)
        except (TypeError, ValueError):
            return (1, 0.0)

    return (
        str(opening.get("wall") or ""),
        str(opening.get("type") or ""),
        str(opening.get("code") or "").upper(),
        num(opening.get("offset")),
        num(opening.get("width")),
        num(opening.get("height")),
        num(opening.get("sill")),
        str(opening.get("id") or ""),
    )


def _build_wall_match_index(baseline, plan, tolerance=1.0):
    """预计算每面基线墙在当前平面可配对的墙映射，避免洞口两两核对时重复全表扫墙。

    返回 {expected_wall_id: {candidate_wall_id: (matched_wall, relation)}}。
    """
    baseline_walls = [w for w in baseline.get("walls") or [] if isinstance(w, dict)]
    plan_walls = [w for w in plan.get("walls") or [] if isinstance(w, dict)]
    base_by_id = {}
    for w in baseline_walls:
        base_by_id.setdefault(str(w.get("id")), []).append(w)
    plan_by_id = {}
    for w in plan_walls:
        plan_by_id.setdefault(str(w.get("id")), []).append(w)

    cell = max(10.0, float(tolerance) * 2.0)
    plan_buckets = {}
    for w in plan_walls:
        if w.get("curve"):
            continue
        start, end = w.get("start"), w.get("end")
        if not (isinstance(start, (list, tuple)) and isinstance(end, (list, tuple)) and len(start) >= 2 and len(end) >= 2):
            continue
        try:
            mx = (float(start[0]) + float(end[0])) * 0.5
            my = (float(start[1]) + float(end[1])) * 0.5
        except (TypeError, ValueError):
            continue
        key = (math.floor(mx / cell), math.floor(my / cell))
        plan_buckets.setdefault(key, []).append(w)

    cache = {}

    def lookup(expected_wall_id):
        expected_id = str(expected_wall_id)
        if expected_id in cache:
            return cache[expected_id]
        old_matches = base_by_id.get(expected_id) or []
        new_matches = plan_by_id.get(expected_id) or []
        mapping = {}
        if len(old_matches) == 1 and len(new_matches) == 1:
            rel = _wall_geometry_relation(old_matches[0], new_matches[0], tolerance)
            mapping[expected_id] = (new_matches[0], "reverse" if rel == "reverse" else "forward")
        else:
            mapping[expected_id] = (new_matches[0] if len(new_matches) == 1 else None, "forward")

        if not new_matches and len(old_matches) == 1 and not old_matches[0].get("curve"):
            old_wall = old_matches[0]
            start, end = old_wall.get("start"), old_wall.get("end")
            if isinstance(start, (list, tuple)) and isinstance(end, (list, tuple)) and len(start) >= 2 and len(end) >= 2:
                try:
                    bx = math.floor((float(start[0]) + float(end[0])) * 0.5 / cell)
                    by = math.floor((float(start[1]) + float(end[1])) * 0.5 / cell)
                except (TypeError, ValueError):
                    bx = by = None
                if bx is not None:
                    coincident = []
                    for dx in (-1, 0, 1):
                        for dy in (-1, 0, 1):
                            for w in plan_buckets.get((bx + dx, by + dy), ()):
                                rel = _wall_geometry_relation(old_wall, w, tolerance)
                                if rel is not None:
                                    coincident.append((w, rel))
                    if len(coincident) == 1:
                        cand_wall, rel = coincident[0]
                        cand_id = str(cand_wall.get("id"))
                        if cand_id not in base_by_id:
                            mapping[cand_id] = (cand_wall, rel)
        cache[expected_id] = mapping
        return mapping

    return lookup


def _match_openings_one_to_one(baseline_openings, plan_openings, baseline, plan, tolerance):
    """基线洞口与当前平面洞口做严格一对一最大配对（与列表顺序无关）。

    每个基线洞口与每个当前洞口最多参与一次配对：优先最大化配对数量，其次按
    同编号无变化 > 跨编号同几何（含原位重画/反向墙换算）> 同编号有改动 排序。
    返回 {baseline_index: (plan_index, match_kind, changed_fields)}。
    """
    nb = len(baseline_openings)
    np = len(plan_openings)
    if not nb or not np:
        return {}

    # 按规范键排序索引建图，确保等权并列时结果也不受输入列表顺序影响
    b_order = sorted(range(nb), key=lambda i: _opening_sort_key(baseline_openings[i]))
    p_order = sorted(range(np), key=lambda j: _opening_sort_key(plan_openings[j]))

    wall_lookup = _build_wall_match_index(baseline, plan)
    plan_by_id = {}
    plan_by_wall = {}
    for pi_pos, pi in enumerate(p_order):
        candidate = plan_openings[pi]
        cid = str(candidate.get("id") or "")
        if cid:
            plan_by_id.setdefault(cid, []).append(pi_pos)
        plan_by_wall.setdefault(str(candidate.get("wall")), []).append(pi_pos)

    # 仅对同编号或可匹配墙上的候选洞口建边；先保证最大基数(-10000)，再区分质量：同编号一致(-4) > 跨编号同几何(-3) > 同编号有改动(-2)
    b_edges = [[] for _ in range(nb)]
    p_deg = [0] * np
    for bi_pos, bi in enumerate(b_order):
        expected = baseline_openings[bi]
        expected_id = str(expected.get("id") or "")
        wall_map = wall_lookup(expected.get("wall"))
        cand_positions = set()
        if expected_id:
            cand_positions.update(plan_by_id.get(expected_id, ()))
        for target_wid in wall_map:
            cand_positions.update(plan_by_wall.get(target_wid, ()))
        for pi_pos in sorted(cand_positions):
            pi = p_order[pi_pos]
            candidate = plan_openings[pi]
            candidate_id = str(candidate.get("id") or "")
            matched_wall, relation = wall_map.get(str(candidate.get("wall")), (None, None))
            compared = (
                _normalize_opening_for_wall(candidate, expected.get("wall"), matched_wall, relation)
                if relation is not None
                else candidate
            )
            if expected_id and candidate_id == expected_id:
                changed = _opening_diff_fields(expected, compared, tolerance)
                if not changed:
                    b_edges[bi_pos].append((pi_pos, -10004, (bi, pi, "exact_id", ())))
                else:
                    b_edges[bi_pos].append((pi_pos, -10002, (bi, pi, "changed_id", tuple(changed))))
                p_deg[pi_pos] += 1
            elif relation is not None and _same_opening(expected, compared, tolerance):
                b_edges[bi_pos].append((pi_pos, -10003, (bi, pi, "geom", ())))
                p_deg[pi_pos] += 1

    # 孤立度为 1 的唯一配对边与其余分量无冲突，可直接锁定，仅对存在竞争的子图跑最小费用流
    matches = {}
    rem_b = []
    rem_p_set = set()
    for bi_pos in range(nb):
        edges = b_edges[bi_pos]
        if not edges:
            continue
        if len(edges) == 1 and p_deg[edges[0][0]] == 1:
            bi, pi, kind, changed = edges[0][2]
            matches[bi] = (pi, kind, list(changed))
        else:
            rem_b.append(bi_pos)
            for pi_pos, _cost, _meta in edges:
                rem_p_set.add(pi_pos)
    if not rem_b:
        return matches

    rem_p = sorted(rem_p_set)
    p_local = {pi_pos: idx for idx, pi_pos in enumerate(rem_p)}
    rnb, rnp = len(rem_b), len(rem_p)
    src = 0
    snk = rnb + rnp + 1
    total_nodes = snk + 1
    adj = [[] for _ in range(total_nodes)]

    def add_edge(u, v, cap, cost, meta=None):
        fwd = [v, cap, cost, len(adj[v]), meta]
        rev = [u, 0, -cost, len(adj[u]), None]
        adj[u].append(fwd)
        adj[v].append(rev)

    for lb_idx, bi_pos in enumerate(rem_b):
        add_edge(src, 1 + lb_idx, 1, 0)
        for pi_pos, cost, meta in b_edges[bi_pos]:
            add_edge(1 + lb_idx, 1 + rnb + p_local[pi_pos], 1, cost, meta)
    for lp_idx in range(rnp):
        add_edge(1 + rnb + lp_idx, snk, 1, 0)

    inf = 10**18
    while True:
        dist = [inf] * total_nodes
        parent = [None] * total_nodes
        in_queue = [False] * total_nodes
        dist[src] = 0
        queue = [src]
        in_queue[src] = True
        head = 0
        while head < len(queue):
            u = queue[head]
            head += 1
            in_queue[u] = False
            du = dist[u]
            for idx, edge in enumerate(adj[u]):
                v, cap, cost = edge[0], edge[1], edge[2]
                if cap > 0 and du + cost < dist[v]:
                    dist[v] = du + cost
                    parent[v] = (u, idx)
                    if not in_queue[v]:
                        queue.append(v)
                        in_queue[v] = True
        if dist[snk] >= 0:
            break
        cur = snk
        while cur != src:
            u, idx = parent[cur]
            edge = adj[u][idx]
            edge[1] -= 1
            adj[cur][edge[3]][1] += 1
            cur = u

    for lb_idx in range(rnb):
        for edge in adj[1 + lb_idx]:
            if edge[4] is not None and edge[1] == 0:
                bi, pi, kind, changed = edge[4]
                matches[bi] = (pi, kind, list(changed))
                break
    return matches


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
    matches = _match_openings_one_to_one(baseline_openings, plan_openings, baseline, plan, tolerance)
    used_plan_indices = set()

    for bi, expected in enumerate(baseline_openings):
        opening_id = str(expected.get("id"))
        match = matches.get(bi)
        if match is not None:
            pi, kind, changed = match
            used_plan_indices.add(pi)
            actual = plan_openings[pi]
            if kind == "changed_id":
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
                evidence.append({"floor": level, "opening_id": opening_id, "code": actual.get("code"), "wall": actual.get("wall"), "matched": False, "sources": ["plan", "original"]})
            else:
                evidence.append({"floor": level, "opening_id": actual.get("id"), "code": actual.get("code"), "wall": actual.get("wall"), "matched": True, "sources": ["plan", "original"]})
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

    for pi, opening in enumerate(plan_openings):
        if pi in used_plan_indices:
            continue
        opening_id = str(opening.get("id"))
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
