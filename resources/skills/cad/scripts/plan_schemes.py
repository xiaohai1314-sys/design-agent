#!/usr/bin/env python3
"""多方案自动生成与评估：按同一任务书生成候选方案，先检查硬约束，再按指标排序并说明取舍与淘汰原因。

用法：
  python plan_schemes.py --brief 任务书.json --base-plan 基准.plan.json [--out-dir .design-agent/plans/schemes]
  python plan_schemes.py --brief 任务书.json --out report.json

任务书 schema 为 design-agent/scheme-brief@1：
  {
    "name": "三房两厅",
    "constraints": {
      "min_area_m2": 80, "max_area_m2": 110,
      "required_functions": ["客厅", "卧室", "厨房", "卫生间"],
      "min_rooms": 4, "target_rooms": 5, "target_area_m2": 95,
      "storey_height_mm": 2800, "budget_max": 180000
    },
    "objectives": {"area_fit": 0.4, "cost": 0.3, "function_match": 0.2, "room_count": 0.1},
    "variants": [
      {"id": "A", "name": "标准三房", "overrides": {"room_functions": {"R1": "客厅"}}},
      {"id": "B", "name": "压缩版", "overrides": {"drop_rooms": ["R4"]}}
    ],
    "candidates": [{"id": "C", "name": "既有方案", "plan": "既有.plan.json"}],
    "prices": "单价表.json"
  }

variants 会基于 base-plan 复制并应用 overrides 自动生成候选平面（输出到 --out-dir）；
candidates 可直接引用已有 plan.json。结果 schema 为 design-agent/scheme-evaluation@1。
"""
import argparse
import copy
import json
import re
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import plan_pricing as pricing  # noqa: E402
import plan_quantity as pq  # noqa: E402

SCHEMA = "design-agent/scheme-evaluation@1"
BRIEF_SCHEMA = "design-agent/scheme-brief@1"

FUNCTION_SYNONYMS = {
    "客厅": ("客厅", "起居室", "起居", "客餐厅"),
    "餐厅": ("餐厅", "客餐厅"),
    "卧室": ("卧室", "主卧", "次卧", "儿童房", "老人房", "房间"),
    "主卧": ("主卧", "主人房"),
    "厨房": ("厨房", "厨"),
    "卫生间": ("卫生间", "卫", "主卫", "客卫", "浴室", "厕所"),
    "阳台": ("阳台", "生活阳台", "景观阳台"),
    "书房": ("书房", "工作室"),
    "玄关": ("玄关", "门厅", "入户"),
    "储物": ("储物", "衣帽间", "储藏", "杂物"),
}


def _load_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def _safe_id(value, fallback):
    text = re.sub(r"[^0-9A-Za-z_\-一-鿿]+", "_", str(value or "")).strip("_")
    return text or fallback


def _room_tokens(room):
    # 方案变体显式指定 function 时以 function 为准（覆盖房间原名，便于按功能选型）
    if room.get("function"):
        return str(room["function"])
    bits = [room.get("name"), room.get("type"), room.get("label")]
    return " ".join(str(bit) for bit in bits if bit)


def _has_function(rooms, required):
    required = str(required or "").strip()
    if not required:
        return True
    synonyms = FUNCTION_SYNONYMS.get(required, (required,))
    for room in rooms:
        tokens = _room_tokens(room)
        if any(word and word in tokens for word in synonyms):
            return True
    return False


def _apply_overrides(plan, overrides):
    """把任务书里的方案差异应用到基准平面副本。"""
    next_plan = copy.deepcopy(plan)
    overrides = overrides or {}
    height = overrides.get("storey_height_mm")
    if isinstance(height, (int, float)) and height > 0:
        next_plan.setdefault("storey", {})
        next_plan["storey"]["height"] = int(round(height))
        next_plan["storey"]["height_source"] = "user"
        next_plan["storey"]["height_status"] = "confirmed"
    drop = {str(item) for item in (overrides.get("drop_rooms") or [])}
    if drop:
        next_plan["rooms"] = [
            room for room in next_plan.get("rooms", [])
            if str(room.get("id")) not in drop and str(room.get("name")) not in drop
        ]
    name_map = overrides.get("room_names") or {}
    function_map = overrides.get("room_functions") or {}
    for room in next_plan.get("rooms", []):
        rid, rname = str(room.get("id")), str(room.get("name"))
        if rid in name_map:
            room["name"] = str(name_map[rid])
        elif rname in name_map:
            room["name"] = str(name_map[rname])
        if rid in function_map:
            room["function"] = str(function_map[rid])
        elif rname in function_map:
            room["function"] = str(function_map[rname])
    # 允许直接追加房间（按任务书补充功能时用）
    for extra in overrides.get("add_rooms") or []:
        if isinstance(extra, dict) and extra.get("name") and isinstance(extra.get("polygon"), list):
            next_plan.setdefault("rooms", []).append(copy.deepcopy(extra))
    return next_plan


def _score_area(area, constraints):
    lo = constraints.get("min_area_m2")
    hi = constraints.get("max_area_m2")
    target = constraints.get("target_area_m2")
    if target is None and isinstance(lo, (int, float)) and isinstance(hi, (int, float)):
        target = (float(lo) + float(hi)) / 2.0
    if target is None or not target:
        return 100.0
    deviation = abs(float(area) - float(target)) / float(target)
    return max(0.0, min(100.0, 100.0 - deviation * 100.0))


def _score_rooms(count, constraints):
    target = constraints.get("target_rooms")
    minimum = constraints.get("min_rooms")
    if target:
        return max(0.0, min(100.0, 100.0 - abs(float(count) - float(target)) / float(target) * 100.0))
    if minimum:
        return 100.0 if float(count) >= float(minimum) else max(0.0, float(count) / float(minimum) * 100.0)
    return 100.0


def _evaluate_candidate(candidate_id, name, plan, brief, prices, cost_bounds=None):
    constraints = brief.get("constraints") or {}
    objectives = brief.get("objectives") or {}
    result = pq.compute(plan)
    quantities = result.get("quantities") or {}
    rooms = plan.get("rooms") or []
    area = float(quantities.get("floor_area_all") or 0.0)
    room_count = len(rooms)
    required = constraints.get("required_functions") or []
    matched = [item for item in required if _has_function(rooms, item)]
    missing_functions = [item for item in required if item not in matched]

    quote = None
    cost = None
    quote_complete = None
    if prices:
        quote = pq.price(result, prices)
        quote_complete = bool(quote.get("complete"))
        cost = quote.get("total") if quote_complete else None

    checks = []
    reasons = []

    def add_check(key, passed, detail):
        checks.append({"key": key, "passed": bool(passed), "detail": detail})
        if not passed:
            reasons.append(detail)

    lo = constraints.get("min_area_m2")
    hi = constraints.get("max_area_m2")
    if isinstance(lo, (int, float)):
        add_check("min_area", area + 1e-9 >= float(lo), f"面积 {area:.2f}㎡ 低于下限 {float(lo):.2f}㎡")
    if isinstance(hi, (int, float)):
        add_check("max_area", area <= float(hi) + 1e-9, f"面积 {area:.2f}㎡ 超过上限 {float(hi):.2f}㎡")
    if constraints.get("min_rooms") is not None:
        add_check(
            "min_rooms", room_count >= int(constraints["min_rooms"]),
            f"房间数 {room_count} 少于要求 {int(constraints['min_rooms'])} 间",
        )
    if required:
        add_check(
            "required_functions", not missing_functions,
            "缺少必需功能：" + "、".join(missing_functions),
        )
    if constraints.get("storey_height_mm") is not None:
        height = (plan.get("storey") or {}).get("height")
        ok = isinstance(height, (int, float)) and abs(float(height) - float(constraints["storey_height_mm"])) <= 0.5
        add_check(
            "storey_height", ok,
            f"层高 {height}mm 与任务书要求 {constraints['storey_height_mm']}mm 不一致",
        )
    budget_max = constraints.get("budget_max")
    if budget_max is not None:
        if not prices:
            add_check("budget", False, "任务书要求预算上限，但未提供单价表，无法验证是否满足预算")
        elif not quote_complete:
            add_check("budget", False, "报价不完整（缺项/待补单价），不能判定满足预算上限")
        else:
            add_check(
                "budget", float(cost) <= float(budget_max) + 1e-9,
                f"报价 {float(cost):,.2f} 超过预算上限 {float(budget_max):,.2f}",
            )

    passed = all(check["passed"] for check in checks)
    metrics = {}
    function_score = 100.0 if not required else len(matched) / len(required) * 100.0
    metrics["function_match"] = round(function_score, 2)
    metrics["area_fit"] = round(_score_area(area, constraints), 2)
    metrics["room_count"] = round(_score_rooms(room_count, constraints), 2)
    if cost is not None:
        budget_max = constraints.get("budget_max")
        if isinstance(budget_max, (int, float)) and budget_max > 0:
            metrics["cost"] = round(max(0.0, min(100.0, 100.0 * (1.0 - float(cost) / float(budget_max)))), 2)
        elif cost_bounds:
            low, high = cost_bounds
            if high - low <= 1e-9:
                metrics["cost"] = 100.0
            else:
                metrics["cost"] = round(100.0 * (high - float(cost)) / (high - low), 2)
        else:
            metrics["cost"] = 100.0
    elif budget_max is not None:
        # 报价不完整时不伪造成本得分，按 0 计但硬约束已淘汰
        metrics["cost"] = 0.0

    weights = {}
    for key in ("area_fit", "cost", "function_match", "room_count"):
        value = objectives.get(key)
        if isinstance(value, (int, float)) and value > 0:
            weights[key] = float(value)
    if not weights:
        weights = {key: 1.0 for key in metrics}
    # 只保留实际可计算的指标，避免缺失成本时被 0 分拖累后又显示为完整评分
    usable = {key: weight for key, weight in weights.items() if key in metrics and (key != "cost" or cost is not None)}
    if usable:
        total_weight = sum(usable.values())
        score = sum(metrics[key] * weight for key, weight in usable.items()) / total_weight
    else:
        score = 0.0

    return {
        "id": candidate_id,
        "name": name,
        "area_m2": round(area, 2),
        "room_count": room_count,
        "rooms": [room.get("name") for room in rooms],
        "functions": sorted({str(room.get("function")) for room in rooms if room.get("function")}),
        "missing_functions": missing_functions,
        "cost": cost,
        "quote_complete": quote_complete,
        "cost_currency": (quote or {}).get("currency") if quote else None,
        "hard_constraints": checks,
        "passed": passed,
        "eliminated_reasons": reasons,
        "metrics": metrics,
        "score": round(score, 2),
        "quote_missing": (quote or {}).get("missing") or [],
        "quote_unpriced": ((quote or {}).get("coverage") or {}).get("unpriced") or [],
    }


def _tradeoffs(candidate, baseline):
    if baseline is None or candidate["id"] == baseline["id"]:
        return ["基准方案"]
    notes = []
    area_delta = candidate["area_m2"] - baseline["area_m2"]
    if abs(area_delta) > 0.005:
        notes.append(f"面积{'增加' if area_delta > 0 else '减少'} {abs(area_delta):.2f}㎡")
    room_delta = candidate["room_count"] - baseline["room_count"]
    if room_delta:
        notes.append(f"房间数{'增加' if room_delta > 0 else '减少'} {abs(room_delta)} 间")
    if candidate.get("cost") is not None and baseline.get("cost") is not None:
        cost_delta = candidate["cost"] - baseline["cost"]
        if abs(cost_delta) > 0.005:
            notes.append(f"报价{'增加' if cost_delta > 0 else '节省'} {abs(cost_delta):,.2f}")
    if candidate.get("missing_functions"):
        notes.append("缺少功能：" + "、".join(candidate["missing_functions"]))
    if not notes:
        notes.append("指标与基准方案接近")
    return notes


def evaluate(brief, base_plan=None, brief_dir=None, prices=None, out_dir=None, write_variants=True):
    brief_dir = Path(brief_dir or Path.cwd())
    prices_path = prices if prices is not None else brief.get("prices")
    prices_data = None
    if isinstance(prices_path, dict):
        prices_data = prices_path
    elif prices_path:
        resolved = Path(prices_path)
        if not resolved.is_absolute():
            resolved = brief_dir / resolved
        prices_data = _load_json(resolved)

    candidates = []
    generated = []
    if base_plan is not None:
        for index, variant in enumerate(brief.get("variants") or []):
            vid = _safe_id(variant.get("id") or variant.get("name"), f"V{index + 1}")
            vname = str(variant.get("name") or vid)
            plan = _apply_overrides(base_plan, variant.get("overrides"))
            path = None
            if write_variants and out_dir:
                target_dir = Path(out_dir)
                target_dir.mkdir(parents=True, exist_ok=True)
                target = target_dir / f"{vid}.plan.json"
                target.write_text(json.dumps(plan, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                path = str(target.resolve())
                generated.append(path)
            candidates.append((vid, vname, plan, path))
    for index, item in enumerate(brief.get("candidates") or []):
        cid = _safe_id(item.get("id") or item.get("name"), f"C{index + 1}")
        cname = str(item.get("name") or cid)
        raw = item.get("plan")
        if not raw:
            continue
        plan_path = Path(raw)
        if not plan_path.is_absolute():
            plan_path = brief_dir / plan_path
        plan = _load_json(plan_path)
        candidates.append((cid, cname, plan, str(plan_path.resolve())))

    if not candidates:
        return {
            "schema": SCHEMA,
            "ok": False,
            "errors": ["任务书没有 variants，也没有 candidates 可评估；请提供基准平面与 variants，或直接提供候选方案路径"],
            "brief_name": brief.get("name"),
            "candidates": [],
            "ranking": [],
            "eliminated": [],
            "recommended": None,
        }

    # 先粗略计算成本范围，用于没有预算上限时的成本相对评分
    costs = []
    for _cid, _name, plan, _path in candidates:
        if prices_data:
            q = pq.price(pq.compute(plan), prices_data)
            if q.get("complete"):
                costs.append(float(q["total"]))
    cost_bounds = (min(costs), max(costs)) if costs else None

    evaluated = []
    for cid, cname, plan, path in candidates:
        entry = _evaluate_candidate(cid, cname, plan, brief, prices_data, cost_bounds)
        entry["plan"] = path
        evaluated.append(entry)

    eligible = [item for item in evaluated if item["passed"]]
    eliminated = [item for item in evaluated if not item["passed"]]
    eligible.sort(key=lambda item: (-item["score"], item["cost"] if item["cost"] is not None else float("inf"), item["id"]))
    eliminated.sort(key=lambda item: item["id"])
    baseline = eligible[0] if eligible else (evaluated[0] if evaluated else None)
    for item in evaluated:
        item["tradeoffs"] = _tradeoffs(item, baseline)
    ranking = [item["id"] for item in eligible]
    recommended = eligible[0]["id"] if eligible else None
    return {
        "schema": SCHEMA,
        "ok": True,
        "brief_name": brief.get("name"),
        "brief_schema": brief.get("schema") or BRIEF_SCHEMA,
        "generated": generated,
        "candidates": evaluated,
        "ranking": ranking,
        "eliminated": [
            {"id": item["id"], "name": item["name"], "reasons": item["eliminated_reasons"]}
            for item in eliminated
        ],
        "recommended": recommended,
        "summary": {
            "total": len(evaluated),
            "eligible": len(eligible),
            "eliminated": len(eliminated),
            "recommended_name": next((item["name"] for item in eligible if item["id"] == recommended), None),
        },
    }


def format_text(report):
    lines = ["# 多方案评估"]
    if report.get("ok") is False:
        return "\n".join(lines + ["- 无法评估：" + "；".join(report.get("errors") or [])])
    lines.append(
        f"- 任务书：{report.get('brief_name') or '未命名'}；候选 {report['summary']['total']} 个，"
        f"通过硬约束 {report['summary']['eligible']} 个，淘汰 {report['summary']['eliminated']} 个"
    )
    lines.append("")
    lines.append("## 硬约束检查与排序")
    for item in report.get("candidates") or []:
        if not item["passed"]:
            continue
        mark = "★" if item["id"] == report.get("recommended") else "-"
        cost = f"；报价 {item['cost']:,.2f}" if item.get("cost") is not None else ""
        lines.append(
            f"{mark} {item['id']} {item['name']}：得分 {item['score']}，面积 {item['area_m2']}㎡，"
            f"{item['room_count']} 间{cost}；取舍：{'；'.join(item['tradeoffs'])}"
        )
    if report.get("ranking"):
        lines.append(f"- 排序：{' > '.join(report['ranking'])}")
    eliminated = report.get("eliminated") or []
    if eliminated:
        lines.append("")
        lines.append("## 淘汰方案及原因")
        for item in eliminated:
            lines.append(f"- {item['id']} {item['name']}：{'；'.join(item['reasons'])}")
    if report.get("generated"):
        lines.append("")
        lines.append("## 自动生成的候选平面")
        for path in report["generated"]:
            lines.append(f"- {path}")
    if report.get("recommended"):
        rec = next((item for item in report["candidates"] if item["id"] == report["recommended"]), None)
        lines.append("")
        lines.append(f"## 推荐方案：{rec['id']} {rec['name']}（{rec['plan']}）")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description="多方案自动生成与评估")
    parser.add_argument("--brief", required=True, help="任务书 JSON（design-agent/scheme-brief@1）")
    parser.add_argument("--base-plan", help="基准 plan.json；提供后按任务书 variants 自动生成候选")
    parser.add_argument("--out-dir", help="自动生成候选平面的输出目录（默认 .design-agent/plans/schemes）")
    parser.add_argument("--prices", help="覆盖任务书里的单价表路径")
    parser.add_argument("--candidate", action="append", default=[], help="额外候选 plan.json 路径（可重复）")
    parser.add_argument("--out", help="输出评估报告 JSON")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    args = parser.parse_args()
    try:
        brief_path = Path(args.brief).resolve()
        brief = _load_json(brief_path)
        base_plan = _load_json(args.base_plan) if args.base_plan else None
        if args.candidate:
            brief.setdefault("candidates", [])
            for index, raw in enumerate(args.candidate):
                brief["candidates"].append({"id": f"C{len(brief['candidates']) + 1}", "name": f"候选{len(brief['candidates']) + 1}", "plan": raw})
        out_dir = args.out_dir
        if base_plan is not None and not out_dir:
            out_dir = str(Path.cwd() / ".design-agent" / "plans" / "schemes")
    except (OSError, ValueError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 2
    report = evaluate(brief, base_plan, brief_path.parent, args.prices, out_dir)
    if args.out:
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(format_text(report))
        if args.out:
            print(f"- 已写入 {Path(args.out).resolve()}")
    return 0 if report.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
