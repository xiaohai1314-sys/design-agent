#!/usr/bin/env python3
"""限额设计：按 plan.json 与单价表核对预算，超预算时给出材料/工艺替代项、节省金额与影响。

用法：
  python plan_budget.py --plan plan.json --prices 单价表.json --budget 180000
  python plan_budget.py --plan plan.json --prices 单价表.json --profile project.json
  python plan_budget.py --plan plan.json --prices 单价表.json --budget 180000 --alternatives 替代项.json

替代项文件 schema 为 design-agent/budget-alternatives@1：
  {"items": [{"id": "A1", "name": "木地板改强化复合", "code": "F01",
              "price": 160, "waste": 0.05, "impact": "脚感略降，耐磨满足家用"}]}
也可以把 alternatives 直接放进单价表 JSON 的 alternatives 字段。
报价不完整（缺项、无单价、零价）时状态为 incomplete，绝不宣称满足预算。
"""
import argparse
import json
import math
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import plan_pricing as pricing  # noqa: E402
import plan_quantity as pq  # noqa: E402

SCHEMA = "design-agent/budget-check@1"


def _load_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def _profile_budget(profile):
    if not isinstance(profile, dict):
        return None
    budget = profile.get("budget")
    if isinstance(budget, dict):
        value = budget.get("total")
        if isinstance(value, (int, float)):
            return float(value)
    return None


def _match_line_score(line, alt):
    """返回匹配得分：显式条件必须全部满足；替代项自身的展示 name 不参与匹配。"""
    applies = alt.get("applies_to") if isinstance(alt.get("applies_to"), dict) else {}
    code = applies.get("code") or alt.get("code") or alt.get("replaces_code")
    name = applies.get("name") or applies.get("name_match") or alt.get("name_match") or alt.get("replaces")
    basis = applies.get("basis") or alt.get("basis")
    if not any((code, name, basis)):
        return None
    if code and str(line.get("code") or "") != str(code):
        return None
    if basis and str(line.get("basis") or "") != str(basis):
        return None
    score = 1
    if code:
        score = 4
    if name:
        target = str(name)
        line_name = str(line.get("name") or "")
        if line_name == target:
            score = max(score, 3)
        elif target and target in line_name:
            score = max(score, 2)
        else:
            return None
    return score


def _match_line(line, alt):
    return _match_line_score(line, alt) is not None


def evaluate_alternatives(quote, alternatives):
    """计算每个替代项对匹配报价行的节省金额与影响；无法匹配的行给出原因。"""
    lines = quote.get("lines") or []
    evaluated = []
    for alt in alternatives or []:
        if not isinstance(alt, dict):
            continue
        price = alt.get("price")
        if isinstance(price, bool) or not isinstance(price, (int, float)) or not math.isfinite(float(price)) or price <= 0:
            evaluated.append({
                "id": alt.get("id"),
                "name": alt.get("name") or "未命名替代项",
                "applicable": False,
                "requires_confirmation": True,
                "reason": "零价替代需确认有效单价" if (not isinstance(price, bool) and price == 0) else "缺少有效单价",
            })
            continue
        if "waste" in alt and alt.get("waste") is not None:
            alt_waste = alt.get("waste")
            if isinstance(alt_waste, bool) or not isinstance(alt_waste, (int, float)) or not math.isfinite(float(alt_waste)) or float(alt_waste) < 0:
                evaluated.append({
                    "id": alt.get("id"),
                    "name": alt.get("name") or "未命名替代项",
                    "applicable": False,
                    "requires_confirmation": True,
                    "reason": f"替代项损耗率无效（{alt_waste}，不能为负数或非数值）",
                })
                continue
        matched = []
        for index, line in enumerate(lines):
            score = _match_line_score(line, alt)
            if score is not None:
                matched.append((score, index, line))
        if not matched:
            evaluated.append({
                "id": alt.get("id"),
                "name": alt.get("name") or "未命名替代项",
                "applicable": False,
                "reason": "当前报价中没有匹配的清单项",
            })
            continue
        best_score = max(item[0] for item in matched)
        best = [item for item in matched if item[0] == best_score]
        if len(best) > 1:
            evaluated.append({
                "id": alt.get("id"),
                "name": alt.get("name") or "未命名替代项",
                "applicable": False,
                "reason": "匹配到多个报价行，请用 code 指定唯一清单项",
                "candidates": [
                    {"line_index": index, "code": line.get("code"), "name": line.get("name")}
                    for _score, index, line in best
                ],
            })
            continue
        # 每个替代项只替换一个唯一匹配的清单项
        _score, line_index, line = best[0]
        waste = line.get("waste", 0) if alt.get("waste") is None else alt.get("waste")
        if isinstance(waste, bool) or not isinstance(waste, (int, float)) or not math.isfinite(float(waste)) or float(waste) < 0:
            evaluated.append({
                "id": alt.get("id"),
                "name": alt.get("name") or "未命名替代项",
                "applicable": False,
                "requires_confirmation": True,
                "reason": f"替代项损耗率无效（{waste}，不能为负数或非数值）",
            })
            continue
        new_amount = pricing.line_amount(line.get("qty", 0), waste, price)
        old_amount = float(line.get("amount") or 0)
        saving = pricing.amount_sum([old_amount, -new_amount])
        evaluated.append({
            "id": alt.get("id") or alt.get("code") or alt.get("name"),
            "name": alt.get("name") or "未命名替代项",
            "target": {
                "line_index": line_index,
                "code": line.get("code"),
                "name": line.get("name"),
                "spec": line.get("spec"),
                "qty": line.get("qty"),
                "unit": line.get("unit"),
                "old_price": line.get("price"),
                "old_amount": old_amount,
            },
            "price": price,
            "waste": waste,
            "new_amount": new_amount,
            "saving": saving,
            "impact": alt.get("impact") or alt.get("tradeoff") or "需确认材料/工艺影响",
            "applicable": True,
        })
    evaluated.sort(key=lambda item: (not item.get("applicable"), -float(item.get("saving") or 0)))
    return evaluated


def project_quote(quote, selections):
    """按最终清单重算直接费、费用与总价，避免逐项扣减节省额造成重复计算或忽略费率。"""
    lines = [dict(line) for line in quote.get("lines") or []]
    for item in selections:
        target = item.get("target") or {}
        index = target.get("line_index")
        if not isinstance(index, int) or index < 0 or index >= len(lines):
            continue
        line = lines[index]
        line["price"] = float(item.get("price") or 0)
        line["waste"] = float(item.get("waste") or 0)
        line["amount"] = pricing.line_amount(line.get("qty", 0), line["waste"], line["price"])
    subtotal = pricing.amount_sum(line.get("amount", 0) for line in lines)
    fees = []
    for fee in quote.get("fees") or []:
        fees.append({**fee, "amount": pricing.fee_amount(subtotal, float(fee.get("rate") or 0))})
    total = pricing.amount_sum([subtotal, *(fee.get("amount", 0) for fee in fees)])
    return {"lines": lines, "subtotal": subtotal, "fees": fees, "total": total}


def _incomplete_budget_report(budget, currency, message, missing, *, total=None, unpriced=None, quantities=None, quote=None, floors=None):
    report = {
        "schema": SCHEMA,
        "ok": False,
        "status": "incomplete",
        "satisfied": False,
        "complete": False,
        "budget": budget,
        "currency": currency,
        "total": total,
        "gap": None,
        "message": message,
        "missing": list(missing),
        "unpriced": list(unpriced or []),
        "alternatives": [],
        "recommended": [],
        "remaining_gap": None,
        "quantities": quantities,
        "quote": quote,
    }
    if floors is not None:
        report["floors"] = floors
    return report


_GEOMETRY_QTY_KEYS = (
    "room_count", "wall_volume", "floor_area_all", "wall_area_dry", "wall_area_wet",
    "door_swing_count", "door_sliding_count", "window_count",
)


_ROOM_CONTOUR_BASES = getattr(pq, "ROOM_CONTOUR_BASES", frozenset({
    "floor_area_dry", "floor_area_wet", "floor_area_all",
    "wall_area_dry", "wall_area_wet", "ceiling_area_dry", "ceiling_area_wet",
    "skirting_length", "waterproof_area",
}))


def _has_geometry_quantities(quantities):
    if not isinstance(quantities, dict):
        return False
    return any(float(quantities.get(key) or 0) > 0 for key in _GEOMETRY_QTY_KEYS)


def _affected_contour_items(quote):
    if not isinstance(quote, dict):
        return []
    return [
        str(line.get("name") or line.get("basis") or "")
        for line in (quote.get("lines") or [])
        if isinstance(line, dict)
        and line.get("basis") in _ROOM_CONTOUR_BASES
        and line.get("qtySource") != "manual"
    ]


def check_budget(plan, prices=None, budget=None, alternatives=None, currency=None):
    curr = currency or (prices or {}).get("currency", "CNY")
    if not isinstance(plan, dict):
        return _incomplete_budget_report(budget, curr, "输入平面/整楼数据无效，无法核对预算。", ["输入平面/整楼数据无效"])
    schema = str(plan.get("schema") or "")
    if schema and not (schema.startswith("design-agent/plan@") or schema.startswith("design-agent/building@")):
        return _incomplete_budget_report(
            budget, curr,
            f"不支持的数据类型（schema={schema}），请传入 plan.json 或 building.json。",
            [f"不支持的 schema：{schema}"],
        )
    try:
        result = pq.compute(plan)
    except ValueError as error:
        return _incomplete_budget_report(budget, curr, f"工程量计算失败（{error}），无法核对预算。", [str(error)])
    floors = result.get("floors")
    q = result.get("quantities") or {}
    params = result.get("parameters") or {}
    if isinstance(floors, list):
        empty_floors = [fl for fl in floors if not _has_geometry_quantities(fl.get("quantities"))]
        if empty_floors:
            labels = [f"第 {fl.get('level')} 层" for fl in empty_floors]
            missing_reasons = [f"{label}缺少有效房间/墙体/洞口工程量（均为 0）" for label in labels]
            return _incomplete_budget_report(
                budget, curr,
                f"整楼数据中{'、'.join(labels)}缺少有效工程量，存在漏层风险，不能判定满足预算；请补齐楼层数据后重新核对。",
                missing_reasons,
                quantities=q,
                floors=floors,
            )
    if not _has_geometry_quantities(q):
        return _incomplete_budget_report(
            budget, curr,
            "平面或整楼数据缺少有效房间/墙体/洞口工程量，不能按 0 元判定满足预算；请检查输入文件。",
            ["缺少有效工程量（房间、墙体与洞口均为 0）"],
            quantities=q,
            floors=floors,
        )
    quote = pq.price(result, prices) if prices else None
    alt_items = list(alternatives or [])
    if isinstance(prices, dict) and isinstance(prices.get("alternatives"), list):
        alt_items = list(prices["alternatives"]) + alt_items

    if quote is None:
        return _incomplete_budget_report(
            budget, curr,
            "缺少单价表，无法判断是否满足预算；请先提供单价表。",
            ["未提供单价表"],
            quantities=q,
            floors=floors,
        )

    # 房间缺少有效轮廓且报价包含依赖房间轮廓的计价项时，不能把 0 面积/0 墙面当完整报价判满足预算
    missing_contours = params.get("missing_contour_rooms") or []
    affected_items = _affected_contour_items(quote)
    if missing_contours and affected_items:
        contour_reasons = []
        for entry in missing_contours:
            if isinstance(entry, dict):
                lvl = entry.get("level")
                rnames = "、".join(str(x) for x in (entry.get("rooms") or []))
                contour_reasons.append(f"第 {lvl} 层房间（{rnames}）缺少有效轮廓（polygon），无法计算{'、'.join(affected_items)}")
            else:
                contour_reasons.append(f"房间（{entry}）缺少有效轮廓（polygon），无法计算{'、'.join(affected_items)}")
        return _incomplete_budget_report(
            budget, curr,
            f"存在缺少有效轮廓的房间，导致{'、'.join(affected_items)}无法按几何算全（当前试算 {quote.get('total', 0):,.2f} {curr}），不能判定满足预算；请补齐房间轮廓后重新核对。",
            contour_reasons,
            total=quote.get("total"),
            quantities=q,
            quote=quote,
            floors=floors,
        )

    # 整楼存在楼层外层与内嵌层高冲突时，保留试算值并列出两处高度，冲突解决前不给出满足预算结论
    height_conflicts = params.get("height_conflicts") or []
    if height_conflicts:
        conflict_reasons = [
            f"第 {c['level']} 层层高冲突：楼层外层记录 {c['outer_height']} mm，内嵌平面 {c['embedded_height']} mm"
            for c in height_conflicts
            if isinstance(c, dict)
        ]
        return _incomplete_budget_report(
            budget, curr,
            f"整楼存在层高冲突（{'；'.join(conflict_reasons)}），当前按内嵌层高试算 {quote.get('total', 0):,.2f} {curr}，确认统一层高前不能判定满足预算。",
            conflict_reasons,
            total=quote.get("total"),
            quantities=q,
            quote=quote,
            floors=floors,
        )

    complete = bool(quote.get("complete"))
    total = quote.get("total")
    missing = list(quote.get("missing") or [])
    coverage = quote.get("coverage") or {}
    unpriced = list(coverage.get("unpriced") or [])
    if not complete:
        reasons = []
        if missing:
            reasons.extend(missing)
        if unpriced:
            reasons.append("待补单价：" + "、".join(unpriced))
        if not quote.get("lines"):
            reasons.append("没有报价明细")
        return {
            "schema": SCHEMA,
            "ok": False,
            "status": "incomplete",
            "satisfied": False,
            "complete": False,
            "budget": budget,
            "currency": quote.get("currency") or currency or "CNY",
            "total": total,
            "gap": None,
            "message": "报价不完整（" + "；".join(reasons) + "），不能判定满足预算；请先补齐缺项与单价。",
            "missing": missing,
            "unpriced": unpriced,
            "alternatives": [],
            "recommended": [],
            "remaining_gap": None,
            "quantities": result.get("quantities"),
            "quote": quote,
        }

    if budget is None:
        return {
            "schema": SCHEMA,
            "ok": False,
            "status": "no_budget",
            "satisfied": False,
            "complete": True,
            "budget": None,
            "currency": quote.get("currency") or currency or "CNY",
            "total": total,
            "gap": None,
            "message": "报价完整，但未提供预算限额，无法判断是否满足限额设计；请提供 budget 或项目档案预算。",
            "missing": [],
            "unpriced": [],
            "alternatives": evaluate_alternatives(quote, alt_items),
            "recommended": [],
            "remaining_gap": None,
            "quantities": result.get("quantities"),
            "quote": quote,
        }

    budget = float(budget)
    gap = pricing.amount_sum([max(0.0, float(total) - budget)])
    satisfied = float(total) <= budget + 1e-9
    status = "satisfied" if satisfied else "over_budget"
    evaluated = evaluate_alternatives(quote, alt_items)
    recommended = []
    projected = project_quote(quote, [])
    if not satisfied:
        # 同一报价行（按 line_index 唯一标识）至多选择一个替代项；每组取节省额最高者
        best_by_line = {}
        for item in evaluated:
            if not item.get("applicable") or float(item.get("saving") or 0) <= 0:
                continue
            index = (item.get("target") or {}).get("line_index")
            if index is None:
                continue
            current = best_by_line.get(index)
            if current is None or float(item["saving"]) > float(current["saving"]):
                best_by_line[index] = item
        candidates = sorted(
            best_by_line.values(),
            key=lambda item: (-float(item.get("saving") or 0), str(item.get("id") or "")),
        )
        for item in candidates:
            trial = recommended + [item]
            projected = project_quote(quote, trial)
            recommended = trial
            if projected["total"] <= budget + 1e-9:
                break
        if not recommended:
            projected = project_quote(quote, [])
    projected_total = float(projected["total"])
    remaining_gap = 0.0 if projected_total <= budget + 1e-9 else pricing.amount_sum([projected_total - budget])
    if satisfied:
        message = "报价完整且总价 %s %s 未超过预算 %s %s。" % (
            f"{float(total):,.2f}", quote.get("currency") or "CNY", f"{budget:,.2f}", quote.get("currency") or "CNY"
        )
    elif recommended and projected_total <= budget + 1e-9:
        message = "超预算 %s %s；按推荐替代项调整后预计总价 %s %s，可压回预算内。" % (
            f"{gap:,.2f}", quote.get("currency") or "CNY", f"{projected_total:,.2f}", quote.get("currency") or "CNY"
        )
    elif recommended:
        saved = pricing.amount_sum([float(total), -projected_total])
        message = "超预算 %s %s；现有替代项最多节省 %s，预计总价 %s，仍差 %s，需要进一步调整范围或补充替代项。" % (
            f"{gap:,.2f}", quote.get("currency") or "CNY",
            f"{saved:,.2f}", f"{projected_total:,.2f}", f"{remaining_gap:,.2f}",
        )
    else:
        message = "超预算 %s %s；当前没有可用的替代项，请补充材料/工艺替代方案或调整设计范围。" % (
            f"{gap:,.2f}", quote.get("currency") or "CNY"
        )
    return {
        "schema": SCHEMA,
        "ok": satisfied,
        "status": status,
        "satisfied": satisfied,
        "complete": True,
        "budget": budget,
        "currency": quote.get("currency") or currency or "CNY",
        "total": total,
        "gap": gap,
        "projected_total": projected_total,
        "message": message,
        "missing": [],
        "unpriced": [],
        "alternatives": evaluated,
        "recommended": recommended,
        "remaining_gap": remaining_gap if not satisfied else 0.0,
        "quantities": result.get("quantities"),
        "quote": quote,
        **({"floors": floors} if floors is not None else {}),
    }


def format_text(report):
    lines = ["# 限额设计核对"]
    lines.append(f"- 状态：{report['status']}（{report['message']}）")
    if report.get("budget") is not None:
        lines.append(f"- 预算：{report['budget']:,.2f} {report['currency']}")
    if report.get("total") is not None:
        lines.append(f"- 报价总价：{report['total']:,.2f} {report['currency']}")
    if report.get("gap") is not None and report.get("status") == "over_budget":
        lines.append(f"- 超出预算：{report['gap']:,.2f} {report['currency']}")
    if report.get("missing"):
        lines.append("- 缺项：" + "；".join(report["missing"]))
    if report.get("unpriced"):
        lines.append("- 待补单价：" + "、".join(report["unpriced"]))
    recommended = report.get("recommended") or []
    if recommended:
        lines.append("- 推荐替代项：")
        for item in recommended:
            target = item["target"]
            lines.append(
                f"  - {item['name']}：替换 {target['code']} {target['name']}，"
                f"单价 {target['old_price']} → {item['price']}，节省 {item['saving']:,.2f}；影响：{item['impact']}"
            )
        if report.get("remaining_gap", 0) > 0:
            lines.append(f"  - 替代后仍超预算：{report['remaining_gap']:,.2f} {report['currency']}")
    others = [item for item in report.get("alternatives") or [] if item not in recommended]
    if report.get("status") == "over_budget" and others:
        lines.append("- 其他替代项：")
        for item in others:
            if item.get("applicable"):
                lines.append(
                    f"  - {item['name']}：节省 {item['saving']:,.2f}；影响：{item['impact']}"
                )
            else:
                lines.append(f"  - {item['name']}：不可用（{item.get('reason')}）")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description="限额设计：预算核对与替代项建议")
    parser.add_argument("--plan", required=True)
    parser.add_argument("--prices")
    parser.add_argument("--budget", type=float)
    parser.add_argument("--profile", help="项目档案 project.json（未传 --budget 时读取 budget.total）")
    parser.add_argument("--alternatives", help="替代项 JSON 文件")
    parser.add_argument("--out", help="输出 JSON 路径")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    args = parser.parse_args()
    try:
        plan = _load_json(args.plan)
        prices = _load_json(args.prices) if args.prices else None
        alternatives = _load_json(args.alternatives) if args.alternatives else []
        if isinstance(alternatives, dict):
            alternatives = alternatives.get("items") or []
        budget = args.budget
        if budget is None and args.profile and Path(args.profile).is_file():
            budget = _profile_budget(_load_json(args.profile))
    except (OSError, ValueError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 2
    report = check_budget(plan, prices, budget, alternatives)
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
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
