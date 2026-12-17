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


def _match_line(line, alt):
    applies = alt.get("applies_to") if isinstance(alt.get("applies_to"), dict) else alt
    code = applies.get("code") or alt.get("code") or alt.get("replaces_code")
    name = applies.get("name") or alt.get("name_match") or alt.get("replaces")
    basis = applies.get("basis") or alt.get("basis")
    if code and str(line.get("code") or "") == str(code):
        return True
    if basis and str(line.get("basis") or "") == str(basis):
        return True
    if name:
        target = str(name)
        # 替代项自身的 name 不是匹配目标，只有显式 replaces/name_match 才按名称匹配
        if target and target in str(line.get("name") or ""):
            return True
    return False


def evaluate_alternatives(quote, alternatives):
    """计算每个替代项对匹配报价行的节省金额与影响；无法匹配的行给出原因。"""
    lines = quote.get("lines") or []
    evaluated = []
    for alt in alternatives or []:
        if not isinstance(alt, dict):
            continue
        price = alt.get("price")
        if not isinstance(price, (int, float)) or price < 0:
            evaluated.append({
                "id": alt.get("id"),
                "name": alt.get("name") or "未命名替代项",
                "applicable": False,
                "reason": "缺少有效单价",
            })
            continue
        matched = [line for line in lines if _match_line(line, alt)]
        if not matched:
            evaluated.append({
                "id": alt.get("id"),
                "name": alt.get("name") or "未命名替代项",
                "applicable": False,
                "reason": "当前报价中没有匹配的清单项",
            })
            continue
        # 一个替代项通常替换一个清单项；匹配多项时只替换第一项，避免重复计算节省额
        line = matched[0]
        waste = alt.get("waste", line.get("waste", 0))
        new_amount = pricing.line_amount(line.get("qty", 0), waste, price)
        old_amount = float(line.get("amount") or 0)
        saving = pricing.amount_sum([old_amount, -new_amount])
        evaluated.append({
            "id": alt.get("id") or alt.get("code") or alt.get("name"),
            "name": alt.get("name") or "未命名替代项",
            "target": {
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


def check_budget(plan, prices=None, budget=None, alternatives=None, currency=None):
    result = pq.compute(plan)
    quote = pq.price(result, prices) if prices else None
    alt_items = list(alternatives or [])
    if isinstance(prices, dict) and isinstance(prices.get("alternatives"), list):
        alt_items = list(prices["alternatives"]) + alt_items

    if quote is None:
        return {
            "schema": SCHEMA,
            "ok": False,
            "status": "incomplete",
            "satisfied": False,
            "complete": False,
            "budget": budget,
            "currency": currency or (prices or {}).get("currency", "CNY"),
            "total": None,
            "gap": None,
            "message": "缺少单价表，无法判断是否满足预算；请先提供单价表。",
            "missing": ["未提供单价表"],
            "unpriced": [],
            "alternatives": [],
            "recommended": [],
            "remaining_gap": None,
            "quantities": result.get("quantities"),
            "quote": None,
        }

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
    remaining_gap = gap
    if not satisfied:
        for item in evaluated:
            if not item.get("applicable") or float(item.get("saving") or 0) <= 0:
                continue
            recommended.append(item)
            remaining_gap = pricing.amount_sum([max(0.0, remaining_gap - float(item["saving"]))])
            if remaining_gap <= 0:
                break
    if satisfied:
        message = "报价完整且总价 %s %s 未超过预算 %s %s。" % (
            f"{float(total):,.2f}", quote.get("currency") or "CNY", f"{budget:,.2f}", quote.get("currency") or "CNY"
        )
    elif recommended and remaining_gap <= 0:
        message = "超预算 %s %s；按推荐替代项调整后可压回预算内。" % (
            f"{gap:,.2f}", quote.get("currency") or "CNY"
        )
    elif recommended:
        message = "超预算 %s %s；现有替代项最多节省 %s，仍差 %s，需要进一步调整范围或补充替代项。" % (
            f"{gap:,.2f}", quote.get("currency") or "CNY",
            f"{pricing.amount_sum([gap - remaining_gap]):,.2f}", f"{remaining_gap:,.2f}",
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
        "message": message,
        "missing": [],
        "unpriced": [],
        "alternatives": evaluated,
        "recommended": recommended,
        "remaining_gap": remaining_gap if not satisfied else 0.0,
        "quantities": result.get("quantities"),
        "quote": quote,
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
