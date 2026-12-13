#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""规范初查 JSON 的统一解读（build_deck.py 与 build_web_report.py 共用）。

plan_codecheck.py 写出的 <图名>.codecheck.json 里有两种「没有做判定」：
- covered=false：规则库不覆盖这个建筑类型，只出了说明报告；
- room_coverage < 0.5：识别到的房间只占外包面积一半以下，先核对房间。
这两种情况下 findings 都是空的。汇报里只看 findings 是否为空，就会把「没判」写成「全部满足」，
所以 PPT 和网页必须走同一套解读，不能各写各的。
"""

STATUS_LABELS = {"fail": "不满足", "warn": "需注意", "pass": "满足", "unverified": "未判定"}
STATUS_ORDER = ("fail", "warn", "pass", "unverified")
COVERAGE_MIN = 0.5
BUILDING_TYPE_LABELS = {
    "residential": "住宅",
    "education": "教育（学校）",
    "office": "办公",
    "medical": "医疗",
    "commercial": "商业",
    "industrial": "工业",
}


def findings_of(data):
    """取出检查项（兼容旧字段名 items / checks）。"""
    data = data or {}
    for key in ("findings", "items", "checks"):
        value = data.get(key)
        if isinstance(value, list):
            return [item for item in value if isinstance(item, dict)]
    return []


def status_of(item):
    return str(item.get("status") or item.get("result") or "")


def rules_label(data):
    label = str((data or {}).get("rules") or "")
    version = (data or {}).get("rulesVersion")
    if version:
        label = f"{label}（规则版本 {version}）" if label else f"规则版本 {version}"
    return label


def judge(data):
    """解读一份规范初查 JSON，返回 judged / reason / findings / counts / summary。

    judged=False 时 findings 一定为空，汇报里必须写明「没有做判定」，
    不能显示成「未发现不满足项」或「全部项目满足」。
    """
    data = data or {}
    findings = findings_of(data)
    counts = {key: 0 for key in STATUS_ORDER}
    for item in findings:
        status = status_of(item)
        counts[status if status in counts else "unverified"] += 1

    if findings:
        summary = f"共 {len(findings)} 项：不满足 {counts['fail']}，需注意 {counts['warn']}，满足 {counts['pass']}"
        if counts["unverified"]:
            summary += f"，未判定 {counts['unverified']}"
        return {"judged": True, "reason": "", "findings": findings, "counts": counts, "summary": summary}

    if data.get("covered") is False:
        raw_type = str(data.get("building_type") or "")
        kind = BUILDING_TYPE_LABELS.get(raw_type, raw_type or "未识别")
        reason = (
            f"这份图被识别为「{kind}」，而规则库「{data.get('rules') or ''}」只适用于住宅户内。"
            "拿住宅限值去判别的建筑类型，报出来的「不满足」基本都是误报，所以这次没有做判定。"
            "没有判定不等于满足规范。"
        )
        return {
            "judged": False,
            "reason": reason,
            "findings": [],
            "counts": counts,
            "summary": f"未做判定：规则库不适用于{kind}，没有逐条核对",
        }

    coverage = data.get("room_coverage")
    if isinstance(coverage, (int, float)) and coverage < COVERAGE_MIN:
        reason = (
            f"识别到的房间合计只占外包面积 {coverage * 100:.0f}%，房间没识别全或墙体不完整，"
            "面积、门窗、采光都挂在错的房间上，所以这次没有做判定。"
            "先核对房间（有房间轮廓线时用 --room-layer 重提）再出结论。"
        )
        return {
            "judged": False,
            "reason": reason,
            "findings": [],
            "counts": counts,
            "summary": f"未做判定：识别到的房间只占外包面积 {coverage * 100:.0f}%",
        }

    if data.get("judged") is True and data.get("covered") is not False:
        # 综合审查（plan_audit.py）会写 judged=true；空 findings 表示确实没查出问题，不是没判
        return {
            "judged": True,
            "reason": "",
            "findings": [],
            "counts": counts,
            "summary": "共 0 项：不满足 0，需注意 0，满足 0",
        }

    return {
        "judged": False,
        "reason": "规范初查没有产出任何检查项（findings 为空），这不代表图纸满足规范。",
        "findings": [],
        "counts": counts,
        "summary": "没有可判定的检查项",
    }
