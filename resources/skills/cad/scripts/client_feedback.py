#!/usr/bin/env python3
"""客户意见自动整改：把聊天截图/纪要/PDF 批注转成可定位修改项，合并重复意见、单列互斥要求并生成前后对照。

用法：
  python client_feedback.py --input 意见.json --plan plan.json --out ledger.json --report 对照表.md
  python client_feedback.py --pdf 批注.pdf --plan plan.json --out ledger.json --report 对照表.md

输入 JSON（design-agent/client-feedback-input@1）：
  {
    "items": [
      {"source": "chat_screenshot", "text": "[客厅] 把沙发背景墙换成木饰面", "page": 2, "rect": [10, 20, 200, 80]},
      {"source": "minutes", "text": "主卧：保留衣柜，不要拆"},
      {"source": "pdf_annotation", "text": "厨房门改为推拉门", "page": 4, "rect": [100, 120, 300, 180]}
    ]
  }
也接受纯文本文件（每行一条意见，可用「[客厅]」「主卧：」指定位置）。
--pdf 直接用 pypdf 读取 PDF 批注（FreeText / 高亮 / 便签等），保留页码、矩形、批注类型与作者。
输出 schema 为 design-agent/client-feedback@1，report 为 Markdown 整改前后对照表。
"""
import argparse
import json
import re
import sys
from pathlib import Path

SCHEMA = "design-agent/client-feedback@1"
INPUT_SCHEMA = "design-agent/client-feedback-input@1"

SOURCE_LABELS = {
    "chat": "聊天记录",
    "chat_screenshot": "聊天截图",
    "minutes": "会议纪要",
    "pdf_annotation": "PDF 批注",
    "site": "现场记录",
    "other": "其他",
}

ACTION_PATTERNS = [
    ("remove", re.compile(r"拆除|拆掉|删除|去掉|取消|不要|不需要|拿掉|移除|封闭")),
    ("keep", re.compile(r"保留|不改|维持|保持|沿用|不动")),
    ("enlarge", re.compile(r"扩大|加大|加宽|加高|提高|放大|改大")),
    ("shrink", re.compile(r"缩小|减小|降低|减少|改小|压低")),
    ("move", re.compile(r"移动|挪动|挪到|移位|调整位置|移到|搬到")),
    ("add", re.compile(r"新增|增加|加装|补充|添加|加一个|加个|增设")),
    ("replace", re.compile(r"更换|换成|改为|改成|替换|改用|采用|使用")),
]
TARGET_WORDS = (
    "背景墙", "电视墙", "吊顶", "地板", "地砖", "墙面", "开关", "插座", "灯具",
    "衣柜", "书柜", "鞋柜", "橱柜", "岛台", "沙发", "餐桌", "床", "门", "窗", "墙",
    "厨房", "卫生间", "客厅", "餐厅", "主卧", "次卧", "卧室", "阳台", "玄关", "书房",
    "颜色", "材料", "风格", "预算",
)
ACTION_LABELS = {
    "remove": "删除/取消",
    "keep": "保留",
    "enlarge": "放大/提高",
    "shrink": "缩小/降低",
    "move": "移位",
    "add": "增加",
    "replace": "更换/改为",
    "modify": "调整",
}
CONFLICT_PAIRS = {
    frozenset(("keep", "remove")): "一方要求保留，另一方要求删除/取消",
    frozenset(("keep", "replace")): "一方要求保留现状，另一方要求更换",
    frozenset(("enlarge", "shrink")): "一方要求放大/提高，另一方要求缩小/降低",
    frozenset(("add", "remove")): "一方要求增加，另一方要求删除/取消",
}


def _norm(text):
    return re.sub(r"[\s，。；;,.!！?？、：:\[\]【】（）()\"'“”‘’]+", "", str(text or "")).lower()


def _centroid(poly):
    if not isinstance(poly, list) or not poly:
        return None
    points = []
    for point in poly:
        if isinstance(point, (list, tuple)) and len(point) >= 2:
            try:
                points.append((float(point[0]), float(point[1])))
            except (TypeError, ValueError):
                continue
    if not points:
        return None
    return [round(sum(p[0] for p in points) / len(points), 1), round(sum(p[1] for p in points) / len(points), 1)]


def _plan_rooms(plan):
    rooms = []
    for room in (plan or {}).get("rooms") or []:
        if not isinstance(room, dict):
            continue
        name = str(room.get("name") or "").strip()
        if not name:
            continue
        area = room.get("area_m2")
        if area is None and isinstance(room.get("polygon"), list):
            try:
                import plan_geom as pg
                area = round(pg.polygon_area(room["polygon"]) / 1e6, 2)
            except Exception:
                area = None
        rooms.append({
            "id": room.get("id"),
            "name": name,
            "area_m2": area,
            "center_mm": _centroid(room.get("polygon")),
        })
    return rooms


def _find_room(rooms, text):
    best = None
    for room in rooms:
        name = room["name"]
        if name and name in text:
            if best is None or len(name) > len(best["name"]):
                best = room
    return best


def _parse_location(raw_text, item, rooms):
    explicit = str(item.get("location") or "").strip()
    bracket = re.search(r"[\[【]([^\]】]{1,20})[\]】]", raw_text)
    prefix = re.match(r"^\s*([^：:，,。]{1,20})[：:]\s*", raw_text)
    candidate = explicit or (bracket.group(1).strip() if bracket else "") or (prefix.group(1).strip() if prefix else "")
    room = None
    if candidate:
        room = next((r for r in rooms if r["name"] == candidate), None)
        if room is None:
            room = next((r for r in rooms if candidate in r["name"] or r["name"] in candidate), None)
    if room is None:
        room = _find_room(rooms, raw_text)
    if room:
        return {
            "room_id": room.get("id"),
            "room_name": room.get("name"),
            "area_m2": room.get("area_m2"),
            "center_mm": room.get("center_mm"),
            "raw": candidate or room.get("name"),
            "locatable": True,
        }
    return {
        "room_id": None,
        "room_name": None,
        "area_m2": None,
        "center_mm": None,
        "raw": candidate or None,
        "locatable": bool(candidate),
    }


def _detect_action(text):
    for action, pattern in ACTION_PATTERNS:
        if pattern.search(text):
            return action
    return "modify"


def _detect_target(text):
    # 取最靠前出现的对象词，避免“客厅背景墙”被误判成“客厅”
    hits = []
    for word in TARGET_WORDS:
        index = text.find(word)
        if index >= 0:
            hits.append((index, -len(word), word))
    if not hits:
        return ""
    hits.sort()
    return hits[0][2]


def _clean_requirement(text):
    value = str(text or "").strip()
    value = re.sub(r"^\s*[\[【][^\]】]{1,20}[\]】]\s*", "", value)
    value = re.sub(r"^\s*[^：:，,。]{1,20}[：:]\s*", "", value)
    return value.strip()


def build_ledger(items, plan=None, default_source="other"):
    rooms = _plan_rooms(plan)
    normalized = []
    for index, raw_item in enumerate(items or []):
        if isinstance(raw_item, str):
            raw_item = {"text": raw_item}
        if not isinstance(raw_item, dict):
            continue
        text = str(raw_item.get("text") or raw_item.get("content") or "").strip()
        if not text:
            continue
        source = str(raw_item.get("source") or default_source)
        source = source if source in SOURCE_LABELS else "other"
        requirement = _clean_requirement(text)
        action = _detect_action(requirement)
        target = _detect_target(requirement)
        location = _parse_location(text, raw_item, rooms)
        source_ref = {
            "source": source,
            "source_label": SOURCE_LABELS.get(source, "其他"),
            "text": text,
            "page": raw_item.get("page"),
            "rect": raw_item.get("rect"),
            "file": raw_item.get("file"),
            "timestamp": raw_item.get("timestamp"),
            "annotation_type": raw_item.get("annotation_type"),
            "author": raw_item.get("author"),
        }
        normalized.append({
            "index": index,
            "raw": raw_item,
            "text": text,
            "source": source,
            "source_ref": source_ref,
            "action": action,
            "action_label": ACTION_LABELS.get(action, action),
            "target": target,
            "requirement": requirement,
            "location": location,
            "before": raw_item.get("before"),
            "after": raw_item.get("after"),
            "status": raw_item.get("status") or "pending",
        })

    # 合并重复意见：同一位置、同一动作、同一对象且规范化文本一致
    merged = []
    index_by_key = {}
    for entry in normalized:
        loc_key = entry["location"].get("room_id") or entry["location"].get("room_name") or entry["location"].get("raw") or ""
        key = (loc_key, entry["action"], entry["target"], _norm(entry["requirement"]))
        if key in index_by_key:
            target_entry = merged[index_by_key[key]]
            target_entry["merged_from"].append(entry["source_ref"])
            if entry["raw"].get("before") and not target_entry.get("before"):
                target_entry["before"] = entry["raw"]["before"]
            if entry["raw"].get("after") and not target_entry.get("after"):
                target_entry["after"] = entry["raw"]["after"]
            continue
        index_by_key[key] = len(merged)
        merged.append({
            "source": entry["source"],
            "source_label": SOURCE_LABELS.get(entry["source"], "其他"),
            "source_ref": entry["source_ref"],
            "merged_from": [],
            "raw_text": entry["text"],
            "requirement": entry["requirement"],
            "action": entry["action"],
            "action_label": entry["action_label"],
            "target": entry["target"],
            "location": entry["location"],
            "before": entry["before"],
            "after": entry["after"],
            "status": entry["status"],
            "conflict_ids": [],
        })

    # 生成编号与整改前后对照
    for index, entry in enumerate(merged, start=1):
        entry["id"] = f"CF{index}"
        loc = entry["location"]
        if not entry.get("before"):
            if loc.get("room_name"):
                area = f"（{loc['area_m2']}㎡）" if loc.get("area_m2") is not None else ""
                entry["before"] = f"{loc['room_name']}{area}现状"
            else:
                entry["before"] = "现状未注明"
        if not entry.get("after"):
            entry["after"] = entry["requirement"]
        entry["locatable"] = bool(loc.get("locatable"))

    # 互斥要求：同一位置、同一对象但动作/结果相反，不自动合并，单独列出
    conflicts = []
    for left_index, left in enumerate(merged):
        left_loc = left["location"].get("room_id") or left["location"].get("room_name") or left["location"].get("raw") or ""
        for right in merged[left_index + 1:]:
            right_loc = right["location"].get("room_id") or right["location"].get("room_name") or right["location"].get("raw") or ""
            if not left_loc or left_loc != right_loc:
                continue
            same_target = bool(left["target"] and right["target"] and left["target"] == right["target"])
            if not same_target:
                continue
            reason = CONFLICT_PAIRS.get(frozenset((left["action"], right["action"])))
            if reason is None and left["action"] == right["action"] == "replace":
                if _norm(left["after"]) != _norm(right["after"]):
                    reason = "同一位置对同一对象提出不同替换要求"
            if reason is None:
                continue
            conflict = {
                "id": f"X{len(conflicts) + 1}",
                "items": [left["id"], right["id"]],
                "location": left["location"],
                "target": left["target"],
                "reason": reason,
                "left": {"id": left["id"], "requirement": left["requirement"], "action": left["action_label"]},
                "right": {"id": right["id"], "requirement": right["requirement"], "action": right["action_label"]},
                "resolution": "需客户确认取舍，确认前不得同时执行",
            }
            conflicts.append(conflict)
            for entry in (left, right):
                if conflict["id"] not in entry["conflict_ids"]:
                    entry["conflict_ids"].append(conflict["id"])

    return {
        "schema": SCHEMA,
        "input_schema": INPUT_SCHEMA,
        "items": merged,
        "conflicts": conflicts,
        "summary": {
            "total_raw": len(normalized),
            "total_items": len(merged),
            "merged_duplicates": len(normalized) - len(merged),
            "conflicts": len(conflicts),
            "locatable": sum(1 for item in merged if item["locatable"]),
            "pending": sum(1 for item in merged if item["status"] != "done"),
        },
    }


def render_report(ledger, title="客户意见整改前后对照表"):
    lines = [f"# {title}", ""]
    summary = ledger.get("summary") or {}
    lines.append(
        f"- 原始意见 {summary.get('total_raw', 0)} 条，合并重复后 {summary.get('total_items', 0)} 项"
        f"（合并 {summary.get('merged_duplicates', 0)} 条），可定位 {summary.get('locatable', 0)} 项，"
        f"互斥要求 {summary.get('conflicts', 0)} 组。"
    )
    lines.append("")
    lines.append("## 整改前后对照")
    lines.append("")
    lines.append("| 编号 | 来源 | 位置 | 动作 | 整改前 | 整改后 | 状态 | 冲突 |")
    lines.append("| --- | --- | --- | --- | --- | --- | --- | --- |")
    for item in ledger.get("items") or []:
        loc = item.get("location") or {}
        loc_text = loc.get("room_name") or loc.get("raw") or "未定位"
        if loc.get("center_mm"):
            loc_text += f" @({loc['center_mm'][0]}, {loc['center_mm'][1]})"
        source_text = item.get("source_label") or "其他"
        if item.get("merged_from"):
            source_text += f"（合并 {len(item['merged_from'])} 条）"
        lines.append(
            "| {id} | {source} | {loc} | {action} | {before} | {after} | {status} | {conflict} |".format(
                id=item["id"],
                source=source_text.replace("|", "/"),
                loc=loc_text.replace("|", "/"),
                action=item.get("action_label") or item.get("action"),
                before=str(item.get("before") or "").replace("|", "/").replace("\n", " "),
                after=str(item.get("after") or "").replace("|", "/").replace("\n", " "),
                status=item.get("status") or "pending",
                conflict="、".join(item.get("conflict_ids") or []) or "—",
            )
        )
    conflicts = ledger.get("conflicts") or []
    if conflicts:
        lines.append("")
        lines.append("## 互斥要求（需客户确认，确认前不得同时执行）")
        for conflict in conflicts:
            lines.append(
                f"- {conflict['id']}（{conflict['location'].get('room_name') or conflict['location'].get('raw') or '未定位'} / {conflict['target']}）："
                f"{conflict['left']['id']}「{conflict['left']['requirement']}」 vs "
                f"{conflict['right']['id']}「{conflict['right']['requirement']}」—— {conflict['reason']}。{conflict['resolution']}"
            )
    merged_items = [item for item in ledger.get("items") or [] if item.get("merged_from")]
    if merged_items:
        lines.append("")
        lines.append("## 已合并的重复意见")
        for item in merged_items:
            sources = "；".join(ref.get("text", "") for ref in item["merged_from"])
            lines.append(f"- {item['id']} 合并 {len(item['merged_from'])} 条重复来源：{sources}")
    return "\n".join(lines) + "\n"



def extract_pdf_annotations(path):
    """用 pypdf 读取 PDF 批注，转成 client_feedback 输入条目（页码 1 起，保留矩形与批注类型）。"""
    try:
        from pypdf import PdfReader
    except ImportError as error:
        raise RuntimeError("读取 PDF 批注需要 pypdf，请安装 pypdf 后重试") from error
    reader = PdfReader(str(path))
    items = []
    source_file = str(Path(path).resolve())
    for page_number, page in enumerate(reader.pages, start=1):
        annotations = page.get("/Annots") or []
        try:
            annotations = annotations.get_object()
        except Exception:
            pass
        for annotation in annotations or []:
            try:
                obj = annotation.get_object() if hasattr(annotation, "get_object") else annotation
            except Exception:
                continue
            if not isinstance(obj, dict):
                continue
            subtype = str(obj.get("/Subtype") or "").lstrip("/")
            content = obj.get("/Contents")
            try:
                content = content.get_object() if hasattr(content, "get_object") else content
            except Exception:
                pass
            text = str(content or "").strip()
            if not text:
                subject = obj.get("/Subj") or obj.get("/T") or ""
                try:
                    subject = subject.get_object() if hasattr(subject, "get_object") else subject
                except Exception:
                    pass
                text = str(subject or "").strip()
            if not text:
                continue
            rect = None
            raw_rect = obj.get("/Rect")
            if raw_rect is not None:
                try:
                    rect = [round(float(value), 2) for value in list(raw_rect)]
                except (TypeError, ValueError):
                    rect = None
            author = obj.get("/T") or obj.get("/Author")
            try:
                author = author.get_object() if hasattr(author, "get_object") else author
            except Exception:
                pass
            item = {
                "source": "pdf_annotation",
                "text": text,
                "page": page_number,
                "file": source_file,
                "annotation_type": subtype,
            }
            if rect:
                item["rect"] = rect
            if author:
                item["author"] = str(author)
            items.append(item)
    return items

def load_input(path):
    raw = Path(path).read_text(encoding="utf-8-sig")
    try:
        data = json.loads(raw)
    except ValueError:
        lines = [line.strip() for line in raw.splitlines() if line.strip() and not line.strip().startswith("#")]
        return {"items": [{"source": "minutes", "text": line} for line in lines]}
    if isinstance(data, list):
        return {"items": data}
    if isinstance(data, dict) and isinstance(data.get("items"), list):
        return data
    if isinstance(data, dict) and isinstance(data.get("text"), str):
        return {"items": [data]}
    return {"items": []}


def main():
    parser = argparse.ArgumentParser(description="客户意见自动整改台账与前后对照")
    parser.add_argument("--input", help="意见 JSON 或纯文本（每行一条）")
    parser.add_argument("--pdf", action="append", default=[], help="PDF 批注文件路径（可重复）")
    parser.add_argument("--plan", help="plan.json，用于把意见定位到房间与坐标")
    parser.add_argument("--out", help="输出台账 JSON")
    parser.add_argument("--report", help="输出 Markdown 对照表")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    args = parser.parse_args()
    if not args.input and not args.pdf:
        print("ERROR: 需要提供 --input 或 --pdf", file=sys.stderr)
        return 2
    try:
        items = []
        default_source = "other"
        if args.input:
            data = load_input(args.input)
            items.extend(data.get("items") or [])
            default_source = data.get("default_source") or "other"
        for pdf_path in args.pdf:
            items.extend(extract_pdf_annotations(pdf_path))
        plan = json.loads(Path(args.plan).read_text(encoding="utf-8-sig")) if args.plan else None
    except (OSError, ValueError, RuntimeError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 2
    ledger = build_ledger(items, plan, default_source)
    if args.out:
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(ledger, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    report_text = render_report(ledger)
    if args.report:
        report_path = Path(args.report)
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(report_text, encoding="utf-8")
    if args.json:
        print(json.dumps(ledger, ensure_ascii=False, indent=2))
    else:
        print(report_text)
        if args.out:
            print(f"- 台账已写入 {Path(args.out).resolve()}")
        if args.report:
            print(f"- 对照表已写入 {Path(args.report).resolve()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
