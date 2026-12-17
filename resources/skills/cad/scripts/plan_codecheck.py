#!/usr/bin/env python3
"""按 plan.json 做住宅户内规范初查：房间面积、门洞宽高、层高 / 净高、外窗防护、直接采光，输出问题清单与标注图。

用法：
  python plan_codecheck.py --plan xxx.plan.json [--rules 规则.json] [--building-type residential]
                           [--ceiling-height 2600] [--region 地区] [--mandatory-only] [--out 报告.md]

- 默认规则是同目录的 plan_rules.residential.json（按 GB 55038-2025《住宅项目规范》整理）。限值只用于初查：
  报告里列出的每一条，出具正式结论前都要用 retrieve_regulation_chunks 检索现行条文核对，地方标准更严时以地方为准。
- 地区差异：规则文件可用 regions 按地区覆盖限值（同 type 条目合并、window_guard/daylight 部分覆盖），
  用 --region 选择；规则库没声明该地区时直接报错并列出可选地区，不静默套用全国限值冒充地方标准。
  每条规则可带 level（must=强条口径 / should=宜），--mandatory-only 只判强条项。
- 规则文件用 building_types 声明适用范围。图上判断出的建筑类型不在范围内时不做判定，只出一份说明为什么没判的报告：
  拿住宅限值去判教室、病房，报出来的「不满足」全是误报，比不判更糟。建筑类型按房间名猜，猜不出时用 --building-type 指定。
- 输出 <图名>.codecheck.md（问题清单）、同名 .json、同名 .png（问题位置用红圈编号标在平面上）。
- 退出码：0 = 全部满足或只有“需注意”；1 = 有“不满足”项；
  2 = 未做判定（规则库不覆盖这个建筑类型，或识别到的房间只占外包面积一半以下，先核对房间）。
"""
import argparse
import copy
import hashlib
import json
import re
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import plan_geom as pg  # noqa: E402

DOOR_PRIORITY = ["bathroom", "kitchen", "bedroom", "study", "storage", "balcony", "living", "dining", "other"]
CONFIDENCE_LABELS = {"high": "高", "medium": "中", "low": "低"}
CLAUSE_RE = re.compile(r"^\s*(.*?)\s*第\s*([0-9]+(?:\.[0-9]+)*)\s*条")


def clause_ref(text):
    """把「GB 55038-2025 第 4.1.14 条」拆成标准号 + 条号，供界面直接跳到规范原文。"""
    m = CLAUSE_RE.match(text or "")
    if not m:
        return None
    standard = m.group(1).strip()
    return {"standard": standard, "article": m.group(2)} if standard else None


def previous_review(json_path):
    """重跑时保留上一次写进结果 JSON 的 review.issues（整改记录），避免一跑就清空。"""
    try:
        old = json.loads(Path(json_path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    review = old.get("review")
    return review if isinstance(review, dict) else None


def centroid(poly):
    return (sum(p[0] for p in poly) / len(poly), sum(p[1] for p in poly) / len(poly))


def door_requirement(item, rules):
    """门的规范类型：外墙上通往室内（非阳台）的门按户门；否则按它服务的房间中“更私密”的一侧。"""
    by_type = {r["type"]: r for r in rules["door_width"]}
    types = [pg.room_type(r["name"]) for r in item["rooms"]]
    if item["exterior"] and len(item["rooms"]) == 1 and types[0] != "balcony":
        return by_type.get("entry"), "户门"
    for key in DOOR_PRIORITY:
        if key in types:
            mapped = {"study": "bedroom", "storage": None, "dining": "living", "other": None}.get(key, key)
            if mapped and mapped in by_type:
                return by_type[mapped], f"{pg.ROOM_TYPE_LABELS[key]}门"
    return None, None


def apply_region(rules, region):
    """按地区覆盖规则限值，返回新规则 dict（不改原对象）。

    regions 结构：{"地区名": {"note": "...", "room_area": [{"type": ..., ...覆盖字段}],
    "door_width": [...], "height": [...], "window_guard": {...}, "daylight": {...}}}
    列表型按 type 合并（覆盖字段优先，未声明字段保留全国值）；未知地区抛 ValueError。
    """
    if not region:
        return rules
    regions = rules.get("regions") or {}
    if region not in regions:
        available = "、".join(sorted(regions)) or "（规则库未声明任何地区）"
        raise ValueError(f"规则库没有「{region}」的地区覆盖，可选地区：{available}。请在规则 JSON 的 regions 里按地方标准填写后再用 --region 指定，不要拿全国限值冒充地方结论。")
    override = regions[region] or {}
    merged = copy.deepcopy(rules)
    for key in ("room_area", "door_width", "height"):
        if key not in override:
            continue
        by_type = {r["type"]: r for r in merged.get(key, [])}
        for item in override[key] or []:
            if item.get("type") in by_type:
                by_type[item["type"]].update(item)
            else:
                merged.setdefault(key, []).append(copy.deepcopy(item))
    for key in ("window_guard", "daylight"):
        if isinstance(override.get(key), dict):
            merged[key] = {**(merged.get(key) or {}), **override[key]}
    merged["region"] = region
    if override.get("note"):
        merged["note"] = f"{merged.get('note', '')} 地区覆盖（{region}）：{override['note']}".strip()
    return merged


def height_info(plan):
    """返回 (层高, 来源, 确认状态)；兼容旧版只在 assumptions 里说明默认层高的平面。"""
    storey = plan.get("storey") or {}
    height = storey.get("height")
    source = storey.get("height_source")
    status = storey.get("height_status")
    if not source:
        legacy_default = any(
            str(note).startswith("层高 ") and "为默认值" in str(note)
            for note in (plan.get("assumptions") or [])
        )
        source = "default" if legacy_default else "plan"
    if status not in ("confirmed", "pending"):
        confirmed = source != "default" or (plan.get("review") or {}).get("status") == "confirmed"
        status = "confirmed" if confirmed else "pending"
    return height, source, status


def check(plan, rules, ceiling_height=None, mandatory_only=False, storey_height=None, height_status=None, height_source=None):
    findings = []

    def add(status, item, location, xy, detail, rule, target=None):
        level = rule.get("level", "must")
        if mandatory_only and level != "must":
            return
        clause = rule.get("clause", "")
        findings.append({
            "status": status,
            "item": item,
            "location": location,
            "xy": [round(xy[0]), round(xy[1])] if xy else None,
            "detail": detail,
            "clause": clause,
            "clause_ref": clause_ref(clause),
            "requirement": rule.get("text", ""),
            "level": level,
            # 关联构件：界面点问题能直接选中/缩放到对应房间、门窗
            "target": {"kind": target[0], "id": target[1]} if target else None,
        })

    area_rules = {r["type"]: r for r in rules.get("room_area", [])}

    def area_status(room, ok):
        # 房间轮廓本身不可信时（置信度低），面积算出来是多是少都不作数：
        # 不判「不满足」是怕误伤设计；也不能判「满足」，否则轮廓识别错会被当成设计合格。
        if room.get("confidence") == "low":
            return "warn"
        return "pass" if ok else "fail"

    def area_note(room):
        return "（面积置信度低，请先核对房间轮廓）" if room.get("confidence") == "low" else ""

    for room in plan.get("rooms", []):
        if room.get("type") == "void":
            continue
        rtype = pg.room_type(room["name"])
        area = float(room["area_m2"])
        xy = centroid(room["polygon"])
        note = area_note(room)
        if rtype == "bedroom":
            # GB 55038-2025 4.1.1：普通卧室 ≥5㎡；兼起居室的卧室 ≥9㎡
            combined = bool(re.search(r"兼起居|起居兼|studio", room["name"], re.I))
            rule = area_rules.get("bedroom_living" if combined else "bedroom")
            if rule:
                ok = area >= rule["min_m2"]
                add(area_status(room, ok), "卧室面积", room["name"], xy, f"{area:.2f}㎡ / 要求 ≥{rule['min_m2']}㎡{note}", rule, ("room", room["id"]))
        elif rtype in area_rules:
            rule = area_rules[rtype]
            ok = area >= rule["min_m2"]
            add(area_status(room, ok), f"{pg.ROOM_TYPE_LABELS[rtype]}面积", room["name"], xy, f"{area:.2f}㎡ / 要求 ≥{rule['min_m2']}㎡{note}", rule, ("room", room["id"]))

    for item in pg.opening_index(plan):
        o = item["opening"]
        if o["type"] not in ("door", "passage"):
            continue
        rule, label = door_requirement(item, rules)
        if not rule:
            continue
        xy = pg.opening_center(o, item["wall"])
        where = f"{o['id']}（{label}，{' / '.join(r['name'] for r in item['rooms']) or '室外'}）"
        width, height = float(o["width"]), float(o["height"])
        ok_w = width >= rule["min_mm"]
        add("pass" if ok_w else "fail", "门洞宽度", where, xy, f"{width:.0f}mm / 要求 ≥{rule['min_mm']}mm", rule, ("opening", o["id"]))
        if rule.get("min_height_mm"):
            ok_h = height >= rule["min_height_mm"]
            add("pass" if ok_h else "fail", "门洞高度", where, xy, f"{height:.0f}mm / 要求 ≥{rule['min_height_mm']}mm", rule, ("opening", o["id"]))

    plan_height, plan_source, plan_status = height_info(plan)
    storey = float(storey_height if storey_height is not None else plan_height or 0)
    source = height_source or ("profile" if storey_height is not None else plan_source)
    status = height_status or plan_status
    assumed = status == "pending" or source == "default"
    clear = float(ceiling_height) if ceiling_height else storey
    height_rules = {r["type"]: r for r in rules.get("height", [])}
    if "storey" in height_rules and storey:
        rule = height_rules["storey"]
        status = "warn" if assumed else ("pass" if storey >= rule["min_mm"] else "fail")
        note = "（默认层高，待确认）" if assumed else ""
        add(status, "层高", "全套", None, f"{storey:.0f}mm / 要求 ≥{rule['min_mm']}mm{note}", rule)
    for key, types, label in (("clear_main", ("bedroom", "living"), "卧室 / 起居室净高"), ("clear_wet", ("kitchen", "bathroom"), "厨房 / 卫生间净高")):
        rule = height_rules.get(key)
        if not rule or not any(pg.room_type(r["name"]) in types for r in plan.get("rooms", [])):
            continue
        # 层高只是净高的上限：低于限值可以判「不满足」；没给吊顶后净高时不能判「满足」，只能提示复核
        if assumed and not ceiling_height:
            status = "warn"
        elif clear < rule["min_mm"]:
            status = "fail"
        else:
            status = "pass" if ceiling_height else "warn"
        note = "" if ceiling_height else "（未提供吊顶后净高，按层高计；净高未核实，做吊顶后需复核）"
        add(status, label, "全套", None, f"{clear:.0f}mm / 要求 ≥{rule['min_mm']}mm{note}", rule)

    guard = rules.get("window_guard")
    daylight = rules.get("daylight")
    lit_rooms = set()
    for item in pg.opening_index(plan):
        o = item["opening"]
        if o["type"] != "window":
            continue
        for r in item["rooms"]:
            if item["exterior"]:
                lit_rooms.add(r["id"])
        if guard and item["exterior"]:
            inner = [r for r in item["rooms"] if pg.room_type(r["name"]) != "balcony"]
            if inner:
                sill = o.get("sill")
                xy = pg.opening_center(o, item["wall"])
                if sill is None:
                    # 窗台高度缺失时不能当成 0 去判，也不能让整次初查中断，只提示核对
                    add("warn", "外窗防护", f"{o['id']}（{inner[0]['name']}）", xy, f"未提供窗台高度，需核对是否需设防护设施（限值 {guard['min_sill_mm']}mm）", guard, ("opening", o["id"]))
                elif float(sill) < guard["min_sill_mm"]:
                    add("warn", "外窗防护", f"{o['id']}（{inner[0]['name']}）", xy, f"窗台 {float(sill):.0f}mm < {guard['min_sill_mm']}mm，需设防护设施（窗外有阳台或平台时除外）", guard, ("opening", o["id"]))
    if daylight:
        for room in plan.get("rooms", []):
            if room.get("type") == "void" or pg.room_type(room["name"]) not in daylight["types"]:
                continue
            xy = centroid(room["polygon"])
            if room["id"] in lit_rooms:
                add("pass", "直接采光", room["name"], xy, "有外墙窗", daylight, ("room", room["id"]))
            else:
                add("warn", "直接采光", room["name"], xy, "平面上没有直接对外的窗（可能经阳台间接采光），需核对采光条件", daylight, ("room", room["id"]))
    return findings


def render_markdown(plan_path, plan, rules, findings, image_name, building_type=None, type_source="按房间名识别", mandatory_only=False):
    fails = [f for f in findings if f["status"] == "fail"]
    warns = [f for f in findings if f["status"] == "warn"]
    passes = [f for f in findings if f["status"] == "pass"]
    rules_label = rules.get("name", "")
    if rules.get("version"):
        rules_label = f"{rules_label}（规则版本 {rules['version']}）"
    lines = [
        f"# 规范初查：{Path(plan_path).name}",
        "",
        f"> 规则：{rules_label}。{rules.get('note', '')}",
        "",
    ]
    if building_type:
        lines += [f"> 建筑类型：{pg.building_type_label(building_type)}（{type_source}，错了用 --building-type 指定）。", ""]
    scope = []
    if rules.get("region"):
        scope.append(f"地区覆盖：{rules['region']}")
    if mandatory_only:
        scope.append("仅强条（level=must）")
    if scope:
        lines += [f"> 检查范围：{'；'.join(scope)}。", ""]
    lines += [
        f"共 {len(findings)} 项：❌ 不满足 {len(fails)}，⚠️ 需注意 {len(warns)}，✅ 满足 {len(passes)}。",
        "",
    ]
    if image_name:
        lines += [f"![问题位置]({image_name})", ""]
    marked = fails + warns
    if marked:
        lines += ["## 问题清单", "", "| 图上编号 | 状态 | 项目 | 位置 | 实际 / 要求 | 依据 |", "|---|---|---|---|---|---|"]
        number = 0
        for f in marked:
            tag = ""
            if f["xy"]:
                number += 1
                tag = str(number)
            lines.append(f"| {tag} | {'❌ 不满足' if f['status'] == 'fail' else '⚠️ 需注意'} | {f['item']} | {f['location']} | {f['detail']} | {f['clause']}：{f['requirement']} |")
        lines.append("")
    lines += ["## 满足的项目", "", "| 项目 | 位置 | 实际 / 要求 | 依据 |", "|---|---|---|---|"]
    for f in passes:
        lines.append(f"| {f['item']} | {f['location']} | {f['detail']} | {f['clause']} |")
    lines += ["", "## 未检查的内容", "", "- 疏散距离、楼梯、无障碍、防火分隔等需要建筑整体信息，本工具不判断。", "- 门洞宽度按 plan.json 中的洞口宽度判断；净宽另需扣除门框。", "- 房间类型按房间名识别，名称不规范时可能归类错误。"]
    return "\n".join(lines) + "\n"


def render_uncovered(plan_path, plan, rules, building_type, covered_types, type_source="按房间名识别"):
    covered = "、".join(pg.building_type_label(k) for k in covered_types) if covered_types else "未声明"
    example = covered_types[0] if covered_types else "residential"
    intro = "没能判断出这份图的建筑类型" if building_type == "unknown" else f"这份图是「{pg.building_type_label(building_type)}」（{type_source}）"
    lines = [
        f"# 规范初查：{Path(plan_path).name}",
        "",
        f"> {intro}，而规则库「{rules.get('name', '')}」只适用于{covered}，**没有做判定**。",
        "",
        f"拿{covered}的限值去判别的建筑类型，报出来的「不满足」基本都是误报，比不判更糟，所以这里直接停下。",
        "",
        "## 怎么继续",
        "",
        f"- 如果这确实是{covered}，用 `--building-type {example}` 指定后重跑；",
        f"- 要查这类建筑的同类问题（房间面积、门洞宽高、层高净高、外窗防护、直接采光），需要对应的规则库："
        f"复制 `plan_rules.residential.json`，把 `building_types` 改成 `[\"{building_type}\"]`，"
        "按对应规范（如中小学校设计规范 GB 50099、办公建筑设计标准 JGJ/T 67）填写限值，再用 `--rules` 指定；",
        "- 规则库里的每一条限值都要用 `retrieve_regulation_chunks` 检索现行条文核对后再用。",
        "",
        "## 图上识别到的房间（未做判定，仅供参考）",
        "",
        "| 房间 | 面积㎡ | 置信度 | 依据 |",
        "|---|---|---|---|",
    ]
    for room in plan.get("rooms", []):
        lines.append(
            "| %s | %s | %s | %s |"
            % (
                room.get("name", ""),
                room.get("area_m2", ""),
                CONFIDENCE_LABELS.get(room.get("confidence"), "—"),
                "轮廓线" if room.get("source") == "polyline" else "从房间名推断",
            )
        )
    lines += ["", "## 未检查的内容", "", "- 本工具的全部检查项（见上）。", "- 疏散距离、楼梯、无障碍、防火分隔等需要建筑整体信息，本工具不判断。"]
    return "\n".join(lines) + "\n"


def render_unreliable(plan_path, plan, coverage):
    rooms = plan.get("rooms", [])
    bounds = plan.get("bounds", {})
    footprint = float(bounds.get("width", 0) or 0) * float(bounds.get("depth", 0) or 0) / 1e6
    total = sum(float(room.get("area_m2", 0) or 0) for room in rooms)
    lines = [
        f"# 规范初查：{Path(plan_path).name}",
        "",
        f"> 识别到的房间合计 {total:.2f}㎡，只占外包面积 {footprint:.2f}㎡ 的 {coverage * 100:.0f}%，**没有做判定**。",
        "",
        "房间没识别全、或墙体识别不完整时，面积类检查是拿错数在判，门窗和采光也挂在错的房间上，"
        "报出来的「不满足」基本都是误报，比不判更糟。",
        "",
        "## 怎么继续",
        "",
        "- 先看 `plan_extract.py` 输出的「需确认 / 警告」：有没有房间名没识别到、房间轮廓是不是只圈住一条缝；",
        "- 图上如果有房间轮廓线，用 `--room-layer` 指定图层再提取一次，房间面积会比从房间名推断可靠得多；",
        "- 房间数据核对无误后重跑本命令。",
        "",
        "## 识别到的房间（未做判定）",
        "",
        "| 房间 | 面积㎡ | 置信度 | 依据 |",
        "|---|---|---|---|",
    ]
    for room in rooms:
        lines.append(
            "| %s | %s | %s | %s |"
            % (
                room.get("name", ""),
                room.get("area_m2", ""),
                CONFIDENCE_LABELS.get(room.get("confidence"), "—"),
                "轮廓线" if room.get("source") == "polyline" else "从房间名推断",
            )
        )
    lines += ["", "## 未检查的内容", "", "- 本工具的全部检查项（见上）。"]
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description="plan.json 规范初查")
    parser.add_argument("--plan", required=True)
    parser.add_argument("--rules", help="规则 JSON，默认 plan_rules.residential.json")
    parser.add_argument(
        "--building-type",
        choices=["auto", "unknown", *pg.BUILDING_TYPES],
        default="auto",
        help="建筑类型，默认按房间名识别；规则库不覆盖这个类型时不做判定",
    )
    parser.add_argument("--ceiling-height", type=float, help="吊顶后净高（mm），默认按层高计")
    parser.add_argument("--storey-height", type=float, help="覆盖层高（mm），通常来自已确认的项目档案层高")
    parser.add_argument("--height-status", choices=["confirmed", "pending"], help="覆盖层高的确认状态")
    parser.add_argument("--height-source", help="覆盖层高的来源标记（user / plan / calibrated）")
    parser.add_argument("--region", help="地区名，套用规则 JSON regions 里的地方覆盖；未声明该地区时报错")
    parser.add_argument("--mandatory-only", action="store_true", help="只判强条口径（level=must）的规则")
    parser.add_argument("--out", help="报告 .md 路径，默认与 plan.json 同目录")
    parser.add_argument("--no-image", action="store_true", help="不生成标注图")
    args = parser.parse_args()
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass
    try:
        plan = pg.load_plan(args.plan)
        rules_path = Path(args.rules) if args.rules else SCRIPT_DIR / "plan_rules.residential.json"
        rules = apply_region(json.loads(rules_path.read_text(encoding="utf-8")), args.region)
    except (OSError, ValueError) as error:
        sys.exit(f"ERROR: {error}")

    plan_path = Path(args.plan)
    stem = plan_path.name.replace(".plan.json", "").replace(".json", "")
    md_path = Path(args.out) if args.out else plan_path.with_name(f"{stem}.codecheck.md")
    plan_height, plan_source, plan_status = height_info(plan)
    effective_height = args.storey_height if args.storey_height is not None else plan_height
    effective_source = args.height_source or ("profile" if args.storey_height is not None else plan_source)
    effective_status = args.height_status or plan_status
    try:
        plan_sha = hashlib.sha256(plan_path.read_bytes()).hexdigest()
    except OSError:
        plan_sha = None
    plan_meta = {
        "planSha256": plan_sha,
        "storeyHeight": effective_height,
        "heightStatus": effective_status,
        "heightSource": effective_source,
    }

    # 建筑类型是项目级设置：优先用命令指定的，其次用 plan.json 里记的（项目档案定的），最后才按房间名猜。
    # 按房间名逐层猜会出现「三层有会议室就判成办公」这种事，同一栋楼各层结论不一致。
    if args.building_type != "auto":
        building_type, type_source = args.building_type, "--building-type 指定"
    elif plan.get("building_type"):
        building_type, type_source = str(plan["building_type"]), "plan.json 里记的"
    else:
        building_type, type_source = pg.infer_building_type(plan), "按房间名识别"
    covered_types = rules.get("building_types")
    if covered_types is not None and building_type not in covered_types:
        covered = "、".join(pg.building_type_label(k) for k in covered_types) or "未声明"
        md_path.parent.mkdir(parents=True, exist_ok=True)
        md_path.write_text(render_uncovered(plan_path, plan, rules, building_type, covered_types, type_source), encoding="utf-8")
        json_path = md_path.with_suffix(".json")
        review = previous_review(json_path)
        json_path.write_text(
            json.dumps({"rules": rules.get("name"), "rulesVersion": rules.get("version"), "building_type": building_type, "building_type_source": type_source, "covered": False, "plan": str(plan_path.resolve()), **plan_meta, "image": None, "findings": [], **({"review": review} if review else {})}, ensure_ascii=False, indent=1),
            encoding="utf-8",
        )
        print(f"# 规范初查：{plan_path.name}")
        print(f"- 已写入 {md_path.resolve()}")
        kind = "没能判断出建筑类型" if building_type == "unknown" else f"这份图是「{pg.building_type_label(building_type)}」（{type_source}）"
        print(f"- {kind}，规则库「{rules.get('name', '')}」只适用于{covered}，没有做判定。")
        print("- 判断错了就用 --building-type 指定，或在项目档案 project.json 里把 building_type 定下来后重新提取。")
        sys.exit(2)

    coverage = pg.room_coverage(plan)
    if coverage is not None and coverage < 0.5:
        md_path.parent.mkdir(parents=True, exist_ok=True)
        md_path.write_text(render_unreliable(plan_path, plan, coverage), encoding="utf-8")
        json_path = md_path.with_suffix(".json")
        review = previous_review(json_path)
        json_path.write_text(
            json.dumps({"rules": rules.get("name"), "rulesVersion": rules.get("version"), "building_type": building_type, "covered": True, "room_coverage": round(coverage, 3), "plan": str(plan_path.resolve()), **plan_meta, "image": None, "findings": [], **({"review": review} if review else {})}, ensure_ascii=False, indent=1),
            encoding="utf-8",
        )
        print(f"# 规范初查：{plan_path.name}")
        print(f"- 已写入 {md_path.resolve()}")
        print(f"- 识别到的房间只占外包面积的 {coverage * 100:.0f}%，房间没识别全或墙体识别不完整，没有做判定。")
        print("- 先核对房间（plan_extract 的「需确认 / 警告」），有房间轮廓线时用 --room-layer 指定后重提。")
        sys.exit(2)

    findings = check(
        plan,
        rules,
        args.ceiling_height,
        mandatory_only=args.mandatory_only,
        storey_height=args.storey_height,
        height_status=args.height_status,
        height_source=args.height_source,
    )

    image_path = md_path.with_suffix(".png")
    image_name = None
    if not args.no_image:
        # 编号顺序与报告“问题清单”一致：先不满足、后需注意
        ordered = [f for f in findings if f["status"] == "fail"] + [f for f in findings if f["status"] == "warn"]
        marks = [{"xy": f["xy"], "label": f["item"]} for f in ordered if f["xy"]]
        try:
            pg.draw_plan(plan, image_path, marks, title=f"规范初查：{stem}")
            image_name = image_path.name
        except Exception as error:  # 缺少 matplotlib 或字体时不影响清单
            print(f"- 警告：标注图生成失败：{error}")
    md_path.parent.mkdir(parents=True, exist_ok=True)
    md_path.write_text(render_markdown(plan_path, plan, rules, findings, image_name, building_type, type_source, mandatory_only=args.mandatory_only), encoding="utf-8")
    json_path = md_path.with_suffix(".json")
    review = previous_review(json_path)
    json_path.write_text(
        json.dumps({"rules": rules.get("name"), "rulesVersion": rules.get("version"), "building_type": building_type, "covered": True, "region": rules.get("region"), "mandatory_only": args.mandatory_only, "plan": str(plan_path.resolve()), **plan_meta, "image": str(image_path.resolve()) if image_name else None, "findings": findings, **({"review": review} if review else {})}, ensure_ascii=False, indent=1),
        encoding="utf-8",
    )

    fails = [f for f in findings if f["status"] == "fail"]
    warns = [f for f in findings if f["status"] == "warn"]
    print(f"# 规范初查：{plan_path.name}")
    print(f"- 已写入 {md_path.resolve()}" + (f"，标注图 {image_path.resolve()}" if image_name else ""))
    print(f"- 建筑类型：{pg.building_type_label(building_type)}（{type_source}，错了用 --building-type 指定）")
    print(f"- 共 {len(findings)} 项：不满足 {len(fails)}，需注意 {len(warns)}，满足 {len(findings) - len(fails) - len(warns)}")
    for f in fails + warns:
        print(f"- {'❌' if f['status'] == 'fail' else '⚠️'} {f['item']}｜{f['location']}｜{f['detail']}｜{f['clause']}")
    print("- 说明：限值为初查参考值，正式结论前请用 retrieve_regulation_chunks 检索现行条文核对。")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
