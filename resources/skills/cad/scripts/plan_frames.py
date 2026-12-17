"""施工图分幅：把模型空间里的图框列成候选平面，供 plan_extract 用 --frame N 选择。

施工图通常把各层平面、剖面、立面画在同一个模型空间里，按图框分开排布。
整张一起提取会把几个平面混成一张（墙、门窗、房间全串在一起），所以先列出图框再选一个。
本模块同时提供图框元数据（图种、楼层、修订号）与自动选择理由，供图纸目录和校准台复用。
"""
import re

import cad_core

CN_DIGITS = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}


def cn_number(text):
    """一 → 1、十一 → 11、二十三 → 23、3 → 3。"""
    if text.isdigit():
        return int(text)
    if "十" in text:
        head, _, tail = text.partition("十")
        return (CN_DIGITS.get(head, 1) if head else 1) * 10 + (CN_DIGITS.get(tail, 0) if tail else 0)
    return CN_DIGITS.get(text)


def parse_level(label):
    """图名 → 层号：负一层 -1、一层 1、十一层 11；标准层 / 屋顶层 / 机房层返回 None。"""
    text = (label or "").strip()
    if not text:
        return None
    match = re.search(r"(?:负|地下)([一二三四五六七八九十]+|\d+)层", text)
    if match:
        value = cn_number(match.group(1))
        return -value if value else None
    match = re.search(r"(?:第)?([一二三四五六七八九十]+|\d+)层", text)
    if match:
        return cn_number(match.group(1))
    if "首层" in text:
        return 1
    return None


# 没有层号的顶部楼层：屋顶 / 屋面 → 主体最高层之上一层；机房层、楼梯间层再往上；机房 / 楼梯间屋顶最上。
# 规则按顺序匹配，先匹配到的优先（「机房屋顶」不能被「屋顶」先吃掉）。
ROOF_RANKS = (
    (3, re.compile(r"(?:机房|楼梯间|电梯间|水箱间?)(?:层)?屋(?:顶|面)|小屋面|出屋面.*屋(?:顶|面)")),
    (2, re.compile(r"机房层|电梯机房|楼梯间层|出屋面层|水箱间")),
    (1, re.compile(r"屋顶|屋面|顶层平面")),
)
NOT_PLAN_TITLE = re.compile(r"立面|剖面|详图|大样|节点|轴测|效果")
ROOF_LABELS = {1: "屋顶层", 2: "机房层", 3: "机房层屋顶"}


def roof_rank(label):
    """图名 → 顶部楼层的次序（1 屋顶层、2 机房层、3 机房屋顶），不是这类图名返回 None。"""
    text = (label or "").strip()
    if not text or NOT_PLAN_TITLE.search(text) or parse_level(text) is not None:
        return None
    for rank, pattern in ROOF_RANKS:
        if pattern.search(text):
            return rank
    return None


def frame_kind(label):
    # 仅凭明确图名自动选择。未知图框、多个楼层、深化详图均不应被静默忽略。
    title = re.sub(r'\s+', '', label or '')
    if re.search(r'立面|剖面', title):
        return 'unknown' if '平面' in title else 'elevation'
    if re.search(r'总平面|屋顶|屋面|详图|大样|天花|吊顶|电气|照明|给排水|铺装|布置|消防|疏散|拆除', title):
        return 'unknown'
    if re.search(r'平面图', title):
        return 'plan'
    if re.search(r'目录|设计说明|门窗表|图例', title):
        return 'note'
    return 'unknown'


def frame_level(label):
    """图框图名 → 可读楼层标签（1F / B1 / 屋顶层 / 标准层），识别不出返回 None。"""
    text = re.sub(r'\s+', '', label or '')
    if not text:
        return None
    level = parse_level(text)
    if level is not None:
        return f"B{abs(level)}" if level < 0 else f"{level}F"
    rank = roof_rank(text)
    if rank is not None:
        return ROOF_LABELS[rank]
    if "标准层" in text:
        return "标准层"
    match = re.search(r"(?:^|[^A-Za-z])B\s*(\d+)(?:[^0-9]|$)", text, re.I)
    if match:
        return f"B{int(match.group(1))}"
    match = re.search(r"(\d+)\s*F(?![A-Za-z])", text, re.I)
    if match:
        return f"{int(match.group(1))}F"
    return None


REVISION_PATTERNS = (
    re.compile(r"(?:修订|修改|版次|版本)\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9._\-]*|[一二三四五六七八九十]+)"),
    re.compile(r"\brev(?:ision)?\.?\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9._\-]*)", re.I),
    re.compile(r"第\s*([0-9一二三四五六七八九十]+)\s*版"),
    re.compile(r"([A-Za-z0-9]+)\s*版"),
    re.compile(r"(?<![A-Za-z])(V\s*\d+(?:\.\d+)*)\b", re.I),
)


def frame_revision(label):
    """图框图名 → 修订号（如 A / B / 2 / V1.2），没有明确标注返回 None。"""
    text = re.sub(r'\s+', ' ', label or '').strip()
    if not text:
        return None
    for pattern in REVISION_PATTERNS:
        match = pattern.search(text)
        if match:
            value = match.group(1)
            return value.upper() if value.isascii() else value
    return None


DRAWING_NO_LABEL = re.compile(r"(?:图号|图纸编号|图档编号|图幅号)\s*[:：]?\s*")
SCALE_LABEL = re.compile(r"比例\s*[:：]?\s*")
DATE_LABEL = re.compile(r"(?:日期|出图日期)\s*[:：]?\s*")
SCALE_VALUE = re.compile(r"1\s*[:：]\s*\d+(?:\.\d+)?")
DATE_VALUE = re.compile(r"(20\d{2})\s*[-./年]\s*(\d{1,2})(?:\s*[-./月]\s*(\d{1,2})\s*日?)?")


def _clean_text(value):
    return re.sub(r"\s+", " ", str(value or "")).strip(" :：")


def _near_title_value(label_text, texts):
    """在图签标签右侧同一行或下方同一列找最近的非空文字。"""
    lx, ly = label_text.get("anchor") or (None, None)
    if lx is None:
        return None
    height = float(label_text.get("height") or 0) or 1.0
    best = None
    for text in texts:
        if text is label_text:
            continue
        x, y = text.get("anchor") or (None, None)
        if x is None:
            continue
        dx, dy = x - lx, y - ly
        if dx > 0 and abs(dy) <= max(height * 1.5, 1e-6):
            score = dx / max(height, 1e-6)
        elif dy < 0 and abs(dx) <= max(height * 2.0, 1e-6):
            score = abs(dy) / max(height, 1e-6) + 100
        else:
            continue
        value = _clean_text(text.get("text"))
        if not value:
            continue
        if best is None or score < best[0]:
            best = (score, value)
    return best[1] if best else None


def _normalize_scale(value):
    text = value.group(0) if hasattr(value, "group") else str(value)
    match = SCALE_VALUE.search(text)
    if not match:
        return None
    return match.group(0).replace("：", ":").replace(" ", "")


def _normalize_date(value):
    text = value.group(0) if hasattr(value, "group") else str(value)
    match = DATE_VALUE.search(text)
    if not match:
        return None
    year, month, day = match.group(1), int(match.group(2)), match.group(3)
    result = f"{year}-{month:02d}"
    if day:
        result += f"-{int(day):02d}"
    return result


def _labelled_title_value(texts, label_pattern, value_pattern, normalize):
    for text in texts:
        raw = _clean_text(text.get("text"))
        if not raw:
            continue
        match = label_pattern.search(raw)
        if not match:
            continue
        tail = _clean_text(raw[match.end():])
        candidate = tail or _near_title_value(text, texts)
        if not candidate:
            continue
        if value_pattern is None:
            return candidate.split()[0] if " " in candidate else candidate
        found = value_pattern.search(candidate)
        if found:
            normalized = normalize(found)
            if normalized:
                return normalized
    return None


def frame_title_meta(frame_box, texts):
    """从图框内的图签文字提取图号、比例、日期；没有明确标注时尽量保守地留空。"""
    inside = [
        text
        for text in (texts or [])
        if text.get("anchor") and cad_core.point_in_bbox(text["anchor"], frame_box)
    ]
    drawing_no = _labelled_title_value(inside, DRAWING_NO_LABEL, None, None)
    scale = _labelled_title_value(inside, SCALE_LABEL, SCALE_VALUE, _normalize_scale)
    date = _labelled_title_value(inside, DATE_LABEL, DATE_VALUE, _normalize_date)
    if scale is None:
        values = {
            _normalize_scale(match)
            for text in inside
            for match in SCALE_VALUE.finditer(_clean_text(text.get("text")))
        }
        values.discard(None)
        if len(values) == 1:
            scale = next(iter(values))
    if date is None:
        values = {
            _normalize_date(match)
            for text in inside
            for match in DATE_VALUE.finditer(_clean_text(text.get("text")))
        }
        values.discard(None)
        if len(values) == 1:
            date = next(iter(values))
    return {"drawing_no": drawing_no, "scale": scale, "date": date}


def select_plan_frame(plans):
    """从候选图框里挑唯一明确的建筑平面，返回 (frame_id, 理由)。

    只有「恰好一个平面图框且没有未知图框」时才自动选；其余情况返回 (None, 不选的理由)。
    """
    if not plans:
        return None, "未识别到图框"
    kinds = [(plan, frame_kind(plan.get("label"))) for plan in plans]
    plans_only = [plan for plan, kind in kinds if kind == "plan"]
    unknown = [plan for plan, kind in kinds if kind == "unknown"]
    if len(plans_only) == 1 and not unknown:
        plan = plans_only[0]
        reason = "唯一图种为平面且无未知图框"
        details = []
        if plan.get("floor"):
            details.append("楼层 %s" % plan["floor"])
        if plan.get("revision"):
            details.append("修订 %s" % plan["revision"])
        if details:
            reason += "（%s）" % "，".join(details)
        return plan.get("frame"), reason
    if not plans_only:
        return None, "没有识别为平面图的图框"
    if len(plans_only) > 1:
        return None, "存在 %d 个平面图框，需要人工指定" % len(plans_only)
    return None, "存在 %d 个未知图框，不能自动确认" % len(unknown)


def single_plan_frame(plans):
    frame, _reason = select_plan_frame(plans)
    return frame


def _center(box):
    return ((box[0] + box[2]) / 2.0, (box[1] + box[3]) / 2.0)


def _record_in_frame(frame_box, record_box):
    if not record_box:
        return False
    cx, cy = _center(record_box)
    return frame_box[0] <= cx <= frame_box[2] and frame_box[1] <= cy <= frame_box[3]


def describe_plans(collected, records=None, source=None):
    """列出顶层图框：编号、图名、图种、楼层、修订号、尺寸、框内图元数与主要图层。

    records 为 None 时只给图名、元数据与尺寸（不做整图离散，列清单很快）。
    """
    frames = cad_core.top_level_frames(collected)
    texts = collected.get("texts") or []
    plans = []
    for index, frame in enumerate(frames, start=1):
        box = frame["bbox"]
        label = frame.get("label") or frame.get("largestText") or ""
        inside_texts = [text for text in texts if cad_core.point_in_bbox(text["anchor"], box)]
        title_meta = frame_title_meta(box, texts)
        plan = {
            "index": index,
            "frame": frame["id"],
            "label": label,
            "kind": frame_kind(label),
            "floor": frame_level(label),
            "revision": frame_revision(label),
            "drawing_no": title_meta["drawing_no"],
            "scale": title_meta["scale"],
            "date": title_meta["date"],
            "bbox": [round(value, 1) for value in box],
            "size": [round(box[2] - box[0], 1), round(box[3] - box[1], 1)],
            "texts": len(inside_texts),
        }
        if source is not None:
            plan["source"] = str(source)
        if records is not None:
            inside = [record for record in records if _record_in_frame(box, record.get("bbox"))]
            plan["entities"] = len(inside)
            counts = {}
            for record in inside:
                counts[record["layer"]] = counts.get(record["layer"], 0) + 1
            plan["layers"] = dict(sorted(counts.items(), key=lambda item: -item[1])[:6])
        plans.append(plan)
    chosen, reason = select_plan_frame(plans)
    for plan in plans:
        plan["auto_selected"] = plan["frame"] == chosen
        plan["selection_reason"] = reason if plan["frame"] == chosen else None
    return plans


KIND_LABELS = {"plan": "平面", "elevation": "立面/剖面", "note": "目录/说明/门窗表", "unknown": "未知"}


def format_plan_list(plans, *, with_layers=True):
    if not plans:
        return "没有识别到图框：整张图按一个平面处理，可直接提取。"
    lines = []
    source = next((plan.get("source") for plan in plans if plan.get("source")), None)
    if source:
        lines.append(f"来源：{source}")
    lines.append(f"候选平面（共 {len(plans)} 个图框，按阅读顺序编号）：")
    for plan in plans:
        width, height = plan["size"]
        parts = [
            f"{plan['index']:>2d}.",
            f"{plan.get('label') or '（未识别图名）'}",
            f"[{KIND_LABELS.get(plan.get('kind'), '未知')}]",
            f"{width / 1000:.1f}×{height / 1000:.1f} m",
            f"文字 {plan['texts']} 条",
        ]
        if plan.get("floor"):
            parts.append(f"楼层 {plan['floor']}")
        if plan.get("revision"):
            parts.append(f"修订 {plan['revision']}")
        if plan.get("drawing_no"):
            parts.append(f"图号 {plan['drawing_no']}")
        if plan.get("scale"):
            parts.append(f"比例 {plan['scale']}")
        if plan.get("date"):
            parts.append(f"日期 {plan['date']}")
        if "entities" in plan:
            parts.append(f"图元 {plan['entities']} 个")
        lines.append("  " + "  ".join(parts))
        if plan.get("auto_selected") and plan.get("selection_reason"):
            lines.append(f"      自动选择：{plan['selection_reason']}")
        if with_layers and plan.get("layers"):
            top = "、".join(f"{name}({count})" for name, count in plan["layers"].items())
            lines.append(f"      图层：{top}")
    lines.append("用 --frame N 选择其中一个平面，例如 --frame 3。")
    return "\n".join(lines)
