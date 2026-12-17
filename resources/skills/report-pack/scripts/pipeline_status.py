#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""检查方案汇报包七个阶段的产物，告诉智能体下一步该做什么。

只读，不改任何文件。用于「全套交付」的中断续跑：先跑本脚本，从 nextStage
开始，已完成的阶段不要重做。

用法：
    python pipeline_status.py --dir .design-agent/report
    python pipeline_status.py --dir .design-agent/report --plan 户型.plan.json --profile project.json
    python pipeline_status.py --dir .design-agent/report --require-all   # 不齐时退出码 1
    python pipeline_status.py --dir .design-agent/report --with-quote    # 同时要求报价单

默认出工程量（第 4 阶段），报价可选；用户明确要报价时才加 --with-quote。

约定（与 report-pack 技能一致）：
    1 资料与档案   project.json（或 --profile 指向的文件）
    2 平面数据     plan.json（或 --plan 指向的文件）
    3 规范初查     *codecheck*.json（建议同名 .png）
    4 工程量       quantity*.json 或 quote*.json；要报价时另需 quote*.xlsx
    5 风格意向     moodboard.*
    6 效果图       renders/ 下的图片
    7 组装汇报     deck.json + .pptx / .html
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from decimal import InvalidOperation
import os
import sys
import zipfile
import re
from pathlib import Path

CAD_SCRIPTS = Path(__file__).resolve().parents[2] / "cad" / "scripts"
if str(CAD_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(CAD_SCRIPTS))

from plan_pricing import amount_sum, fee_amount, line_amount  # noqa: E402


IMAGE_EXTS = {'.png', '.jpg', '.jpeg', '.webp'}

STAGES = [
    (1, '资料与档案', '确认项目类型、面积、风格、预算与硬约束，写入 project.json'),
    (2, '平面数据', '从图纸提取 plan.json，确认层高、门高等默认值'),
    (3, '规范初查', '跑 plan_codecheck，对不满足项检索现行条文核对'),
    (4, '工程量（报价可选）', 'plan_quantity 出工程量；要报价时再加单价表出报价单'),
    (5, '风格意向', '出 moodboard，按项目档案定风格与主材'),
    (6, '效果图', '出 3–5 个关键空间的效果图，每张过 review_image'),
    (7, '组装汇报', '写 deck.json，生成 PPT 和/或单文件网页并校验')
]


def _valid(path: Path, after: float = 0) -> bool:
    # 只将能读回且不早于输入的产物计入进度。
    try:
        if not path.is_file() or not path.stat().st_size or path.stat().st_mtime < after:
            return False
        ext = path.suffix.lower()
        if ext == '.json':
            obj = json.loads(path.read_text(encoding='utf-8-sig'))
            return isinstance(obj, dict) and bool(obj)
        if ext in IMAGE_EXTS:
            from PIL import Image
            with Image.open(path) as image:
                image.verify()
            return True
        if ext in ('.pptx', '.xlsx'):
            main, part = ('ppt/presentation.xml', 'ppt/slides/slide') if ext == '.pptx' else ('xl/workbook.xml', 'xl/worksheets/sheet')
            with zipfile.ZipFile(path) as archive:
                return (archive.testzip() is None and '[Content_Types].xml' in archive.namelist()
                        and bool(archive.read(main).strip()) and any(
                            re.fullmatch(part + r'\d+\.xml', name) and archive.read(name).strip()
                            for name in archive.namelist()))
        if ext == '.html':
            body = re.search(r'<body\b[^>]*>(.*?)</body>', path.read_text(encoding='utf-8-sig'), re.I | re.S)
            return bool(body and body[1].strip())
    except (OSError, ValueError, SyntaxError, KeyError, RuntimeError, zipfile.BadZipFile):
        return False
    return False


def _images(folder: Path) -> list[Path]:
    if not folder.is_dir():
        return []
    return [p for p in folder.iterdir() if p.suffix.lower() in IMAGE_EXTS and _valid(p)]


def _glob_any(folder: Path, patterns: list[str], after: float = 0, accept=None) -> list[Path]:
    hits: list[Path] = []
    seen: set[Path] = set()
    for pattern in patterns:
        for path in sorted(folder.glob(pattern)):
            if path not in seen and _valid(path, after) and (accept is None or accept(path)):
                seen.add(path)
                hits.append(path)
    return hits


def _load_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError, SyntaxError):
        return None


def _sha256(path: Path) -> str | None:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


def _same_path(a: Path | None, b: Path | None) -> bool:
    if a is None or b is None:
        return False
    return os.path.normcase(str(a.resolve())) == os.path.normcase(str(b.resolve()))


def _resolve_ref(ref, base_dir: Path) -> Path | None:
    if not ref:
        return None
    p = Path(str(ref))
    return p if p.is_absolute() else (base_dir / p).resolve()


def _plan_height(plan: dict) -> tuple[float | None, str, str]:
    storey = plan.get("storey") or {}
    height = storey.get("height") if isinstance(storey, dict) else None
    source = storey.get("height_source") if isinstance(storey, dict) else None
    status = storey.get("height_status") if isinstance(storey, dict) else None
    if not source:
        legacy_default = any(
            str(note).startswith("层高 ") and "为默认值" in str(note)
            for note in (plan.get("assumptions") or [])
        )
        source = "default" if legacy_default else "plan"
    if status not in ("confirmed", "pending"):
        confirmed = source != "default" or (plan.get("review") or {}).get("status") == "confirmed"
        status = "confirmed" if confirmed else "pending"
    return (float(height) if isinstance(height, (int, float)) else None), source, status


def _effective_height(plan: dict, profile: dict) -> tuple[float | None, str]:
    plan_h, _plan_src, plan_status = _plan_height(plan or {})
    prof_h = profile.get("storey_height_mm") if isinstance(profile, dict) else None
    prof_src = (profile.get("storey_height_source") if isinstance(profile, dict) else None) or (
        "user" if isinstance(prof_h, (int, float)) else None
    )
    prof_status = (profile.get("storey_height_status") if isinstance(profile, dict) else None) or (
        "confirmed" if isinstance(prof_h, (int, float)) else "pending"
    )
    if isinstance(prof_h, (int, float)) and prof_src != "default":
        same_as_plan = plan_h is not None and abs(float(plan_h) - float(prof_h)) <= 0.5
        if prof_src == "plan" and plan_h is not None and plan_status == "confirmed" and same_as_plan:
            return plan_h, "confirmed"
        conflict = plan_h is not None and not same_as_plan
        return float(prof_h), ("pending" if conflict else prof_status)
    if plan_h is not None:
        return plan_h, plan_status
    return None, "pending"


def _height_matches(height, status, expected_height, expected_status) -> bool:
    # 层高确认状态是当前版本产物的必需字段：缺状态说明是旧格式或被删改的产物，不能按兼容放行
    if status not in ("confirmed", "pending") or status != expected_status:
        return False
    if expected_height is not None:
        if not isinstance(height, (int, float)) or abs(float(height) - float(expected_height)) > 0.5:
            return False
    return True


def _quote_version(path: Path) -> dict | None:
    """读取报价单隐藏的 _version 表；缺失或损坏返回 None。"""
    try:
        from openpyxl import load_workbook
    except ImportError:
        return None
    try:
        wb = load_workbook(path, read_only=True, data_only=True)
        try:
            if "_version" not in wb.sheetnames:
                return None
            meta: dict = {}
            for row in wb["_version"].iter_rows(values_only=True):
                if row and len(row) >= 2 and row[0] is not None:
                    meta[str(row[0])] = row[1]
            return meta
        finally:
            wb.close()
    except Exception:
        return None


def _quote_content(path: Path) -> dict | None:
    """读取报价单里的实际报价明细，用于核验确实有报价内容且与工程量 JSON 一致。"""
    try:
        from openpyxl import load_workbook
    except ImportError:
        return None
    try:
        wb = load_workbook(path, read_only=True, data_only=False)
        try:
            if "报价单" not in wb.sheetnames:
                return None
            rows = list(wb["报价单"].iter_rows(values_only=True))
        finally:
            wb.close()
    except Exception:
        return None

    header_idx = None
    cols: dict[str, int] = {}
    for idx, row in enumerate(rows):
        vals = [str(v).strip() if v is not None else "" for v in row]
        if "项目" in vals and "单价" in vals and "工程量" in vals:
            header_idx = idx
            for i, v in enumerate(vals):
                if v in ("分类", "编号", "项目", "规格", "单位", "工程量", "损耗率", "单价", "金额"):
                    cols[v] = i
            break
    if header_idx is None:
        return None

    def cell(row, name):
        i = cols.get(name)
        return row[i] if i is not None and i < len(row) else None

    def num(value):
        if value is None or value == "":
            return None
        try:
            return float(value)
        except (TypeError, ValueError):
            return None

    lines: list[dict] = []
    fees: list[dict] = []
    subtotal_seen = False
    subtotal_row = None
    subtotal_formula = ""
    total_label = None
    total_formula = ""
    for row_no, row in enumerate(rows[header_idx + 1:], start=header_idx + 2):
        if not row or all(v is None for v in row):
            break
        raw_name = cell(row, "项目")
        name = str(raw_name).strip() if raw_name is not None else ""
        if name.startswith("直接费小计"):
            subtotal_seen = True
            subtotal_row = row_no
            subtotal_formula = str(cell(row, "金额") or "")
            continue
        if not subtotal_seen:
            if not name:
                continue
            qty = num(cell(row, "工程量"))
            price = num(cell(row, "单价"))
            if qty is None or price is None:
                return None
            lines.append({
                "row_no": row_no,
                "category": str(cell(row, "分类") or ""),
                "code": str(cell(row, "编号") or ""),
                "name": name,
                "spec": str(cell(row, "规格") or ""),
                "unit": str(cell(row, "单位") or ""),
                "qty": qty,
                "waste": num(cell(row, "损耗率")) or 0.0,
                "price": price,
                "amount_formula": str(cell(row, "金额") or ""),
            })
        else:
            if not name:
                continue
            rate = num(cell(row, "损耗率"))
            if rate is not None and cell(row, "金额") is not None:
                fees.append({
                    "row_no": row_no,
                    "name": name,
                    "rate": rate,
                    "formula": str(cell(row, "金额") or ""),
                })
            else:
                total_label = name
                total_formula = str(cell(row, "金额") or "")
    if not lines:
        return None
    return {
        "lines": lines,
        "fees": fees,
        "subtotal_row": subtotal_row,
        "subtotal_formula": subtotal_formula,
        "total_label": total_label,
        "total_formula": total_formula,
    }


def _quote_content_valid(content: dict) -> bool:
    """校验报价单公式链完整：明细金额公式、直接费小计、费用行、合计都按同一套口径联动。"""
    lines = content.get("lines") or []
    if not lines:
        return False
    first_row, last_row = lines[0]["row_no"], lines[-1]["row_no"]
    if [line["row_no"] for line in lines] != list(range(first_row, last_row + 1)):
        return False
    for line in lines:
        r = line["row_no"]
        if line.get("amount_formula") != f"=ROUND(F{r}*(1+G{r})*H{r},2)":
            return False
        line["computed_amount"] = line_amount(line["qty"], line["waste"], line["price"])
    subtotal = amount_sum(line["computed_amount"] for line in lines)
    content["computed_subtotal"] = subtotal
    if content.get("subtotal_row") is None:
        return False
    if content.get("subtotal_formula") != f"=SUM(I{first_row}:I{last_row})":
        return False
    amounts = [subtotal]
    for fee in content.get("fees") or []:
        r = fee["row_no"]
        if fee.get("formula") != f"=ROUND(I{content['subtotal_row']}*G{r},2)":
            return False
        fee["computed_amount"] = fee_amount(subtotal, fee["rate"])
        amounts.append(fee["computed_amount"])
    content["computed_total"] = amount_sum(amounts)
    expected_total_formula = f"=I{content['subtotal_row']}" + "".join(
        f"+I{fee['row_no']}" for fee in (content.get("fees") or [])
    )
    if content.get("total_formula") != expected_total_formula:
        return False
    return True


def _quote_content_matches(content: dict, quote: dict) -> bool:
    """Excel 报价明细与工程量 JSON 里的 quote 内容逐行核对（单价、工程量、损耗率、费用项）。"""
    expected_lines = quote.get("lines")
    if not isinstance(expected_lines, list) or len(expected_lines) != len(content["lines"]):
        return False

    def matches(value, actual):
        try:
            return math.isclose(float(value), actual, rel_tol=1e-14, abs_tol=1e-9)
        except (TypeError, ValueError, OverflowError):
            return False

    for expected, actual in zip(expected_lines, content["lines"]):
        if not isinstance(expected, dict):
            return False
        for key in ("category", "code", "name", "spec", "unit"):
            if str(expected.get(key) or "") != actual[key]:
                return False
        for key in ("qty", "waste", "price"):
            if not matches(expected.get(key, 0), actual[key]):
                return False
        if not matches(expected.get("amount"), actual["computed_amount"]):
            return False
    expected_fees = quote.get("fees") or []
    if not isinstance(expected_fees, list) or len(expected_fees) != len(content["fees"]):
        return False
    for expected, actual in zip(expected_fees, content["fees"]):
        if not isinstance(expected, dict) or str(expected.get("name") or "") != actual["name"]:
            return False
        if not matches(expected.get("rate"), actual["rate"]):
            return False
        if not matches(expected.get("amount"), actual["computed_amount"]):
            return False
    for key in ("subtotal", "total"):
        if not matches(quote.get(key), content["computed_" + key]):
            return False
    total_label = quote.get("totalLabel")
    if total_label and content["total_label"] != str(total_label):
        return False
    return True


def _plan_signature(plan: dict, floor_height=None) -> tuple:
    """平面几何指纹：整体平移不敏感（整楼对齐会平移各层），但墙体/房间形状必须逐点一致。"""
    source = plan.get("source") if isinstance(plan.get("source"), dict) else {}
    bounds = plan.get("bounds") if isinstance(plan.get("bounds"), dict) else {}
    rooms = plan.get("rooms") if isinstance(plan.get("rooms"), list) else []
    walls = plan.get("walls") if isinstance(plan.get("walls"), list) else []

    def point(value):
        if not isinstance(value, (list, tuple)) or len(value) < 2:
            return None
        try:
            return (float(value[0]), float(value[1]))
        except (TypeError, ValueError):
            return None

    xs: list[float] = []
    ys: list[float] = []
    for wall in walls:
        if not isinstance(wall, dict):
            continue
        for key in ("start", "end"):
            pt = point(wall.get(key))
            if pt:
                xs.append(pt[0])
                ys.append(pt[1])
    for room in rooms:
        if not isinstance(room, dict):
            continue
        for raw in room.get("polygon") or []:
            pt = point(raw)
            if pt:
                xs.append(pt[0])
                ys.append(pt[1])
    ax = min(xs) if xs else 0.0
    ay = min(ys) if ys else 0.0

    def rel(value):
        pt = point(value)
        if pt is None:
            return None
        return (round(pt[0] - ax, 1), round(pt[1] - ay, 1))

    # 与 build_web_report 的 3D 预览一致：单墙高度优先，否则继承楼层高度。
    inherited = floor_height or _plan_height(plan)[0] or 2800
    wall_sig = tuple(sorted(
        (
            str(wall.get("id", "")),
            rel(wall.get("start")),
            rel(wall.get("end")),
            round(float(wall.get("thickness") or 0), 1),
            round(float(wall.get("height") or inherited)),
        )
        for wall in walls
        if isinstance(wall, dict)
    ))
    room_sig = tuple(sorted(
        (
            str(room.get("id", "")),
            str(room.get("name", "")),
            tuple(rel(pt) for pt in (room.get("polygon") or []) if rel(pt) is not None),
        )
        for room in rooms
        if isinstance(room, dict)
    ))
    return (
        str(source.get("file") or ""),
        str(source.get("layout") or ""),
        round(float(bounds.get("width") or 0), 1),
        round(float(bounds.get("depth") or 0), 1),
        wall_sig,
        room_sig,
    )


def _building_matches_plan(path: Path, plan: dict, expected_height: float | None = None) -> bool:
    doc = _load_json(path)
    if not isinstance(doc, dict) or not str(doc.get("schema", "")).startswith("design-agent/building@"):
        return False
    floors = doc.get("floors")
    if not isinstance(floors, list) or not floors or not isinstance(plan, dict):
        return False
    plan_height, _plan_source, _plan_status = _plan_height(plan)
    target_height = expected_height if isinstance(expected_height, (int, float)) else plan_height
    try:
        expected = _plan_signature(plan, target_height)
    except (TypeError, ValueError, OverflowError):
        return False
    matched = 0
    for floor in floors:
        floor_plan = floor.get("plan") if isinstance(floor, dict) else None
        if not isinstance(floor_plan, dict):
            continue
        try:
            if _plan_signature(floor_plan, floor.get("height")) != expected:
                continue
        except (TypeError, ValueError, OverflowError):
            return False
        matched += 1
        # 几何相同还不够：整楼模型对应楼层的层高必须与当前平面/有效层高一致，不能引用旧版本
        if target_height is not None:
            floor_h = floor.get("height")
            if not isinstance(floor_h, (int, float)) or abs(float(floor_h) - float(target_height)) > 0.5:
                return False
            floor_plan_h, _src, _status = _plan_height(floor_plan)
            if floor_plan_h is not None and abs(float(floor_plan_h) - float(target_height)) > 0.5:
                return False
        elif not isinstance(floor.get("height"), (int, float)):
            return False
    return matched > 0


def inspect(report_dir: Path, plan: Path | None, profile: Path | None,
            skip: set[int] | None = None, with_quote: bool = False) -> dict:
    stages: list[dict] = []
    skipped_stages = set(skip or set())

    def add(stage: int, done: bool, evidence: list[Path], hint: str) -> None:
        name = next(n for s, n, _ in STAGES if s == stage)
        skipped = stage in skipped_stages
        stages.append({
            'stage': stage,
            'name': name,
            'done': done or skipped,
            'skipped': skipped,
            'evidence': [str(p) for p in evidence],
            'hint': hint
        })

    # 1 资料与档案
    profile_path = profile or (report_dir / 'project.json')
    profile_data = _load_json(profile_path) if _valid(profile_path) else None
    profile_ok = isinstance(profile_data, dict) and str(profile_data.get("schema", "")).startswith("design-agent/project@")
    add(1, profile_ok, [profile_path] if profile_ok else [],
        '用 project_profile(action="get") 读取，缺项用 ask_user 问齐后 update 写回'
        if profile_ok else 'project.json 缺失、损坏或不是 design-agent/project@ 档案，请重新生成项目档案')

    # 2 平面数据：内容有效 + 档案里有当前平面版本的验收记录
    plan_path = plan or (report_dir / 'plan.json')
    plan_data = _load_json(plan_path) if _valid(plan_path) else None
    plan_content_ok = (
        isinstance(plan_data, dict)
        and str(plan_data.get("schema", "")).startswith("design-agent/plan@")
        and isinstance(plan_data.get("rooms"), list)
        and len(plan_data.get("rooms")) > 0
    )
    plan_hash = _sha256(plan_path) if plan_content_ok else None
    plan_accepted = False
    if plan_content_ok and profile_ok:
        profile_plan = _resolve_ref(profile_data.get("plan_file"), profile_path.parent)
        plan_accepted = (
            _same_path(profile_plan, plan_path)
            and bool(profile_data.get("plan_sha256"))
            and profile_data.get("plan_sha256") == plan_hash
        )
    expected_height, expected_status = _effective_height(plan_data or {}, profile_data or {})
    plan_ready = plan_content_ok and plan_accepted and expected_status == 'confirmed'
    if not plan_content_ok:
        plan_hint = '用 cad 技能 plan_extract.py 生成 plan.json，确认层高与门高'
    elif not plan_accepted:
        plan_hint = '平面数据尚未确认或已变化：核对房间与层高后执行 project_profile(action="import_plan") 写入验收记录'
    elif expected_status != 'confirmed':
        plan_hint = '层高待确认（项目档案层高与平面图纸不一致或层高仍为默认值）：确认层高后更新项目档案，并重新执行 project_profile(action="import_plan") 写入验收记录'
    else:
        plan_hint = '平面数据已验收；如重新提取，请重新执行 import_plan'
    add(2, plan_ready, [plan_path] if plan_ready else [], plan_hint)
    plan_time = plan_path.stat().st_mtime if plan_ready else 0
    artifacts_allowed = plan_ready

    def _codecheck_matches(path: Path) -> bool:
        doc = _load_json(path)
        if not isinstance(doc, dict):
            return False
        if not _same_path(_resolve_ref(doc.get("plan"), path.parent), plan_path):
            return False
        if not plan_hash or doc.get("planSha256") != plan_hash:
            return False
        return _height_matches(doc.get("storeyHeight"), doc.get("heightStatus"), expected_height, expected_status)

    def _quantity_matches(path: Path) -> bool:
        doc = _load_json(path)
        if not isinstance(doc, dict):
            return False
        source = doc.get("source") if isinstance(doc.get("source"), dict) else {}
        if not _same_path(_resolve_ref(source.get("plan"), path.parent), plan_path):
            return False
        if not plan_hash or source.get("planSha256") != plan_hash:
            return False
        outer = doc.get("parameters")
        quantities = doc.get("quantities")
        if "parameters" in doc and not isinstance(outer, dict):
            return False
        if isinstance(quantities, dict) and "parameters" in quantities and not isinstance(quantities["parameters"], dict):
            return False
        layers = []
        if isinstance(outer, dict):
            layers.append(outer)
        if isinstance(quantities, dict) and isinstance(quantities.get("parameters"), dict):
            layers.append(quantities["parameters"])
        if not layers:
            return False
        # 外层 parameters 与 quantities.parameters 都是确认状态来源，任一层与当前有效层高不符即拒绝。
        return all(
            _height_matches(layer.get("storey_height"), layer.get("storey_height_status"), expected_height, expected_status)
            for layer in layers
        )

    # 3 规范初查 / 综合审查
    raw_codecheck = _glob_any(report_dir, ['*codecheck*.json', '*audit*.json'], plan_time) if artifacts_allowed else []
    codecheck_json = [p for p in raw_codecheck if _codecheck_matches(p)]
    # 标注图只认当前版本初查 JSON 的 image 字段，不能 glob 目录里任意 *codecheck*.png（会混入别的平面图）
    codecheck_png: list[Path] = []
    for p in codecheck_json:
        doc = _load_json(p)
        image = _resolve_ref(doc.get("image") if isinstance(doc, dict) else None, p.parent)
        if image and image.suffix.lower() in IMAGE_EXTS and _valid(image):
            if image.resolve() not in {x.resolve() for x in codecheck_png}:
                codecheck_png.append(image)
    if codecheck_json:
        codecheck_hint = '规范初查已绑定当前平面版本与层高'
    elif raw_codecheck:
        codecheck_hint = '规范初查产物与当前平面版本或层高不一致，请重跑 plan_codecheck.py --plan <plan.json>（不要复用旧报告）'
    else:
        codecheck_hint = '跑 plan_codecheck.py --plan <plan.json>（几何/多层再跑 plan_audit.py），不满足项用 retrieve_regulation_chunks 核对'
    add(3, bool(codecheck_json), codecheck_json + codecheck_png, codecheck_hint)

    # 4 工程量（报价可选）
    raw_quantity = _glob_any(report_dir, ['quantity*.json', 'quote*.json', '*.quote.json'], plan_time) if artifacts_allowed else []
    quantity_json = [p for p in raw_quantity if _quantity_matches(p)]

    deck = report_dir / 'deck.json'
    deck_data = _load_json(deck) if _valid(deck) else None
    quantity_ref = deck_data.get("quantity_json") if isinstance(deck_data, dict) else None
    bound_path = _resolve_ref(quantity_ref, deck.parent)
    bound = next((p for p in quantity_json if _same_path(p, bound_path)), None)
    quote_docs = {}
    latest_pure = 0
    for qp in quantity_json:
        doc = _load_json(qp)
        try:
            mtime = qp.stat().st_mtime_ns
        except OSError:
            continue
        if isinstance(doc, dict) and isinstance(doc.get("quote"), dict):
            quote_docs[qp] = (mtime, doc["quote"])
        else:
            latest_pure = max(latest_pure, mtime)

    # 先确定汇报使用的报价，不能根据待验收的工作簿反选一个匹配版本。
    current_quotes = {p: quote for p, (stamp, quote) in quote_docs.items() if stamp >= latest_pure}
    quote_problem = None
    active_quote = None
    if quantity_ref and not bound:
        quote_problem = 'deck.json 的 quantity_json 未指向当前工程量，请修正引用后重新生成汇报'
    elif bound in quote_docs:
        active_quote = current_quotes.get(bound)
        if active_quote is None:
            quote_problem = 'deck.json 的 quantity_json 早于最新工程量，请重新生成并引用当前报价'
    elif current_quotes:
        active_quote = next(iter(current_quotes.values()))
        if any(quote != active_quote for quote in current_quotes.values()):
            quote_problem = '存在多份不同报价，请在 deck.json 的 quantity_json 指定本次使用的报价 JSON'

    def _quote_matches(path: Path) -> bool:
        if quote_problem:
            return False
        meta = _quote_version(path)
        if not isinstance(meta, dict) or meta.get("schema") != "design-agent/quote-version@1":
            return False
        if not _same_path(_resolve_ref(meta.get("plan"), path.parent), plan_path):
            return False
        if not plan_hash or meta.get("planSha256") != plan_hash:
            return False
        if not _height_matches(meta.get("storeyHeight"), meta.get("heightStatus"), expected_height, expected_status):
            return False
        content = _quote_content(path)
        if content is None or not any(line["price"] > 0 for line in content["lines"]):
            return False
        try:
            if not _quote_content_valid(content):
                return False
        except InvalidOperation:
            return False
        if active_quote is not None:
            return _quote_content_matches(content, active_quote)
        # 兼容先生成纯工程量 JSON，再单独导出带价格工作簿的流程。
        try:
            return path.stat().st_mtime_ns >= latest_pure
        except OSError:
            return False

    raw_quote_xlsx = _glob_any(report_dir, ['quote*.xlsx', '*.quote.xlsx'], plan_time) if quantity_json else []
    # 同名工作簿存在时必须验该文件，避免另一份历史 Excel 掩盖错误或损坏。
    if bound and active_quote is not None:
        paired = bound.with_suffix(".xlsx")
        if bound.name.lower() == "quantity.json":
            paired = bound.with_name("quote.xlsx")
        if paired.is_file() and (paired.match("quote*.xlsx") or paired.match("*.quote.xlsx")):
            raw_quote_xlsx = [p for p in raw_quote_xlsx if _same_path(p, paired)]
    quote_xlsx = [p for p in raw_quote_xlsx if _quote_matches(p)]
    stage4_done = bool(quantity_json) and (not with_quote or bool(quote_xlsx))
    if quantity_json and with_quote and not quote_xlsx:
        if quote_problem:
            stage4_hint = quote_problem
        elif raw_quote_xlsx:
            stage4_hint = '报价单与当前平面版本/层高不一致、缺少报价内容，或与工程量 JSON 的报价不一致；请用 plan_quantity.py --plan <plan.json> --prices <单价表> 重新生成 .xlsx'
        else:
            stage4_hint = '工程量已出；要报价时加 --prices <单价表> 并输出 .xlsx'
    elif raw_quantity and not quantity_json:
        stage4_hint = '工程量/报价 JSON 与当前平面版本或层高不一致，请重跑 plan_quantity.py --plan <plan.json> 并重新生成报价单'
    else:
        stage4_hint = '跑 plan_quantity.py --plan <plan.json> 出工程量；用户要报价时加 --prices <单价表> 并输出 .xlsx'
    # 未引用的历史报价不参与汇报时效检查。
    evidence = [bound] if bound else quantity_json
    add(4, stage4_done, evidence + quote_xlsx, stage4_hint)

    # 5 风格意向
    moodboard = _glob_any(report_dir, ['moodboard.*', '*mood*.png', '*mood*.jpg'])
    add(5, bool(moodboard), moodboard,
        '按 image-prompt-rewrite 出情绪板，用 review_image 审查')

    # 6 效果图
    renders = _images(report_dir / 'renders')
    add(6, len(renders) > 0, renders,
        '选 3–5 个关键空间出效果图；有白模时用模型视图作底图 edit_image_with_ref')

    # 7 组装汇报：deck.json 必须绑定当前项目档案与当前版本产物
    dependencies = [deck, plan_path, profile_path]
    dependencies += [Path(p) for stage in stages if not stage['skipped'] for p in stage['evidence']]
    stamp = max((p.stat().st_mtime for p in dependencies if p.is_file()), default=0)
    outputs = _glob_any(report_dir, ['*.pptx', '*.html'], stamp)
    deck_problem = None
    if not isinstance(deck_data, dict):
        deck_problem = 'deck.json 缺失或不是有效 JSON'
    else:
        profile_ref = _resolve_ref(deck_data.get('project_profile'), deck.parent)
        if not profile_ok or not _same_path(profile_ref, profile_path):
            deck_problem = 'deck.json 的 project_profile 未绑定当前项目档案，请修正后重新生成汇报'
        elif codecheck_json:
            ref = deck_data.get('codecheck_json')
            if ref and _resolve_ref(ref, deck.parent) not in [p.resolve() for p in codecheck_json]:
                deck_problem = 'deck.json 引用的 codecheck_json 不是当前版本的初查产物'
        if deck_problem is None and deck_data.get('plan_image'):
            image_ref = _resolve_ref(deck_data.get('plan_image'), deck.parent)
            allowed_images = {p.resolve() for p in codecheck_png}
            if image_ref is None or image_ref.resolve() not in allowed_images:
                deck_problem = 'deck.json 的 plan_image 不是当前平面版本的初查标注图（需与当前 codecheck.json 的 image 字段一致）'
        if deck_problem is None and deck_data.get('plan_json'):
            if not _same_path(_resolve_ref(deck_data.get('plan_json'), deck.parent), plan_path):
                deck_problem = 'deck.json 的 plan_json 不是当前平面数据'
        if deck_problem is None and deck_data.get('building_json'):
            building_ref = _resolve_ref(deck_data.get('building_json'), deck.parent)
            if not (building_ref and building_ref.is_file() and _valid(building_ref)
                    and _building_matches_plan(building_ref, plan_data or {}, expected_height)):
                deck_problem = 'deck.json 的 building_json 不是由当前平面与当前层高生成的建筑数据'
        if deck_problem is None and quantity_json and quantity_ref and not bound:
            deck_problem = 'deck.json 引用的 quantity_json 不是当前版本的工程量产物'
    deck_done = _valid(deck) and deck_problem is None and bool(outputs)
    deck_hint = deck_problem or '写 deck.json 后运行 build_deck.py 和/或 build_web_report.py，网页需过 validate_web_report.py'
    add(7, deck_done, ([deck] if _valid(deck) else []) + outputs, deck_hint)

    next_stage = next((s['stage'] for s in stages if not s['done']), None)
    return {
        'reportDir': str(report_dir),
        'stages': stages,
        'nextStage': next_stage,
        'nextHint': next((s['hint'] for s in stages if not s['done']), '各阶段产物已通过基础检查，请核对项目版本、审图与验收记录后交付'),
        'parameters': {'storeyHeight': expected_height, 'heightStatus': expected_status},
        'deliverables': {
            'pptx': any(p.suffix.lower() == '.pptx' for p in outputs),
            'html': any(p.suffix.lower() == '.html' for p in outputs),
            'quantity': bool(quantity_json),
            'quote': bool(quote_xlsx)
        }
    }


def main() -> int:
    parser = argparse.ArgumentParser(description='方案汇报包阶段检查（只读）')
    parser.add_argument('--dir', '-d', default='.design-agent/report', help='汇报工作目录')
    parser.add_argument('--plan', help='plan.json 路径（默认找 <dir>/plan.json）')
    parser.add_argument('--profile', help='project.json 路径（默认找 <dir>/project.json）')
    parser.add_argument('--require-all', action='store_true', help='有未完成阶段时退出码 1')
    parser.add_argument('--with-quote', action='store_true', help='同时要求报价单（quote*.xlsx；默认只出工程量）')
    parser.add_argument('--skip', help='按用户要求跳过的阶段号，逗号分隔（如 3,4）；跳过的阶段不算未完成')
    parser.add_argument('--json', action='store_true', help='输出 JSON（默认人类可读）')
    args = parser.parse_args()

    skip: set[int] = set()
    if args.skip:
        for part in args.skip.split(','):
            part = part.strip()
            if part.isdigit() and 1 <= int(part) <= 7:
                skip.add(int(part))
            elif part:
                print(f'忽略无法识别的阶段号：{part}', file=sys.stderr)

    report_dir = Path(args.dir)
    result = inspect(
        report_dir,
        Path(args.plan) if args.plan else None,
        Path(args.profile) if args.profile else None,
        skip,
        args.with_quote
    )

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(f'汇报目录：{result["reportDir"]}')
        for stage in result['stages']:
            mark = '⏭' if stage['skipped'] else ('✅' if stage['done'] else '⬜')
            count = f'（{len(stage["evidence"])} 个产物）' if stage['evidence'] else ''
            note = '（按用户要求跳过）' if stage['skipped'] else ''
            print(f'  {mark} {stage["stage"]}. {stage["name"]}{count}{note}')
        if result['nextStage']:
            print(f'\n下一步：第 {result["nextStage"]} 阶段 —— {result["nextHint"]}')
        else:
            print('\n七个阶段产物齐全（或已按用户要求跳过），可以交付。')

    if args.require_all and result['nextStage'] is not None:
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
