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
import base64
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


def _norm_path_key(path: Path) -> str:
    return os.path.normcase(str(path.resolve()))


def _same_path(a: Path | None, b: Path | None) -> bool:
    if a is None or b is None:
        return False
    return _norm_path_key(a) == _norm_path_key(b)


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


ROOM_CONTOUR_BASES = frozenset({
    "floor_area_dry", "floor_area_wet", "floor_area_all",
    "wall_area_dry", "wall_area_wet", "ceiling_area_dry", "ceiling_area_wet",
    "skirting_length", "waterproof_area",
})

NON_CONTOUR_BASIS_LABELS = frozenset({
    "平开门", "推拉门", "窗洞面积", "窗", "墙体体积（扣洞口）", "房间数", "项",
    "door_swing_count", "door_sliding_count", "window_area", "window_count",
    "wall_volume", "room_count", "lump_sum",
})


def _format_missing_contour_rooms(missing_contours) -> str:
    parts = []
    for entry in missing_contours or []:
        if isinstance(entry, dict):
            rnames = "、".join(str(x) for x in (entry.get("rooms") or []))
            parts.append(f"第 {entry.get('level')} 层（{rnames}）")
        else:
            parts.append(str(entry))
    return "、".join(parts)


def _quote_missing_contour_error(target: dict | None, quote: dict | None) -> str | None:
    """复核当前平面/整楼的缺轮廓房间是否影响本次报价项，避免旧 JSON 伪造 complete=true 绕过交付。"""
    if not isinstance(target, dict) or not isinstance(quote, dict):
        return None
    missing_contours = target.get("missing_contour_rooms") or []
    if not missing_contours:
        return None
    affected = [
        str(line.get("name") or line.get("basis") or "")
        for line in (quote.get("lines") or [])
        if isinstance(line, dict)
        and line.get("basis") in ROOM_CONTOUR_BASES
        and line.get("qtySource") != "manual"
    ]
    if not affected:
        return None
    return (
        f"当前平面存在缺少有效轮廓（polygon）的房间（{_format_missing_contour_rooms(missing_contours)}），"
        f"影响报价项（{'、'.join(affected)}），不能按完整报价交付"
    )


def _quote_json_error(quote: dict | None) -> str | None:
    """统一核验工程量 JSON 内嵌报价的完整性标记、缺项、明细/费用数值及合计一致性。

    供 pipeline_status（阶段 4）、project_delivery（最终归档）与 build_web_report（网页汇报）共用：
    只有明确的布尔值 complete is True、无未解决缺项/未计价项、数值有效且合计可核对，才视为完整报价。
    """
    if not isinstance(quote, dict):
        return None
    raw_missing = quote.get("missing")
    if raw_missing is not None and not isinstance(raw_missing, list):
        return "工程量 JSON 内报价缺项列表（missing）格式无效，不能按完整版交付"
    missing_items = [str(x).strip() for x in (raw_missing or []) if x is not None and str(x).strip()]
    missing_detail = "；".join(missing_items)

    if "complete" not in quote:
        if missing_detail:
            return f"工程量 JSON 内报价缺少完整标记（complete）且存在缺项（{missing_detail}），不能按完整版交付"
        return "工程量 JSON 内报价缺少完整标记（complete），不能按完整版交付"
    complete_flag = quote.get("complete")
    if complete_flag is False:
        return (
            f"工程量 JSON 内报价不完整（{missing_detail}），不能按当前版交付"
            if missing_detail
            else "工程量 JSON 内报价不完整（缺项/待补单价），不能按当前版交付"
        )
    if complete_flag is not True:
        return f"工程量 JSON 内报价完整标记（complete）类型无效（{complete_flag!r}，必须为布尔值 true），不能按完整版交付"
    if missing_detail:
        return f"工程量 JSON 内报价存在未解决缺项（{missing_detail}），与完整标记矛盾，不能按完整版交付"
    if "不完整" in str(quote.get("totalLabel") or ""):
        return "工程量 JSON 内报价合计标题仍标记为不完整（totalLabel），与完整标记矛盾，不能按完整版交付"

    coverage = quote.get("coverage")
    if isinstance(coverage, dict):
        raw_unpriced = coverage.get("unpriced")
        if raw_unpriced is not None and not isinstance(raw_unpriced, list):
            return "工程量 JSON 内报价 coverage.unpriced 格式无效，不能按完整版交付"
        unpriced_items = [str(x).strip() for x in (raw_unpriced or []) if x is not None and str(x).strip()]
        if unpriced_items:
            return f"工程量 JSON 内报价存在待补单价项（{'、'.join(unpriced_items)}），与完整标记矛盾，不能按完整版交付"

    lines = quote.get("lines")
    if not isinstance(lines, list) or not lines:
        return "工程量 JSON 内报价缺少明细行，不能按完整版交付"

    def _finite(val):
        if val is None or isinstance(val, bool):
            return None
        if isinstance(val, str) and not val.strip():
            return None
        try:
            parsed = float(val)
        except (TypeError, ValueError):
            return None
        return parsed if math.isfinite(parsed) else None

    errs: list[str] = []
    computed_line_amounts: list[float] = []
    for idx, line in enumerate(lines, start=1):
        if not isinstance(line, dict):
            errs.append(f"第 {idx} 项明细格式无效")
            continue
        name = str(line.get("name") or line.get("code") or f"第{idx}项").strip()
        qty = _finite(line.get("qty"))
        waste = _finite(line.get("waste", 0))
        price = _finite(line.get("price"))
        has_amount = "amount" in line and line.get("amount") is not None
        amount = _finite(line.get("amount")) if has_amount else None
        if qty is None or qty < 0:
            errs.append(f"项目「{name}」工程量无效（{line.get('qty')}）")
        if waste is None or waste < 0:
            errs.append(f"项目「{name}」损耗率无效（{line.get('waste')}）")
        if price is None or price <= 0:
            errs.append(f"项目「{name}」单价无效（{line.get('price')}，必须大于 0）")
        if has_amount:
            if amount is None or amount < 0:
                errs.append(f"项目「{name}」金额无效（{line.get('amount')}）")
        if qty is not None and qty >= 0 and waste is not None and waste >= 0 and price is not None and price > 0:
            expected_amt = line_amount(qty, waste, price)
            computed_line_amounts.append(expected_amt)
            if has_amount and amount is not None and abs(amount - expected_amt) > 0.02:
                errs.append(f"项目「{name}」金额（{amount}）与工程量×(1+损耗率)×单价（{expected_amt}）不一致")
    computed_subtotal = amount_sum(computed_line_amounts) if len(computed_line_amounts) == len(lines) else None
    if "subtotal" in quote and quote.get("subtotal") is not None:
        subtotal = _finite(quote.get("subtotal"))
        if subtotal is None or subtotal < 0:
            errs.append(f"直接费小计无效（{quote.get('subtotal')}）")
        elif computed_subtotal is not None and abs(subtotal - computed_subtotal) > 0.02:
            errs.append(f"直接费小计（{subtotal}）与明细合计（{computed_subtotal}）不一致")
    raw_fees = quote.get("fees")
    if raw_fees is not None and not isinstance(raw_fees, list):
        errs.append("费用列表格式无效")
        raw_fees = []
    computed_fee_amounts: list[float] = []
    for idx, fee in enumerate(raw_fees or [], start=1):
        if not isinstance(fee, dict):
            errs.append(f"第 {idx} 项费用格式无效")
            continue
        fname = str(fee.get("name") or f"费用{idx}").strip()
        rate = _finite(fee.get("rate"))
        has_famt = "amount" in fee and fee.get("amount") is not None
        famt = _finite(fee.get("amount")) if has_famt else None
        if rate is None or rate < 0:
            errs.append(f"费用「{fname}」费率无效（{fee.get('rate')}）")
        if has_famt and (famt is None or famt < 0):
            errs.append(f"费用「{fname}」金额无效（{fee.get('amount')}）")
        if computed_subtotal is not None and rate is not None and rate >= 0:
            expected_famt = fee_amount(computed_subtotal, rate)
            computed_fee_amounts.append(expected_famt)
            if has_famt and famt is not None and abs(famt - expected_famt) > 0.02:
                errs.append(f"费用「{fname}」金额（{famt}）与直接费小计×费率（{expected_famt}）不一致")
    if "total" not in quote or quote.get("total") is None:
        errs.append("缺少报价合计金额（total）")
    else:
        total = _finite(quote.get("total"))
        if total is None or total < 0:
            errs.append(f"报价合计无效（{quote.get('total')}）")
        elif computed_subtotal is not None and len(computed_fee_amounts) == len(raw_fees or []):
            expected_total = amount_sum([computed_subtotal, *computed_fee_amounts])
            if abs(total - expected_total) > 0.02:
                errs.append(f"报价合计（{total}）与小计加费用总和（{expected_total}）不一致")
    if errs:
        return "工程量 JSON 报价存在异常数值：" + "；".join(errs)
    return None


def _parse_quote_line_meta(meta: dict | None, lines: list[dict]) -> list[dict] | None:
    raw_meta = meta.get("quoteLineMeta") if isinstance(meta, dict) else None
    parsed_meta = None
    if isinstance(raw_meta, str) and raw_meta.strip():
        try:
            cand = json.loads(raw_meta)
            if isinstance(cand, list):
                parsed_meta = cand
        except ValueError:
            parsed_meta = None
    elif isinstance(raw_meta, list):
        parsed_meta = raw_meta
    if (
        isinstance(parsed_meta, list)
        and len(parsed_meta) == len(lines)
        and all(
            isinstance(m, dict)
            and str(m.get("code") or "").strip() == str(line.get("code") or "").strip()
            and str(m.get("name") or "").strip() == str(line.get("name") or "").strip()
            for m, line in zip(parsed_meta, lines)
        )
    ):
        return parsed_meta
    return None


def _xlsx_auto_qty_error(
    meta: dict | None,
    content: dict | None,
    *,
    has_expected_quote: bool = False,
) -> str | None:
    """核对工作簿中标记为自动计算（auto）的行是否被手工修改了工程量，防止自动来源与实际数量脱节。"""
    if not isinstance(meta, dict) or not isinstance(content, dict):
        return None
    lines = content.get("lines") or []
    has_line_meta = any(k in meta for k in ("quoteLineMeta", "quoteLineMetaChunks"))
    parsed_meta = _parse_quote_line_meta(meta, lines)
    if not parsed_meta:
        if has_line_meta:
            return "报价单明细与隐藏版本元数据（quoteLineMeta）不一致或元数据损坏，请重新生成报价单"
        if not has_expected_quote:
            return (
                "旧版报价单缺少行级来源与导出计费工程量（quoteLineMeta），"
                "纯工程量路径无法核验工程量是否被手工改动或含数量系数；"
                "请用当前版本重新生成报价单，或绑定带报价明细的工程量 JSON 后再归档"
            )
        return None
    errs: list[str] = []
    missing_qty_rows: list[str] = []
    for m, line in zip(parsed_meta, lines):
        if m.get("qtySource") != "auto":
            continue
        exported_qty = m.get("qty")
        if isinstance(exported_qty, bool) or not isinstance(exported_qty, (int, float)) or not math.isfinite(float(exported_qty)):
            if not has_expected_quote:
                missing_qty_rows.append(f"工作表「报价单」第 {line['row_no']} 行「{line['name']}」")
            continue
        actual_qty = line.get("qty")
        if isinstance(actual_qty, (int, float)) and abs(float(actual_qty) - float(exported_qty)) > 1e-6:
            errs.append(
                f"工作表「报价单」第 {line['row_no']} 行「{line['name']}」来源为自动计算（auto），"
                f"导出计费工程量为 {exported_qty}，当前工作簿为 {actual_qty}；如需修改数量请在单价表显式指定手工数量（qty）后重新生成"
            )
    if errs:
        return "报价单自动计算工程量被手工修改但来源仍为 auto：" + "；".join(errs)
    if missing_qty_rows:
        return (
            "旧版报价单的自动计算行缺少导出计费工程量（quoteLineMeta.qty），纯工程量路径无法核验是否被手工改动或含数量系数："
            + "、".join(missing_qty_rows)
            + "；请用当前版本重新生成报价单，或绑定带报价明细的工程量 JSON 后再归档"
        )
    return None


def _xlsx_missing_contour_error(target: dict | None, meta: dict | None, content: dict | None) -> str | None:
    """在独立工作簿路径复核缺轮廓影响：优先核对 _version.quoteLineMeta；旧版表缺来源信息时仅放行明确非轮廓口径。"""
    if not isinstance(target, dict) or not isinstance(content, dict):
        return None
    missing_contours = target.get("missing_contour_rooms") or []
    if not missing_contours:
        return None
    lines = content.get("lines") or []
    room_text = _format_missing_contour_rooms(missing_contours)
    if isinstance(meta, dict) and meta.get("quoteComplete") is False:
        return f"当前平面存在缺少有效轮廓（polygon）的房间（{room_text}），报价单标记为不完整，不能按正式版交付"
    parsed_meta = _parse_quote_line_meta(meta, lines)
    if parsed_meta is not None:
        affected = [
            str(m.get("name") or m.get("basis") or "")
            for m in parsed_meta
            if m.get("basis") in ROOM_CONTOUR_BASES and m.get("qtySource") != "manual"
        ]
        if affected:
            return f"当前平面存在缺少有效轮廓（polygon）的房间（{room_text}），影响报价单项目（{'、'.join(affected)}），不能按正式版交付"
        return None
    # 旧版工作簿缺少 quoteLineMeta：仅当每一行工程量口径都明确属于非轮廓依据（如平开门/窗/包干）才放行
    if lines and all(str(line.get("basis_label") or "").strip() in NON_CONTOUR_BASIS_LABELS for line in lines):
        return None
    return (
        f"当前平面存在缺少有效轮廓（polygon）的房间（{room_text}），"
        "且旧版报价单缺少可核验的工程量口径与数量来源（或依赖房间轮廓），请按当前平面重新生成报价单或补充带报价 JSON"
    )


def _room_has_valid_polygon(room: dict) -> bool:
    poly = room.get("polygon") or []
    if not isinstance(poly, list) or len(poly) < 3:
        return False
    area = 0.0
    try:
        for i in range(len(poly)):
            x0, y0 = float(poly[i][0]), float(poly[i][1])
            x1, y1 = float(poly[(i + 1) % len(poly)][0]), float(poly[(i + 1) % len(poly)][1])
            area += x0 * y1 - x1 * y0
    except (TypeError, ValueError, IndexError):
        return False
    return abs(area) > 1.0


def _missing_contour_room_names(plan: dict) -> list[str]:
    if not isinstance(plan, dict):
        return []
    missing: list[str] = []
    for idx, r in enumerate(plan.get("rooms") or []):
        if not isinstance(r, dict) or r.get("type") == "void":
            continue
        if not _room_has_valid_polygon(r):
            missing.append(str(r.get("name") or r.get("id") or f"房间{idx + 1}"))
    return missing


def _floor_has_effective_geometry(plan: dict) -> bool:
    if not isinstance(plan, dict):
        return False
    rooms = [r for r in (plan.get("rooms") or []) if isinstance(r, dict) and r.get("type") != "void"]
    if not rooms:
        return False
    return all(_room_has_valid_polygon(r) for r in rooms)


def _building_height_info(building: dict) -> tuple[float | None, str, dict[str, int]]:
    """从 building@1 各层推导汇总层高、合并确认状态与逐层层高表；任一楼层待确认或层高冲突则整楼待确认。"""
    floors = building.get("floors") if isinstance(building, dict) else None
    if not isinstance(floors, list) or not floors:
        return None, "pending", {}
    per_floor: dict[str, int] = {}
    statuses: list[str] = []
    first_h: float | None = None
    for idx, floor in enumerate(floors):
        if not isinstance(floor, dict):
            statuses.append("pending")
            continue
        if floor.get("excluded") is True:
            continue
        if not isinstance(floor.get("plan"), dict):
            statuses.append("pending")
            continue
        fl_h, _fl_src, fl_status = _plan_height(floor["plan"])
        outer_h = float(floor["height"]) if isinstance(floor.get("height"), (int, float)) else None
        if outer_h is not None and fl_h is not None and abs(outer_h - fl_h) > 0.5:
            fl_status = "pending"
        if fl_h is None and outer_h is not None:
            fl_h = outer_h
        if fl_h is None:
            statuses.append("pending")
            continue
        if first_h is None:
            first_h = fl_h
        per_floor[str(floor.get("level", idx + 1))] = int(round(fl_h))
        statuses.append(fl_status)
    merged_status = "confirmed" if statuses and all(s == "confirmed" for s in statuses) else "pending"
    return first_h, merged_status, per_floor


def _validate_building(b_path: Path, b_doc: dict) -> list[str]:
    """统一校验整楼数据完整性、外层与内嵌层高一致性，以及显式绑定外部平面文件同步状态。"""
    if not isinstance(b_doc, dict) or not str(b_doc.get("schema", "")).startswith("design-agent/building@"):
        return ["整楼文件格式无效（不是 design-agent/building@）"]
    floors = b_doc.get("floors")
    if not isinstance(floors, list) or not floors:
        return ["整楼文件缺少有效楼层（floors 为空）"]
    errors: list[str] = []
    active_floors = 0
    for idx, floor in enumerate(floors):
        if not isinstance(floor, dict):
            errors.append(f"整楼第 {idx + 1} 项楼层定义无效")
            continue
        if floor.get("excluded") is True:
            continue
        active_floors += 1
        level = floor.get("level", idx + 1)
        embed_plan = floor.get("plan")
        if not isinstance(embed_plan, dict):
            errors.append(f"第 {level} 层平面数据缺失，整楼不能按完整版验收")
            continue
        missing_contours = _missing_contour_room_names(embed_plan)
        if missing_contours:
            errors.append(
                f"第 {level} 层房间缺少有效轮廓（polygon）：{'、'.join(missing_contours)}，地面/墙面面积无法按几何计价，整楼不能按完整版验收"
            )
            continue
        if not _floor_has_effective_geometry(embed_plan):
            errors.append(f"第 {level} 层平面数据为空（缺少有效房间轮廓），整楼不能按完整版验收")
            continue
        outer_h = float(floor["height"]) if isinstance(floor.get("height"), (int, float)) else None
        embed_h, _embed_src, embed_status = _plan_height(embed_plan)
        if outer_h is not None and embed_h is not None and abs(outer_h - embed_h) > 0.5:
            errors.append(
                f"第 {level} 层层高冲突：楼层外层记录为 {int(round(outer_h))} mm，内嵌平面为 {int(round(embed_h))} mm"
            )
        ref = floor.get("plan_path")
        if ref:
            fl_path = _resolve_ref(ref, b_path.parent)
            if fl_path is None or not fl_path.exists():
                errors.append(
                    f"第 {level} 层显式绑定的外部平面文件不存在（{ref}），无法核实与整楼内嵌数据是否同步；请恢复文件或显式移除 plan_path 引用"
                )
                continue
            try:
                file_size = fl_path.stat().st_size if fl_path.is_file() else 0
            except OSError:
                file_size = 0
            if not fl_path.is_file() or file_size == 0:
                errors.append(
                    f"第 {level} 层显式绑定的外部平面文件为空或不可读（{fl_path.name}），无法核实与整楼内嵌数据是否同步"
                )
                continue
            fl_disk = _load_json(fl_path)
            if not isinstance(fl_disk, dict) or not fl_disk:
                errors.append(
                    f"第 {level} 层显式绑定的外部平面文件损坏或为空对象（{fl_path.name}），无法核实与整楼内嵌数据是否同步"
                )
                continue
            if not str(fl_disk.get("schema", "")).startswith("design-agent/plan@"):
                errors.append(f"第 {level} 层绑定的外部平面文件（{fl_path.name}）无效（不是 design-agent/plan@）")
                continue
            disk_missing = _missing_contour_room_names(fl_disk)
            if disk_missing:
                errors.append(
                    f"第 {level} 层外部平面（{fl_path.name}）房间缺少有效轮廓（polygon）：{'、'.join(disk_missing)}"
                )
                continue
            disk_h, _disk_src, disk_status = _plan_height(fl_disk)
            ref_h = embed_h if embed_h is not None else outer_h
            if disk_h is not None and ref_h is not None and abs(disk_h - ref_h) > 0.5:
                errors.append(
                    f"第 {level} 层与外部平面不同步：盘上 {fl_path.name} 层高为 {int(round(disk_h))} mm，"
                    f"整楼内嵌为 {int(round(ref_h))} mm，请重新同步整楼"
                )
            if disk_status != embed_status:
                errors.append(
                    f"第 {level} 层确认状态与外部平面不同步：盘上 {fl_path.name} 为 {disk_status}，"
                    f"整楼内嵌为 {embed_status}，请重新同步整楼"
                )
            try:
                sig_disk = _plan_signature(fl_disk, disk_h if disk_h is not None else ref_h)
                sig_embed = _plan_signature(embed_plan, ref_h)
                if sig_disk != sig_embed:
                    # sig tuple: (file, layout, width, depth, wall_sig, room_sig, opening_sig, column_sig)
                    if sig_disk[:6] == sig_embed[:6] and sig_disk[7] == sig_embed[7] and sig_disk[6] != sig_embed[6]:
                        errors.append(
                            f"第 {level} 层外部平面（{fl_path.name}）门窗洞口已变更，与整楼内嵌平面不同步，请重新同步整楼"
                        )
                    elif sig_disk[6] == sig_embed[6] and sig_disk[7] != sig_embed[7]:
                        errors.append(
                            f"第 {level} 层外部平面（{fl_path.name}）柱子及扣量已变更，与整楼内嵌平面不同步，请重新同步整楼"
                        )
                    else:
                        errors.append(
                            f"第 {level} 层外部平面（{fl_path.name}）墙体/房间/洞口/柱子几何已修改，与整楼内嵌平面不一致，请重新同步整楼"
                        )
            except (TypeError, ValueError, OverflowError):
                errors.append(f"第 {level} 层外部平面（{fl_path.name}）无法核对几何一致性")
    if active_floors == 0:
        errors.append("整楼文件没有有效未排除楼层")
    return errors


def _per_floor_heights_match(actual, expected: dict[str, int] | None) -> bool:
    if not expected:
        return True
    parsed = actual
    if isinstance(parsed, str):
        try:
            parsed = json.loads(parsed)
        except ValueError:
            return False
    if not isinstance(parsed, dict):
        return False
    norm_actual = {str(k): v for k, v in parsed.items()}
    norm_expected = {str(k): v for k, v in expected.items()}
    if set(norm_actual.keys()) != set(norm_expected.keys()):
        return False
    for key, exp_val in norm_expected.items():
        val = norm_actual.get(key)
        if not isinstance(val, (int, float)) or abs(float(val) - float(exp_val)) > 0.5:
            return False
    return True


def _effective_height(plan: dict, profile: dict) -> tuple[float | None, str]:
    if isinstance(plan, dict) and str(plan.get("schema", "")).startswith("design-agent/building@"):
        bh, bs, _bpf = _building_height_info(plan)
        return bh, bs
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
            # 兼容大报价表的分块数量来源元数据（避免触碰 Excel 单格 32,767 字符截断上限）
            if "quoteLineMeta" not in meta and "quoteLineMetaChunks" in meta:
                try:
                    n_chunks = int(meta["quoteLineMetaChunks"])
                except (TypeError, ValueError):
                    n_chunks = 0
                if n_chunks >= 1:
                    parts: list[str] = []
                    ok = True
                    for idx in range(n_chunks):
                        val = meta.get(f"quoteLineMeta_{idx}")
                        if not isinstance(val, str):
                            ok = False
                            break
                        parts.append(val)
                    if ok:
                        joined = "".join(parts)
                        expected_sha = meta.get("quoteLineMetaSha256")
                        if not expected_sha or hashlib.sha256(joined.encode("utf-8")).hexdigest() == str(expected_sha):
                            meta["quoteLineMeta"] = joined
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
                if v in ("分类", "编号", "项目", "规格", "单位", "工程量", "损耗率", "单价", "金额", "工程量口径", "缺口"):
                    cols[v] = i
            break
    if header_idx is None:
        return None

    def cell(row, name):
        i = cols.get(name)
        return row[i] if i is not None and i < len(row) else None

    def is_blank(value) -> bool:
        return value is None or (isinstance(value, str) and not value.strip())

    def num(value):
        if is_blank(value) or isinstance(value, bool):
            return None
        try:
            parsed = float(value)
        except (TypeError, ValueError):
            return None
        return parsed if math.isfinite(parsed) else None

    lines: list[dict] = []
    fees: list[dict] = []
    cell_errors: list[str] = []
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
            raw_qty = cell(row, "工程量")
            raw_waste = cell(row, "损耗率")
            raw_price = cell(row, "单价")
            qty = num(raw_qty)
            price = num(raw_price)
            if qty is None:
                cell_errors.append(f"工作表「报价单」第 {row_no} 行「{name}」工程量列无法解析为有限数值（{raw_qty!r}）")
            elif qty < 0:
                cell_errors.append(f"工作表「报价单」第 {row_no} 行「{name}」工程量为负数（{qty}）")
            if is_blank(raw_waste):
                waste = 0.0
            else:
                waste = num(raw_waste)
                if waste is None:
                    cell_errors.append(
                        f"工作表「报价单」第 {row_no} 行「{name}」损耗率列为非数值或未求值公式（{raw_waste!r}），不能按零损耗验收"
                    )
                    waste = 0.0
                elif waste < 0:
                    cell_errors.append(f"工作表「报价单」第 {row_no} 行「{name}」损耗率为负数（{waste}）")
            if price is None:
                cell_errors.append(f"工作表「报价单」第 {row_no} 行「{name}」单价列缺失或无法解析为有限数值（{raw_price!r}）")
            elif price <= 0:
                cell_errors.append(f"工作表「报价单」第 {row_no} 行「{name}」单价为 {price}（必须大于 0），报价不完整")
            lines.append({
                "row_no": row_no,
                "category": str(cell(row, "分类") or "").strip(),
                "code": str(cell(row, "编号") or "").strip(),
                "name": name,
                "spec": str(cell(row, "规格") or "").strip(),
                "unit": str(cell(row, "单位") or "").strip(),
                "qty": qty if qty is not None else 0.0,
                "waste": waste,
                "price": price if price is not None else 0.0,
                "amount_formula": str(cell(row, "金额") or ""),
                "basis_label": str(cell(row, "工程量口径") or "").strip(),
                "gap": str(cell(row, "缺口") or "").strip(),
            })
        else:
            if not name:
                continue
            raw_rate = cell(row, "损耗率")
            rate = num(raw_rate)
            if not is_blank(raw_rate) and cell(row, "金额") is not None:
                if rate is None:
                    cell_errors.append(
                        f"工作表「报价单」第 {row_no} 行费用「{name}」费率列为非数值或未求值公式（{raw_rate!r}）"
                    )
                elif rate < 0:
                    cell_errors.append(f"工作表「报价单」第 {row_no} 行费用「{name}」费率为负数（{rate}）")
                fees.append({
                    "row_no": row_no,
                    "name": name,
                    "rate": rate if rate is not None else 0.0,
                    "formula": str(cell(row, "金额") or ""),
                })
            else:
                total_label = name
                total_formula = str(cell(row, "金额") or "")
    if not lines:
        return None
    note_currency = None
    for row in rows[header_idx + 1:]:
        if not row:
            continue
        first_val = next((str(v).strip() for v in row if v is not None and str(v).strip()), "")
        if first_val.startswith("币种："):
            part = first_val[3:].split("；")[0].split(";")[0].strip()
            if part:
                note_currency = part.upper()
            break
    return {
        "lines": lines,
        "fees": fees,
        "cell_errors": cell_errors,
        "subtotal_row": subtotal_row,
        "subtotal_formula": subtotal_formula,
        "total_label": total_label,
        "total_formula": total_formula,
        "currency": note_currency,
    }


def _quote_currency(quote: dict | None) -> str:
    raw = quote.get("currency") if isinstance(quote, dict) else None
    code = str(raw or "CNY").strip().upper()
    return code or "CNY"


def _xlsx_currency_error(
    meta: dict | None,
    content: dict | None,
    expected_quote: dict | None = None,
) -> str | None:
    """核对报价单币种（隐藏表与可见币种说明）内部一致，且与绑定的工程量 JSON 币种一致。"""
    meta_curr = str(meta.get("currency") or "").strip().upper() if isinstance(meta, dict) else ""
    note_curr = str(content.get("currency") or "").strip().upper() if isinstance(content, dict) else ""
    if meta_curr and note_curr and meta_curr != note_curr:
        return f"报价单可见币种说明（{note_curr}）与隐藏版本表币种（{meta_curr}）不一致，请重新生成报价单"
    xlsx_curr = meta_curr or note_curr
    if expected_quote is not None:
        json_curr = _quote_currency(expected_quote)
        if xlsx_curr and xlsx_curr != json_curr:
            return f"报价单币种（{xlsx_curr}）与工程量 JSON 报价币种（{json_curr}）不一致，不能混币种归档"
    return None


def _html_provenance(path: Path, *, html_text: str | None = None) -> dict | None:
    """读取方案汇报 HTML 头部内嵌的来源摘要（daReportProvenance）。"""
    if html_text is None:
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return None
    else:
        text = html_text
    m = re.search(
        r'<script\s+id=["\']daReportProvenance["\']\s+type=["\']application/json["\']\s*>(.*?)</script>',
        text,
        re.S | re.I,
    )
    if not m:
        return None
    try:
        raw = m.group(1).replace("<\\/", "</").strip()
        data = json.loads(raw)
        return data if isinstance(data, dict) else None
    except ValueError:
        return None


def _expected_deck_images(deck_path: Path, deck_data: dict) -> tuple[list[dict], list[str]]:
    """按固定角色与顺序解析 deck.json 中声明的全部素材图片摘要，同时收集缺失原图。"""
    base_dir = deck_path.parent
    expected: list[dict] = []
    missing: list[str] = []

    def _add(role: str, index: int, label: str, raw_ref):
        if not raw_ref:
            return
        img_path = _resolve_ref(raw_ref, base_dir)
        if not img_path or not img_path.is_file():
            missing.append(f"{label}原图不存在（{raw_ref}）")
            return
        sha = _sha256(img_path)
        if not sha:
            missing.append(f"{label}原图无法读取（{raw_ref}）")
            return
        expected.append({"role": role, "index": index, "label": label, "sha256": sha})

    _add("plan_image", 0, "平面标注图（plan_image）", deck_data.get("plan_image"))
    _add("moodboard", 0, "风格意向图（moodboard）", deck_data.get("moodboard"))
    for idx_r, item in enumerate(deck_data.get("renders") or [], start=1):
        if isinstance(item, dict):
            _add("render", idx_r, f"效果图 #{idx_r}", item.get("path"))
    for idx_a, an in enumerate(deck_data.get("analysis") or [], start=1):
        if isinstance(an, dict):
            _add("analysis", idx_a, f"分析图 #{idx_a}", an.get("image"))
    return expected, missing


def _extract_html_image_digests(html_text: str) -> set[str]:
    """解码 HTML 中内联的 data:image/...;base64,... 图片字节并返回 SHA-256 集合。"""
    digests: set[str] = set()
    for b64 in re.findall(r'data:image/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)', html_text):
        cleaned = re.sub(r'\s+', '', b64)
        if not cleaned:
            continue
        try:
            raw = base64.b64decode(cleaned, validate=True)
        except Exception:
            continue
        digests.add(hashlib.sha256(raw).hexdigest())
    return digests


def _html_provenance_error(
    html_path: Path,
    deck_path: Path,
    deck_data: dict | None,
    *,
    html_text: str | None = None,
) -> str | None:
    """核验方案汇报网页的来源内容摘要（含 JSON 与内嵌素材图片），防止旧网页或旧图片混入归档。"""
    if html_text is None:
        try:
            html_text = html_path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return "方案汇报网页无法读取，请重新生成汇报网页"
    prov = _html_provenance(html_path, html_text=html_text)
    if not isinstance(prov, dict) or prov.get("schema") != "design-agent/web-report-provenance@1":
        return "方案汇报网页缺少来源摘要（疑似历史旧版或手工替换网页），请用 build_web_report.py 按当前 deck.json 重新生成"
    if deck_path.is_file():
        deck_sha = _sha256(deck_path)
        if deck_sha and prov.get("deckSha256") != deck_sha:
            return "方案汇报网页与当前 deck.json 内容不一致（疑似旧网页重新保存），请重新生成汇报网页"
    if isinstance(deck_data, dict):
        base_dir = deck_path.parent
        q_ref = _resolve_ref(deck_data.get("quantity_json"), base_dir)
        if q_ref and q_ref.is_file():
            q_sha = _sha256(q_ref)
            if q_sha and prov.get("quantitySha256") != q_sha:
                return "方案汇报网页绑定的工程量/报价 JSON 已变更（疑似旧网页重新保存，网页造价与当前报价不一致），请用 build_web_report.py 重新生成汇报网页"
        p_ref = _resolve_ref(deck_data.get("project_profile"), base_dir)
        if p_ref and p_ref.is_file():
            p_sha = _sha256(p_ref)
            if p_sha and prov.get("projectProfileSha256") != p_sha:
                return "方案汇报网页绑定的项目档案已变更，请用 build_web_report.py 重新生成汇报网页"
        plan_ref = _resolve_ref(deck_data.get("building_json") or deck_data.get("plan_json"), base_dir)
        if plan_ref and plan_ref.is_file():
            plan_sha = _sha256(plan_ref)
            if plan_sha and prov.get("planSha256") != plan_sha:
                return "方案汇报网页绑定的平面/整楼模型数据已变更，请用 build_web_report.py 重新生成汇报网页"
        c_ref = _resolve_ref(deck_data.get("codecheck_json"), base_dir)
        if c_ref and c_ref.is_file():
            c_sha = _sha256(c_ref)
            if c_sha and prov.get("codecheckSha256") != c_sha:
                return "方案汇报网页绑定的规范初查结果已变更，请用 build_web_report.py 重新生成汇报网页"
        expected_imgs, missing_imgs = _expected_deck_images(deck_path, deck_data)
        if missing_imgs:
            return "方案汇报清单引用的图片缺失：" + "；".join(missing_imgs) + "；请补齐原图或更新 deck.json 后重新生成汇报网页"
        if expected_imgs:
            prov_imgs = prov.get("images")
            if not isinstance(prov_imgs, list):
                return "方案汇报网页来源摘要缺少图片内容摘要，请用 build_web_report.py 重新生成汇报网页"
            prov_map: dict[tuple[str, int], str] = {}
            for entry in prov_imgs:
                if isinstance(entry, dict):
                    role = str(entry.get("role") or "")
                    try:
                        idx_val = int(entry.get("index", 0))
                    except (TypeError, ValueError):
                        idx_val = -1
                    prov_map[(role, idx_val)] = str(entry.get("sha256") or "")
            inline_digests = _extract_html_image_digests(html_text)
            changed_labels: list[str] = []
            for exp in expected_imgs:
                key = (exp["role"], exp["index"])
                if prov_map.get(key) != exp["sha256"] or exp["sha256"] not in inline_digests:
                    changed_labels.append(exp["label"])
            if changed_labels:
                return (
                    "方案汇报网页内嵌图片与当前原图不一致（"
                    + "、".join(changed_labels)
                    + " 内容已变更或未内联最新原图），请用 build_web_report.py 重新生成汇报网页"
                )
            if len(prov_imgs) != len(expected_imgs):
                return "方案汇报网页内嵌图片数量与当前 deck.json 不一致，请用 build_web_report.py 重新生成汇报网页"
    return None


def _quote_content_error(content: dict | None) -> str | None:
    if not isinstance(content, dict):
        return "报价单缺少报价明细或文件损坏"
    errs = content.get("cell_errors") or []
    if errs:
        return "报价单存在无效数值、未求值公式或异常单价：" + "；".join(str(e) for e in errs)
    return None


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
            if str(expected.get(key) or "").strip() != str(actual[key] or "").strip():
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
        if not isinstance(expected, dict) or str(expected.get("name") or "").strip() != str(actual["name"] or "").strip():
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
    xlsx_curr = str(content.get("currency") or "").strip().upper()
    if xlsx_curr and xlsx_curr != _quote_currency(quote):
        return False
    return True


def _plan_signature(plan: dict, floor_height=None) -> tuple:
    """平面几何指纹：整体平移不敏感（整楼对齐会平移各层），但墙体/房间/洞口/柱子及扣量必须一致。"""
    source = plan.get("source") if isinstance(plan.get("source"), dict) else {}
    bounds = plan.get("bounds") if isinstance(plan.get("bounds"), dict) else {}
    rooms = plan.get("rooms") if isinstance(plan.get("rooms"), list) else []
    walls = plan.get("walls") if isinstance(plan.get("walls"), list) else []
    columns = plan.get("columns") if isinstance(plan.get("columns"), list) else []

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
    if not xs:
        for col in columns:
            if not isinstance(col, dict):
                continue
            pt = point(col.get("center"))
            if pt:
                xs.append(pt[0])
                ys.append(pt[1])
            for raw in col.get("polygon") or []:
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

    def norm_spans(raw_spans):
        out = []
        for sp in raw_spans or []:
            if isinstance(sp, dict):
                a, b = sp.get("start"), sp.get("end")
            elif isinstance(sp, (list, tuple)) and len(sp) >= 2:
                a, b = sp[0], sp[1]
            else:
                continue
            try:
                lo, hi = sorted((round(float(a), 1), round(float(b), 1)))
                out.append((lo, hi))
            except (TypeError, ValueError):
                continue
        return tuple(sorted(out))

    def norm_cuts(raw_cuts):
        out = []
        for cut in raw_cuts or []:
            if not isinstance(cut, dict):
                continue
            cpoly = tuple(rel(pt) for pt in (cut.get("polygon") or []) if rel(pt) is not None)
            try:
                exposed = round(float(cut.get("exposed_mm") or 0), 1)
            except (TypeError, ValueError):
                exposed = 0.0
            out.append((cpoly, exposed))
        return tuple(sorted(out))

    # 与 build_web_report 的 3D 预览一致：单墙高度优先，否则继承楼层高度。
    inherited = floor_height or _plan_height(plan)[0] or 2800
    wall_sig = tuple(sorted(
        (
            str(wall.get("id", "")),
            rel(wall.get("start")),
            rel(wall.get("end")),
            round(float(wall.get("thickness") or 0), 1),
            round(float(wall.get("height") or inherited)),
            norm_spans(wall.get("column_spans")),
        )
        for wall in walls
        if isinstance(wall, dict)
    ))
    room_sig = tuple(sorted(
        (
            str(room.get("id", "")),
            str(room.get("name", "")),
            str(room.get("type") or ""),
            tuple(rel(pt) for pt in (room.get("polygon") or []) if rel(pt) is not None),
            norm_cuts(room.get("column_cuts")),
        )
        for room in rooms
        if isinstance(room, dict)
    ))
    openings = plan.get("openings") if isinstance(plan.get("openings"), list) else []
    opening_sig = tuple(sorted(
        (
            str(op.get("id", "")),
            str(op.get("type", "")),
            str(op.get("style", "")),
            str(op.get("wall", "")),
            round(float(op.get("offset") or 0), 1),
            round(float(op.get("width") or 0), 1),
            round(float(op.get("height") or 0), 1),
            round(float(op.get("sill") or 0), 1),
        )
        for op in openings
        if isinstance(op, dict)
    ))
    column_sig = tuple(sorted(
        (
            str(col.get("id", "")),
            rel(col.get("center")),
            round(float(col.get("width") or 0), 1),
            round(float(col.get("depth") or 0), 1),
            round(float(col.get("height") or inherited)),
            tuple(rel(pt) for pt in (col.get("polygon") or []) if rel(pt) is not None),
        )
        for col in columns
        if isinstance(col, dict)
    ))
    return (
        str(source.get("file") or ""),
        str(source.get("layout") or ""),
        round(float(bounds.get("width") or 0), 1),
        round(float(bounds.get("depth") or 0), 1),
        wall_sig,
        room_sig,
        opening_sig,
        column_sig,
    )


def _building_matches_plan(path: Path, plan: dict, expected_height: float | None = None) -> bool:
    doc = _load_json(path)
    if not isinstance(doc, dict) or not str(doc.get("schema", "")).startswith("design-agent/building@"):
        return False
    floors = doc.get("floors")
    if not isinstance(floors, list) or not floors or not isinstance(plan, dict):
        return False
    if str(plan.get("schema", "")).startswith("design-agent/building@"):
        return doc == plan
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


def _collect_verified_targets(
    report_dir: Path,
    plan_path: Path | None,
    plan_data: dict | None,
    plan_hash: str | None,
    expected_height: float | None,
    expected_status: str,
    deck_data: dict | None = None,
) -> dict[str, dict]:
    """构建当前项目已校验的平面/整楼目标表，供工程量、报价与交付核验统一口径。

    单层项目仅包含当前 plan_path；多层项目在关联的 building.json 通过几何与层高一致校验后，
    一并纳入该 building.json 及其盘上内容与嵌入一致的各楼层 plan_path。
    """
    targets: dict[str, dict] = {}
    if not plan_path or not plan_path.is_file() or not isinstance(plan_data, dict) or not plan_hash:
        return targets

    def _add_building_and_floors(b_path: Path, b_doc: dict) -> None:
        b_hash = _sha256(b_path)
        if not b_hash:
            return
        if _validate_building(b_path, b_doc):
            return
        bh, bs, bpf = _building_height_info(b_doc)
        try:
            b_mtime = b_path.stat().st_mtime
        except OSError:
            b_mtime = 0
        b_key = _norm_path_key(b_path)
        if b_key not in targets:
            targets[b_key] = {
                "path": b_path.resolve(),
                "kind": "building",
                "sha256": b_hash,
                "height": bh,
                "status": bs,
                "per_floor_heights": bpf,
                "mtime": b_mtime,
            }
        for floor in b_doc.get("floors") or []:
            if not isinstance(floor, dict) or floor.get("excluded") is True or not isinstance(floor.get("plan"), dict):
                continue
            ref = floor.get("plan_path")
            if not ref:
                continue
            fl_path = _resolve_ref(ref, b_path.parent)
            if not fl_path or not fl_path.is_file() or not _valid(fl_path):
                continue
            fl_key = _norm_path_key(fl_path)
            if fl_key in targets:
                continue
            fl_disk = _load_json(fl_path)
            if not isinstance(fl_disk, dict) or not str(fl_disk.get("schema", "")).startswith("design-agent/plan@"):
                continue
            disk_h, _disk_src, disk_status = _plan_height(fl_disk)
            embed_plan = floor["plan"]
            embed_h, _embed_src, _embed_status = _plan_height(embed_plan)
            fl_h = float(floor["height"]) if isinstance(floor.get("height"), (int, float)) else embed_h
            if disk_h is not None and fl_h is not None and abs(float(disk_h) - float(fl_h)) > 0.5:
                continue
            try:
                if _plan_signature(fl_disk, disk_h or fl_h) != _plan_signature(embed_plan, fl_h):
                    continue
            except (TypeError, ValueError, OverflowError):
                continue
            fl_hash = _sha256(fl_path)
            if not fl_hash:
                continue
            try:
                fl_mtime = fl_path.stat().st_mtime
            except OSError:
                fl_mtime = 0
            targets[fl_key] = {
                "path": fl_path.resolve(),
                "kind": "floor_plan",
                "level": floor.get("level"),
                "sha256": fl_hash,
                "height": disk_h if disk_h is not None else fl_h,
                "status": disk_status,
                "per_floor_heights": None,
                "missing_contour_rooms": _missing_contour_room_names(fl_disk),
                "mtime": fl_mtime,
            }

    schema = str(plan_data.get("schema", ""))
    if schema.startswith("design-agent/building@"):
        _add_building_and_floors(plan_path, plan_data)
        return targets

    try:
        p_mtime = plan_path.stat().st_mtime
    except OSError:
        p_mtime = 0
    targets[_norm_path_key(plan_path)] = {
        "path": plan_path.resolve(),
        "kind": "plan",
        "sha256": plan_hash,
        "height": expected_height,
        "status": expected_status,
        "per_floor_heights": None,
        "missing_contour_rooms": _missing_contour_room_names(plan_data),
        "mtime": p_mtime,
    }

    verified_building: Path | None = None
    if isinstance(deck_data, dict) and deck_data.get("building_json"):
        cand = _resolve_ref(deck_data.get("building_json"), report_dir)
        if cand and cand.is_file() and _valid(cand) and _building_matches_plan(cand, plan_data, expected_height):
            verified_building = cand
    if verified_building is None:
        cands = list(sorted(plan_path.parent.glob("*.building.json")))
        plain = plan_path.parent / "building.json"
        if plain.is_file() and plain not in cands:
            cands.append(plain)
        matched = [c for c in cands if _valid(c) and _building_matches_plan(c, plan_data, expected_height)]
        if len(matched) == 1:
            verified_building = matched[0]
    if verified_building is not None:
        b_doc = _load_json(verified_building)
        if isinstance(b_doc, dict):
            _add_building_and_floors(verified_building, b_doc)
    return targets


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

    # 2 平面数据：内容有效（支持单层 plan@ 或整楼 building@）+ 档案里有当前平面版本的验收记录
    plan_path = plan or (report_dir / 'plan.json')
    plan_data = _load_json(plan_path) if _valid(plan_path) else None
    building_stage2_errors: list[str] = []
    if isinstance(plan_data, dict) and str(plan_data.get("schema", "")).startswith("design-agent/building@"):
        building_stage2_errors = _validate_building(plan_path, plan_data)
        plan_content_ok = not building_stage2_errors
    else:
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
    if building_stage2_errors:
        plan_hint = '整楼平面数据校验未通过：' + '；'.join(building_stage2_errors)
    elif not plan_content_ok:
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

    deck = report_dir / 'deck.json'
    deck_data = _load_json(deck) if _valid(deck) else None
    verified_targets = _collect_verified_targets(
        report_dir, plan_path if plan_ready else None, plan_data, plan_hash,
        expected_height, expected_status, deck_data,
    ) if plan_ready else {}
    min_target_time = min((t["mtime"] for t in verified_targets.values()), default=plan_time)

    def _target_for(source_ref, base_dir: Path) -> dict | None:
        resolved = _resolve_ref(source_ref, base_dir)
        if resolved is None:
            return None
        return verified_targets.get(_norm_path_key(resolved))

    def _quantity_matches(path: Path) -> bool:
        doc = _load_json(path)
        if not isinstance(doc, dict):
            return False
        source = doc.get("source") if isinstance(doc.get("source"), dict) else {}
        target = _target_for(source.get("plan"), path.parent)
        if target is None or target.get("status") != "confirmed":
            return False
        try:
            if path.stat().st_mtime < target["mtime"]:
                return False
        except OSError:
            return False
        if not target.get("sha256") or source.get("planSha256") != target["sha256"]:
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
        # 外层 parameters 与 quantities.parameters 都是确认状态来源，任一层与当前目标层高不符即拒绝。
        for layer in layers:
            if not _height_matches(layer.get("storey_height"), layer.get("storey_height_status"), target["height"], target["status"]):
                return False
            if target.get("per_floor_heights") and not _per_floor_heights_match(layer.get("per_floor_heights"), target["per_floor_heights"]):
                return False
        if "quote" in doc and doc.get("quote") is not None:
            if not isinstance(doc.get("quote"), dict):
                return False
            if _quote_json_error(doc["quote"]) is not None:
                return False
            if _quote_missing_contour_error(target, doc["quote"]) is not None:
                return False
        return True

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
    raw_quantity = _glob_any(report_dir, ['quantity*.json', 'quote*.json', '*.quote.json'], min_target_time) if artifacts_allowed else []
    quantity_json = [p for p in raw_quantity if _quantity_matches(p)]

    quantity_ref = deck_data.get("quantity_json") if isinstance(deck_data, dict) else None
    bound_path = _resolve_ref(quantity_ref, deck.parent)
    bound = next((p for p in quantity_json if _same_path(p, bound_path)), None)
    quote_docs: dict[Path, tuple[int, dict, str]] = {}
    latest_pure_by_target: dict[str, int] = {}
    for qp in quantity_json:
        doc = _load_json(qp)
        try:
            mtime = qp.stat().st_mtime_ns
        except OSError:
            continue
        source = doc.get("source") if isinstance(doc, dict) and isinstance(doc.get("source"), dict) else {}
        src_path = _resolve_ref(source.get("plan"), qp.parent)
        tkey = _norm_path_key(src_path) if src_path else ""
        if isinstance(doc, dict) and isinstance(doc.get("quote"), dict):
            quote_docs[qp] = (mtime, doc["quote"], tkey)
        else:
            latest_pure_by_target[tkey] = max(latest_pure_by_target.get(tkey, 0), mtime)

    # 先按同源平面/整楼确定汇报使用的报价，不能根据待验收的工作簿反选，也不让不同楼层的报价互相冲突。
    current_quotes_by_target: dict[str, dict[Path, dict]] = {}
    for p, (stamp, quote, tkey) in quote_docs.items():
        if stamp >= latest_pure_by_target.get(tkey, 0):
            current_quotes_by_target.setdefault(tkey, {})[p] = quote

    quote_problem = None
    active_quote = None
    active_quote_by_target: dict[str, dict] = {}
    bound_target_key = quote_docs[bound][2] if bound in quote_docs else None
    if quantity_ref and not bound:
        quote_problem = 'deck.json 的 quantity_json 未指向当前工程量，请修正引用后重新生成汇报'
    elif bound in quote_docs:
        active_quote = current_quotes_by_target.get(bound_target_key or "", {}).get(bound)
        if active_quote is None:
            quote_problem = 'deck.json 的 quantity_json 早于最新工程量，请重新生成并引用当前报价'
        else:
            active_quote_by_target[bound_target_key or ""] = active_quote
    for tkey, qmap in current_quotes_by_target.items():
        if tkey in active_quote_by_target:
            continue
        first_quote = next(iter(qmap.values()))
        if any(q != first_quote for q in qmap.values()):
            quote_problem = '存在多份不同报价，请在 deck.json 的 quantity_json 指定本次使用的报价 JSON'
        else:
            active_quote_by_target[tkey] = first_quote
            if active_quote is None:
                active_quote = first_quote

    def _quote_matches(path: Path) -> bool:
        if quote_problem:
            return False
        meta = _quote_version(path)
        if not isinstance(meta, dict) or meta.get("schema") != "design-agent/quote-version@1":
            return False
        target = _target_for(meta.get("plan"), path.parent)
        if target is None or target.get("status") != "confirmed":
            return False
        try:
            if path.stat().st_mtime < target["mtime"]:
                return False
        except OSError:
            return False
        if not target.get("sha256") or meta.get("planSha256") != target["sha256"]:
            return False
        if not _height_matches(meta.get("storeyHeight"), meta.get("heightStatus"), target["height"], target["status"]):
            return False
        if target.get("per_floor_heights") and meta.get("perFloorHeights") is not None:
            if not _per_floor_heights_match(meta.get("perFloorHeights"), target["per_floor_heights"]):
                return False
        content = _quote_content(path)
        if content is None or not all(line["price"] > 0 for line in content["lines"]):
            return False
        if _quote_content_error(content) is not None:
            return False
        if content.get("total_label") and "不完整" in str(content["total_label"]):
            return False
        if "quoteComplete" in meta and meta.get("quoteComplete") is not True:
            return False
        tkey = _norm_path_key(target["path"])
        expected_quote = active_quote_by_target.get(tkey)
        if _xlsx_missing_contour_error(target, meta, content) is not None:
            return False
        if _xlsx_auto_qty_error(meta, content, has_expected_quote=(expected_quote is not None)) is not None:
            return False
        if _xlsx_currency_error(meta, content, expected_quote) is not None:
            return False
        try:
            if not _quote_content_valid(content):
                return False
        except InvalidOperation:
            return False
        if expected_quote is not None:
            if _quote_json_error(expected_quote) is not None or _quote_missing_contour_error(target, expected_quote) is not None:
                return False
            return _quote_content_matches(content, expected_quote)
        # 兼容先生成纯工程量 JSON，再单独导出带价格工作簿的流程。
        try:
            return path.stat().st_mtime_ns >= latest_pure_by_target.get(tkey, 0)
        except OSError:
            return False

    def _quote_target_key(path: Path) -> str | None:
        meta = _quote_version(path)
        if not isinstance(meta, dict):
            return None
        resolved = _resolve_ref(meta.get("plan"), path.parent)
        return _norm_path_key(resolved) if resolved else None

    bound_source_key: str | None = None
    if bound is not None:
        if bound in quote_docs:
            bound_source_key = quote_docs[bound][2] or None
        else:
            bdoc = _load_json(bound)
            bsource = bdoc.get("source") if isinstance(bdoc, dict) and isinstance(bdoc.get("source"), dict) else {}
            bplan = _resolve_ref(bsource.get("plan"), bound.parent)
            bound_source_key = _norm_path_key(bplan) if bplan else None
    primary_target_key = bound_source_key or (_norm_path_key(plan_path) if plan_ready else None)

    raw_quote_xlsx = _glob_any(report_dir, ['quote*.xlsx', '*.quote.xlsx'], min_target_time) if quantity_json else []
    # 同名工作簿存在时：仅当它与主报价同源（或损坏/缺版本）时用于防止同源旧表掩盖错误；
    # 若它是其他已校验楼层的合法报价单，不得因此过滤掉真正与汇报绑定 JSON 同源的主报价单。
    if bound and active_quote is not None:
        paired = bound.with_suffix(".xlsx")
        if bound.name.lower() == "quantity.json":
            paired = bound.with_name("quote.xlsx")
        if paired.is_file() and (paired.match("quote*.xlsx") or paired.match("*.quote.xlsx")):
            paired_tkey = _quote_target_key(paired)
            paired_is_other_valid_target = (
                paired_tkey is not None
                and primary_target_key is not None
                and paired_tkey != primary_target_key
                and paired_tkey in verified_targets
            )
            if not paired_is_other_valid_target:
                raw_quote_xlsx = [
                    p for p in raw_quote_xlsx
                    if _same_path(p, paired) or (_quote_target_key(p) != primary_target_key)
                ]
    quote_xlsx = [p for p in raw_quote_xlsx if _quote_matches(p)]
    if primary_target_key is not None:
        primary_quote_xlsx = [p for p in quote_xlsx if _quote_target_key(p) == primary_target_key]
        secondary_quote_xlsx = [p for p in quote_xlsx if _quote_target_key(p) != primary_target_key]
        quote_xlsx = primary_quote_xlsx + secondary_quote_xlsx
    else:
        primary_quote_xlsx = quote_xlsx
    stage4_done = bool(quantity_json) and (not with_quote or bool(primary_quote_xlsx))
    if quantity_json and with_quote and not primary_quote_xlsx:
        if quote_problem:
            stage4_hint = quote_problem
        elif quote_xlsx:
            stage4_hint = '缺少与汇报绑定工程量（deck.json quantity_json）同源的报价单 .xlsx，不能用其他楼层报价单替代'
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
    raw_outputs = _glob_any(report_dir, ['*.pptx', '*.html'], stamp)
    outputs: list[Path] = []
    html_prov_error = None
    for out_path in raw_outputs:
        if out_path.suffix.lower() == '.html':
            err = _html_provenance_error(out_path, deck, deck_data)
            if err is not None:
                if html_prov_error is None:
                    html_prov_error = err
                continue
        outputs.append(out_path)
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
            plan_ref = _resolve_ref(deck_data.get('plan_json'), deck.parent)
            if not _same_path(plan_ref, plan_path) and _target_for(deck_data.get('plan_json'), deck.parent) is None:
                deck_problem = 'deck.json 的 plan_json 不是当前平面或当前整楼数据'
        if deck_problem is None and deck_data.get('building_json'):
            building_ref = _resolve_ref(deck_data.get('building_json'), deck.parent)
            b_doc_ref = _load_json(building_ref) if (building_ref and building_ref.is_file() and _valid(building_ref)) else None
            b_ref_errors = _validate_building(building_ref, b_doc_ref) if (building_ref and isinstance(b_doc_ref, dict)) else ['建筑文件不存在或格式无效']
            if b_ref_errors:
                deck_problem = 'deck.json 的 building_json 校验未通过：' + '；'.join(b_ref_errors)
            elif not _building_matches_plan(building_ref, plan_data or {}, expected_height):
                deck_problem = 'deck.json 的 building_json 不是由当前平面与当前层高生成的建筑数据'
        if deck_problem is None and quantity_json and quantity_ref and not bound:
            deck_problem = 'deck.json 引用的 quantity_json 不是当前版本的工程量产物'
    if deck_problem is None and not outputs and html_prov_error:
        deck_problem = html_prov_error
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
