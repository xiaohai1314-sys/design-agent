#!/usr/bin/env python3
"""项目自动交付中心：检查七阶段缺件与版本错配，按约定命名归档并生成交付目录。

用法：
  python project_delivery.py --root <项目根目录> [--report-dir .design-agent/report] [--with-quote]
  python project_delivery.py --root <项目根目录> --dry-run --json

检查项：
- 缺件：复用 report-pack 的七阶段检查，列出未完成阶段与下一步；
- 错配：检查报价单/工程量/汇报引用是否仍绑定当前平面版本与层高；旧版报价替换当前文件后
  会指出具体错配文件与重建步骤；
- 过期：读取 .design-agent/versions/*/manifest.json 的 stale 清单，变更后未重算的旧成果不得归档；
- 归档：全部通过后按 <项目名>_<日期>_<版本> 目录归档，文件按 <项目名>_<类别>_<序号>.<扩展名> 命名，
  写出 delivery-manifest.json 与 交付目录.md。

输出 schema 为 design-agent/project-delivery@1。
"""
import argparse
import hashlib
import json
import re
import shutil
import sys
import time
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
CAD_SCRIPTS = SCRIPT_DIR.parents[1] / "cad" / "scripts"
REPORT_SCRIPTS = SCRIPT_DIR
for entry in (REPORT_SCRIPTS, CAD_SCRIPTS):
    if str(entry) not in sys.path:
        sys.path.insert(0, str(entry))

import pipeline_status as ps  # noqa: E402

SCHEMA = "design-agent/project-delivery@1"
MANIFEST_SCHEMA = "design-agent/delivery-manifest@1"
QUOTE_XLSX_PATTERNS = ("quote*.xlsx", "*.quote.xlsx")
QUANTITY_PATTERNS = ("quantity*.json", "quote*.json", "*.quote.json")

CATEGORY_BY_STAGE = {
    1: "项目档案",
    2: "平面数据",
    3: "规范初查",
    4: "工程量",
    5: "风格意向",
    6: "效果图",
    7: "汇报成果",
}


def _load_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return None


def _sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _safe_name(value, fallback="项目"):
    text = re.sub(r'[\\/:*?"<>|\s]+', "_", str(value or "").strip()).strip("._")
    return text or fallback


def _rel(root, path):
    try:
        return Path(path).resolve().relative_to(Path(root).resolve()).as_posix()
    except ValueError:
        return str(path)


def _category_for(path, stage):
    name = Path(path).name.lower()
    suffix = Path(path).suffix.lower()
    if stage == 3 and suffix in (".png", ".jpg", ".jpeg", ".webp"):
        return "规范初查标注图"
    if stage == 4:
        if suffix in (".xlsx", ".xls") or "quote" in name:
            return "报价单"
        return "工程量"
    if stage == 5:
        return "风格意向"
    if stage == 6:
        return "效果图"
    if stage == 7:
        if suffix == ".pptx":
            return "方案汇报"
        if suffix in (".html", ".htm"):
            return "方案汇报网页"
        if suffix == ".pdf":
            return "方案汇报PDF"
        return "汇报数据"
    return CATEGORY_BY_STAGE.get(stage, "成果")


def _mismatch(path, reason, rebuild_steps):
    return {
        "path": str(path),
        "reason": reason,
        "rebuild_steps": list(rebuild_steps),
    }


def _quote_rebuild(plan_path, target_path, prices_hint=None):
    prices = f" --prices {prices_hint}" if prices_hint else " --prices <单价表.json>"
    return [
        f"重新生成当前报价单：python plan_quantity.py --plan {plan_path}{prices} --out {target_path}",
        "重新生成工程量 JSON 并让 deck.json 的 quantity_json 指向当前版本",
        "重新生成汇报 PPT/网页后再次执行 project_delivery 归档",
    ]


def _quantity_rebuild(plan_path, target_path):
    return [
        f"重新计算工程量：python plan_quantity.py --plan {plan_path} --out {target_path}",
        "如该 JSON 内含报价，补 --prices <单价表.json> 重新生成报价",
        "同步更新 deck.json 引用后再次执行 project_delivery 归档",
    ]


def _scan_mismatches(root, report_dir, plan_path, plan_hash, profile_data, expected_height, expected_status, targets=None, profile_path=None):
    """检查报价单、工程量 JSON、汇报引用与当前平面/整楼/层高/工程量是否一致。"""
    mismatched = []
    plan_resolved = Path(plan_path).resolve() if plan_path else None
    active_quote = None
    active_quote_by_target = {}
    bound_quantity = None
    quantity_candidates = []
    deck_data = _load_json(report_dir / "deck.json")
    deck_quantity_ref = deck_data.get("quantity_json") if isinstance(deck_data, dict) else None
    bound_path = ps._resolve_ref(deck_quantity_ref, report_dir) if deck_quantity_ref else None
    verified_targets = targets if isinstance(targets, dict) else {}

    def _resolve_target(source_plan_path):
        if source_plan_path is not None and verified_targets:
            hit = verified_targets.get(ps._norm_path_key(source_plan_path))
            if hit is not None:
                return hit, ps._norm_path_key(source_plan_path)
            return None, None
        if plan_resolved and source_plan_path and not ps._same_path(source_plan_path, plan_resolved):
            return None, None
        fallback_key = ps._norm_path_key(plan_resolved) if plan_resolved else ""
        return {
            "path": plan_resolved,
            "kind": "plan",
            "sha256": plan_hash,
            "height": expected_height,
            "status": expected_status,
            "per_floor_heights": None,
        }, fallback_key

    def _building_error_detail(ref_path):
        if not ref_path or not Path(ref_path).is_file():
            return None
        bdoc = _load_json(ref_path)
        if isinstance(bdoc, dict) and str(bdoc.get("schema", "")).startswith("design-agent/building@"):
            errs = ps._validate_building(Path(ref_path), bdoc)
            if errs:
                return "整楼数据校验未通过：" + "；".join(errs)
        return None

    for pattern in QUANTITY_PATTERNS:
        for path in sorted(report_dir.glob(pattern)):
            if path in [item[0] for item in quantity_candidates]:
                continue
            doc = _load_json(path)
            if not isinstance(doc, dict):
                mismatched.append(_mismatch(path, "工程量/报价 JSON 损坏或不是有效 JSON", _quantity_rebuild(plan_path, path)))
                continue
            quantity_candidates.append((path, doc))
            source = doc.get("source") if isinstance(doc.get("source"), dict) else {}
            source_plan = ps._resolve_ref(source.get("plan"), path.parent)
            target, tkey = _resolve_target(source_plan)
            if source_plan and target is None:
                b_detail = _building_error_detail(source_plan)
                mismatched.append(_mismatch(path, b_detail or "引用的平面文件不是当前平面或当前整楼", _quantity_rebuild(source_plan if b_detail else plan_path, path)))
            elif target and target.get("sha256") and source.get("planSha256") and source.get("planSha256") != target["sha256"]:
                mismatched.append(_mismatch(path, "引用的平面版本已过期（planSha256 与当前平面不一致）", _quantity_rebuild(target.get("path") or plan_path, path)))
            else:
                t_height = target["height"] if target else expected_height
                t_status = target["status"] if target else expected_status
                t_per_floor = target.get("per_floor_heights") if target else None
                outer = doc.get("parameters")
                inner = (doc.get("quantities") or {}).get("parameters") if isinstance(doc.get("quantities"), dict) else None
                layers = [layer for layer in (outer, inner) if isinstance(layer, dict)]
                height_ok = True
                for layer in layers:
                    if not ps._height_matches(layer.get("storey_height"), layer.get("storey_height_status"), t_height, t_status):
                        height_ok = False
                        break
                    if t_per_floor and not ps._per_floor_heights_match(layer.get("per_floor_heights"), t_per_floor):
                        height_ok = False
                        break
                if layers and t_status != "confirmed":
                    mismatched.append(_mismatch(path, "工程量/报价 JSON 对应楼层或整楼的层高尚未确认（pending），不能按正式版交付", _quantity_rebuild((target.get("path") if target else None) or plan_path, path)))
                elif layers and not height_ok:
                    mismatched.append(_mismatch(path, "工程量/报价 JSON 的层高或确认状态与当前项目不一致", _quantity_rebuild((target.get("path") if target else None) or plan_path, path)))
                if "quote" in doc and doc.get("quote") is not None:
                    if not isinstance(doc.get("quote"), dict):
                        mismatched.append(_mismatch(path, "工程量 JSON 内 quote 字段格式无效，不能按当前版交付", _quantity_rebuild((target.get("path") if target else None) or plan_path, path)))
                    else:
                        quote = doc["quote"]
                        json_err = ps._quote_json_error(quote)
                        contour_err = ps._quote_missing_contour_error(target, quote)
                        if json_err:
                            mismatched.append(_mismatch(path, json_err, _quantity_rebuild((target.get("path") if target else None) or plan_path, path)))
                        elif contour_err:
                            mismatched.append(_mismatch(path, contour_err, _quantity_rebuild((target.get("path") if target else None) or plan_path, path)))
                        else:
                            if tkey is not None and (tkey not in active_quote_by_target or (bound_path and ps._same_path(path, bound_path))):
                                active_quote_by_target[tkey] = quote
                            if active_quote is None or (bound_path and ps._same_path(path, bound_path)):
                                active_quote = quote
                                bound_quantity = path
    if bound_path and not any(ps._same_path(bound_path, path) for path, _ in quantity_candidates):
        mismatched.append(_mismatch(
            report_dir / "deck.json",
            "deck.json 的 quantity_json 未指向当前工程量产物",
            ["重新生成当前工程量并修正 deck.json 的 quantity_json 引用", "重新生成汇报后再次执行 project_delivery 归档"],
        ))

    for pattern in QUOTE_XLSX_PATTERNS:
        for path in sorted(report_dir.glob(pattern)):
            meta = ps._quote_version(path)
            if not isinstance(meta, dict):
                mismatched.append(_mismatch(path, "报价单缺少版本校验表或文件损坏（疑似旧版/手工替换文件）", _quote_rebuild(plan_path, path)))
                continue
            if meta.get("schema") != "design-agent/quote-version@1":
                mismatched.append(_mismatch(path, "报价单版本信息格式不正确", _quote_rebuild(plan_path, path)))
                continue
            meta_plan = ps._resolve_ref(meta.get("plan"), path.parent)
            target, tkey = _resolve_target(meta_plan)
            if meta_plan and target is None:
                b_detail = _building_error_detail(meta_plan)
                mismatched.append(_mismatch(path, b_detail or "报价单绑定的平面文件不是当前平面或当前整楼（疑似旧版报价替换了当前文件）", _quote_rebuild(meta_plan if b_detail else plan_path, path)))
                continue
            rebuild_src = (target.get("path") if target else None) or plan_path
            t_sha = target.get("sha256") if target else plan_hash
            if t_sha and meta.get("planSha256") != t_sha:
                mismatched.append(_mismatch(path, "报价单引用的平面版本已过期（旧版报价替换了当前文件）", _quote_rebuild(rebuild_src, path)))
                continue
            t_height = target["height"] if target else expected_height
            t_status = target["status"] if target else expected_status
            t_per_floor = target.get("per_floor_heights") if target else None
            if t_status != "confirmed":
                mismatched.append(_mismatch(path, "报价单对应楼层或整楼的层高尚未确认（pending），不能按正式版交付", _quote_rebuild(rebuild_src, path)))
                continue
            if not ps._height_matches(meta.get("storeyHeight"), meta.get("heightStatus"), t_height, t_status):
                mismatched.append(_mismatch(path, "报价单的层高或确认状态与当前项目不一致", _quote_rebuild(rebuild_src, path)))
                continue
            if t_per_floor and meta.get("perFloorHeights") is not None:
                if not ps._per_floor_heights_match(meta.get("perFloorHeights"), t_per_floor):
                    mismatched.append(_mismatch(path, "整楼报价单的分楼层层高与当前建筑不一致", _quote_rebuild(rebuild_src, path)))
                    continue
            content = ps._quote_content(path)
            if content is None:
                mismatched.append(_mismatch(path, "报价单缺少报价明细或文件损坏", _quote_rebuild(rebuild_src, path)))
                continue
            if content.get("total_label") and "不完整" in str(content["total_label"]):
                mismatched.append(_mismatch(path, "报价单标记为报价不完整（存在缺轮廓/缺项/待补单价），不能按正式版交付", _quote_rebuild(rebuild_src, path)))
                continue
            if "quoteComplete" in meta and meta.get("quoteComplete") is not True:
                mismatched.append(_mismatch(path, f"报价单版本元数据标记为报价不完整（quoteComplete={meta.get('quoteComplete')!r}），不能按正式版交付", _quote_rebuild(rebuild_src, path)))
                continue
            content_err = ps._quote_content_error(content)
            if content_err:
                mismatched.append(_mismatch(path, content_err, _quote_rebuild(rebuild_src, path)))
                continue
            expected_quote = active_quote_by_target.get(tkey) if tkey is not None else active_quote
            xlsx_contour_err = ps._xlsx_missing_contour_error(target, meta, content)
            if xlsx_contour_err:
                mismatched.append(_mismatch(path, xlsx_contour_err, _quote_rebuild(rebuild_src, path)))
                continue
            auto_qty_err = ps._xlsx_auto_qty_error(meta, content, has_expected_quote=(expected_quote is not None))
            if auto_qty_err:
                mismatched.append(_mismatch(path, auto_qty_err, _quote_rebuild(rebuild_src, path)))
                continue
            curr_err = ps._xlsx_currency_error(meta, content, expected_quote)
            if curr_err:
                mismatched.append(_mismatch(path, curr_err, _quote_rebuild(rebuild_src, path)))
                continue
            try:
                valid = ps._quote_content_valid(content)
            except Exception:
                valid = False
            if not valid:
                mismatched.append(_mismatch(path, "报价单公式链不完整（明细/小计/费用/合计未联动）", _quote_rebuild(rebuild_src, path)))
                continue
            if expected_quote is not None and not ps._quote_content_matches(content, expected_quote):
                mismatched.append(_mismatch(path, "报价单明细与当前工程量 JSON 的报价不一致（疑似旧版报价替换了当前文件）", _quote_rebuild(rebuild_src, path)))
                continue

    if isinstance(deck_data, dict):
        if deck_data.get("project_profile"):
            profile_ref = ps._resolve_ref(deck_data.get("project_profile"), report_dir)
            expected_profile_path = Path(profile_path) if profile_path else (report_dir / "project.json")
            if profile_ref and expected_profile_path.exists() and not ps._same_path(profile_ref, expected_profile_path):
                mismatched.append(_mismatch(
                    report_dir / "deck.json",
                    "deck.json 的 project_profile 未绑定当前项目档案",
                    ["修正 deck.json 的 project_profile 后重新生成汇报", "再次执行 project_delivery 归档"],
                ))
        if deck_data.get("plan_json") and plan_resolved:
            deck_plan_ref = ps._resolve_ref(deck_data.get("plan_json"), report_dir)
            deck_target, _ = _resolve_target(deck_plan_ref)
            if deck_plan_ref and deck_target is None:
                mismatched.append(_mismatch(
                    report_dir / "deck.json",
                    "deck.json 的 plan_json 不是当前平面或当前整楼数据",
                    ["修正 deck.json 的 plan_json 后重新生成汇报", "再次执行 project_delivery 归档"],
                ))
        if deck_data.get("building_json"):
            deck_b_ref = ps._resolve_ref(deck_data.get("building_json"), report_dir)
            b_detail = _building_error_detail(deck_b_ref)
            if b_detail:
                mismatched.append(_mismatch(
                    report_dir / "deck.json",
                    f"deck.json 的 building_json 无效：{b_detail}",
                    ["补齐或同步整楼 building.json 各楼层数据与层高后重新生成工程量与汇报", "再次执行 project_delivery 归档"],
                ))
        deck_file = report_dir / "deck.json"
        html_files = sorted(report_dir.glob("*.html"))
        valid_htmls = []
        invalid_htmls = []
        for html_path in html_files:
            html_err = ps._html_provenance_error(html_path, deck_file, deck_data)
            if html_err:
                invalid_htmls.append((html_path, html_err))
            else:
                valid_htmls.append(html_path)
        # 若目录内已存在与当前 deck.json / 图片 / 报价一致的正式网页，则历史备份网页不阻断归档（且不会被第 7 阶段收入交付清单）
        if invalid_htmls and not valid_htmls:
            for html_path, html_err in invalid_htmls:
                mismatched.append(_mismatch(
                    html_path,
                    html_err,
                    [
                        f"python build_web_report.py --manifest {deck_file} --out {html_path}",
                        "重新生成方案汇报网页后再次执行 project_delivery 归档",
                    ],
                ))
    return mismatched, active_quote, bound_quantity


def _artifact_binding(path):
    """读取成果绑定的源平面路径与内嵌平面哈希：(bound_plan_path, plan_sha256, has_building_ref)。"""
    path = Path(path)
    suffix = path.suffix.lower()
    if suffix == ".json":
        doc = _load_json(path)
        if not isinstance(doc, dict):
            return None, None, False
        has_building_ref = bool(doc.get("building_json"))
        source = doc.get("source") if isinstance(doc.get("source"), dict) else {}
        if source.get("planSha256") or source.get("plan"):
            bound_plan = ps._resolve_ref(source.get("plan"), path.parent) if source.get("plan") else None
            sha = str(source["planSha256"]) if source.get("planSha256") else None
            return bound_plan, sha, has_building_ref
        ref = doc.get("quantity_json")
        if ref:
            quantity_path = ps._resolve_ref(ref, path.parent)
            if quantity_path and Path(quantity_path).is_file():
                quantity = _load_json(quantity_path)
                if isinstance(quantity, dict):
                    qsource = quantity.get("source") if isinstance(quantity.get("source"), dict) else {}
                    if qsource.get("planSha256") or qsource.get("plan"):
                        bound_plan = ps._resolve_ref(qsource.get("plan"), Path(quantity_path).parent) if qsource.get("plan") else None
                        sha = str(qsource["planSha256"]) if qsource.get("planSha256") else None
                        return bound_plan, sha, has_building_ref
        return None, None, has_building_ref
    if suffix in (".xlsx", ".xls"):
        meta = ps._quote_version(path)
        if isinstance(meta, dict) and (meta.get("planSha256") or meta.get("plan")):
            bound_plan = ps._resolve_ref(meta.get("plan"), path.parent) if meta.get("plan") else None
            sha = str(meta["planSha256"]) if meta.get("planSha256") else None
            return bound_plan, sha, False
    return None, None, False


def _artifact_plan_hash(path):
    """读取成果内嵌的活动平面哈希；无法判断时返回 None。"""
    _, sha, _ = _artifact_binding(path)
    return sha


def _stale_binding_ok(path, plan_hash, targets=None):
    bound_plan, embedded, _ = _artifact_binding(path)
    if embedded is None:
        return True
    if isinstance(targets, dict) and targets and bound_plan is not None:
        target = targets.get(ps._norm_path_key(bound_plan))
        if target is not None and target.get("sha256"):
            return embedded == target["sha256"]
        return False
    if not plan_hash:
        return True
    return embedded == plan_hash


def _bound_plan_unaffected_by_manifest(path, manifest, root, plan_hash, targets=None):
    """判断被标记过期的成果是否仅绑定了未被该版本修改的单层平面且内容哈希仍然有效。

    例如仅修改二层层高时，绑定到一层 plan.json 的工程量/报价即使重算，输出字节也与变更前一致；
    只要该版本未改一层平面且无主材变更、成果内嵌哈希仍匹配当前一层平面，就不应永久判定过期。
    """
    change = manifest.get("change") if isinstance(manifest.get("change"), dict) else {}
    if change.get("material_change"):
        return False
    bound_plan, embedded_hash, has_building_ref = _artifact_binding(path)
    if has_building_ref or bound_plan is None or not embedded_hash or not Path(bound_plan).is_file():
        return False
    bound_resolved = Path(bound_plan).resolve()
    bound_doc = _load_json(bound_resolved)
    if not isinstance(bound_doc, dict) or not str(bound_doc.get("schema", "")).startswith("design-agent/plan@"):
        return False
    modified_paths = set()
    for entry in manifest.get("modified") or []:
        if not isinstance(entry, dict) or not entry.get("path"):
            continue
        mp = Path(entry["path"])
        if not mp.is_absolute():
            mp = Path(root) / mp
        try:
            modified_paths.add(str(mp.resolve()))
        except OSError:
            modified_paths.add(str(mp))
    if str(bound_resolved) in modified_paths:
        return False
    change_level = change.get("level")
    if change_level is not None:
        bound_level = bound_doc.get("level")
        if bound_level is not None and str(bound_level) == str(change_level):
            return False
    try:
        current_bound_hash = _sha256(bound_resolved)
    except OSError:
        return False
    if embedded_hash != current_bound_hash:
        return False
    return _stale_binding_ok(path, plan_hash, targets=targets)


def _deck_rebuilt_from_fresh_inputs(path, detail_by_key, plan_hash, targets=None):
    """deck.json 仅保存产物路径时，若所引用的工程量已绑定新平面且同目录汇报文件已实际重建，不误判过期。"""
    path = Path(path)
    if path.name.lower() != "deck.json":
        return False
    doc = _load_json(path)
    if not isinstance(doc, dict):
        return False
    q_ref = doc.get("quantity_json")
    if not q_ref:
        return False
    q_path = ps._resolve_ref(q_ref, path.parent)
    if not q_path or not Path(q_path).is_file():
        return False
    if not _stale_binding_ok(q_path, plan_hash, targets=targets):
        return False
    q_detail = detail_by_key.get(str(Path(q_path).resolve()))
    if q_detail and q_detail.get("sha256"):
        try:
            if _sha256(q_path) == q_detail["sha256"]:
                return False
        except OSError:
            return False
    # 至少有一份 .html / .pptx 汇报已真正重新生成（字节不同于变更前记录），且未遗留未重建的旧汇报
    report_outputs = [p for p in sorted(path.parent.iterdir()) if p.is_file() and p.suffix.lower() in (".html", ".pptx")]
    if not report_outputs:
        return False
    any_fresh = False
    for out_p in report_outputs:
        out_detail = detail_by_key.get(str(out_p.resolve()))
        if out_detail and out_detail.get("sha256"):
            try:
                if _sha256(out_p) == out_detail["sha256"]:
                    return False
                any_fresh = True
            except OSError:
                return False
        else:
            any_fresh = True
    return any_fresh


def _stale_from_versions(root, plan_path=None, plan_hash=None, targets=None):
    """按仍未撤销的活动版本与内容哈希计算过期成果；已回滚版本不再阻断。"""
    root = Path(root)
    versions_dir = root / ".design-agent" / "versions"
    stale_by_path = {}
    if not versions_dir.is_dir():
        return []
    manifests = []
    for manifest_path in sorted(versions_dir.glob("*/manifest.json")):
        manifest = _load_json(manifest_path)
        if not isinstance(manifest, dict):
            continue
        # 已回滚的版本不再产生过期影响；其他未撤销版本仍按各自清单保留
        if manifest.get("rollbacks"):
            continue
        created = manifest.get("created_at") or ""
        if isinstance(manifest.get("created_ts"), (int, float)):
            created_ts = float(manifest["created_ts"])
        else:
            try:
                created_ts = time.mktime(time.strptime(created[:19], "%Y-%m-%dT%H:%M:%S"))
            except (ValueError, OverflowError):
                try:
                    created_ts = manifest_path.stat().st_mtime
                except OSError:
                    created_ts = 0
        manifests.append((created_ts, manifest_path, manifest))
    # 同一成果被多个活动版本标记时，以最新版本为准
    for created_ts, manifest_path, manifest in sorted(manifests, key=lambda item: item[0], reverse=True):
        detail_by_key = {}
        for detail in manifest.get("stale_details") or []:
            if not isinstance(detail, dict) or not detail.get("path"):
                continue
            raw = str(detail["path"])
            detail_by_key[raw] = detail
            candidate = Path(raw)
            if not candidate.is_absolute():
                candidate = root / candidate
            try:
                detail_by_key[str(candidate.resolve())] = detail
            except OSError:
                pass
        for raw in manifest.get("stale") or []:
            path = Path(raw)
            if not path.is_absolute():
                path = root / path
            try:
                key = str(path.resolve())
            except OSError:
                key = str(path)
            if key in stale_by_path:
                continue
            detail = detail_by_key.get(str(raw)) or detail_by_key.get(str(path)) or detail_by_key.get(key)
            if detail is not None and "sha256" in detail:
                expected_hash = detail.get("sha256")
                if not path.exists():
                    stale_by_path[key] = {
                        "path": str(raw),
                        "version_id": manifest.get("version_id"),
                        "reason": "设计变更后旧成果已过期且文件不存在",
                        "rebuild": "按变更后的平面/档案重新生成该成果",
                    }
                    continue
                try:
                    current_hash = _sha256(path)
                except OSError:
                    current_hash = None
                if expected_hash and current_hash == expected_hash:
                    if _bound_plan_unaffected_by_manifest(path, manifest, root, plan_hash, targets=targets):
                        continue
                    if _deck_rebuilt_from_fresh_inputs(path, detail_by_key, plan_hash, targets=targets):
                        continue
                    stale_by_path[key] = {
                        "path": str(raw),
                        "version_id": manifest.get("version_id"),
                        "reason": "设计变更后尚未重算（文件内容与变更时一致，仅修改时间无效）",
                        "rebuild": "按最新平面与层高重新生成该成果后再次执行 project_delivery 归档",
                    }
                    continue
                if not _stale_binding_ok(path, plan_hash, targets=targets):
                    stale_by_path[key] = {
                        "path": str(raw),
                        "version_id": manifest.get("version_id"),
                        "reason": "设计变更后成果未绑定当前活动平面版本，需按最新平面重算",
                        "rebuild": "按最新平面与层高重新生成该成果后再次执行 project_delivery 归档",
                    }
                    continue
                # 内容已变化且（可校验时）绑定了当前活动平面，视为已重算
                continue
            # 兼容旧版清单：没有内容哈希时退回修改时间判断
            if not path.exists():
                stale_by_path[key] = {
                    "path": str(raw),
                    "version_id": manifest.get("version_id"),
                    "reason": "设计变更后旧成果已过期且文件不存在",
                    "rebuild": "按变更后的平面/档案重新生成该成果",
                }
                continue
            try:
                mtime = path.stat().st_mtime
            except OSError:
                mtime = 0
            if mtime <= created_ts + 1:
                stale_by_path[key] = {
                    "path": str(raw),
                    "version_id": manifest.get("version_id"),
                    "reason": "设计变更后尚未重算（文件早于变更版本）",
                    "rebuild": "按最新平面与层高重新生成该成果后再次执行 project_delivery 归档",
                }
    return sorted(stale_by_path.values(), key=lambda item: item["path"])


def _deliverable_files(report_dir, stages):
    """按阶段证据收集需要归档的正式成果，避免把过程脚本/缓存混进交付目录。"""
    files = []
    seen = set()
    for stage in stages:
        if not stage.get("done") or stage.get("skipped"):
            continue
        for raw in stage.get("evidence") or []:
            path = Path(raw)
            if not path.is_file():
                continue
            resolved = path.resolve()
            if resolved in seen:
                continue
            # 只归档当前 report_dir 下的成果（或项目档案/平面等被明确引用的文件）
            seen.add(resolved)
            files.append((stage["stage"], path))
    return files


def _naming_plan(project_name, date_text, files):
    counters = {}
    named = []
    for stage, path in files:
        category = _category_for(path, stage)
        index = counters.get(category, 0) + 1
        counters[category] = index
        suffix = path.suffix.lower()
        delivery_name = f"{project_name}_{category}_{index:02d}{suffix}"
        named.append({
            "stage": stage,
            "category": category,
            "source": str(path.resolve()),
            "source_rel": None,
            "delivery_name": delivery_name,
            "size": path.stat().st_size,
            "sha256": _sha256(path),
        })
    return named


def _render_index(result, files, stages):
    lines = [
        f"# 交付目录：{result['naming']['project']}",
        "",
        f"- 交付批次：{result['naming']['delivery_name']}",
        f"- 生成时间：{result['generated_at']}",
        f"- 归档目录：{result.get('delivery_dir') or '（尚未归档）'}",
        "",
        "## 交付文件",
        "",
        "| 交付文件名 | 类别 | 阶段 | 来源 | 大小 |",
        "| --- | --- | --- | --- | --- |",
    ]
    for item in files:
        lines.append(
            f"| {item['delivery_name']} | {item['category']} | 第 {item['stage']} 阶段 | "
            f"{item.get('source_rel') or item['source']} | {item['size']} B |"
        )
    lines.append("")
    lines.append("## 阶段检查")
    lines.append("")
    for stage in stages:
        mark = "跳过" if stage.get("skipped") else ("通过" if stage.get("done") else "缺失")
        lines.append(f"- 第 {stage['stage']} 阶段 {stage['name']}：{mark}")
    if result.get("mismatched"):
        lines.append("")
        lines.append("## 错配文件与重建步骤")
        for item in result["mismatched"]:
            lines.append(f"- {item['path']}：{item['reason']}")
            for step in item.get("rebuild_steps") or []:
                lines.append(f"  - {step}")
    if result.get("stale"):
        lines.append("")
        lines.append("## 变更后待重算的旧成果")
        for item in result["stale"]:
            lines.append(f"- {item['path']}：{item['reason']}；{item.get('rebuild')}")
    lines.append("")
    lines.append("## 交付前核对")
    lines.append("- 本目录由 project_delivery 自动生成；修改任何源文件后需重新执行交付中心检查与归档。")
    return "\n".join(lines) + "\n"


def build_delivery(
    root,
    report_dir=None,
    plan=None,
    profile=None,
    skip=None,
    with_quote=False,
    name=None,
    out_dir=None,
    version=None,
    dry_run=False,
):
    root = Path(root).resolve()
    report_dir = Path(report_dir).resolve() if report_dir else (root / ".design-agent" / "report")
    plan_path = Path(plan).resolve() if plan else (report_dir / "plan.json")
    profile_path = Path(profile).resolve() if profile else (report_dir / "project.json")
    profile_data = _load_json(profile_path) if profile_path.is_file() else None
    plan_data = _load_json(plan_path) if plan_path.is_file() else None
    inspect = ps.inspect(report_dir, plan_path if plan_path.is_file() else None, profile_path if profile_path.is_file() else None, set(skip or []), with_quote)
    stages = inspect.get("stages") or []

    missing = []
    for stage in stages:
        if not stage.get("done") and not stage.get("skipped"):
            missing.append({
                "stage": stage["stage"],
                "name": stage["name"],
                "reason": stage.get("hint") or "阶段未完成",
                "next_step": stage.get("hint") or "完成该阶段后重新执行 project_delivery",
            })

    plan_hash = ps._sha256(plan_path) if plan_path.is_file() else None
    expected_height, expected_status = ps._effective_height(plan_data or {}, profile_data or {})
    deck_data = _load_json(report_dir / "deck.json")
    verified_targets = ps._collect_verified_targets(
        report_dir,
        plan_path if plan_path.is_file() else None,
        plan_data,
        plan_hash,
        expected_height,
        expected_status,
        deck_data,
    )
    mismatched, active_quote, bound_quantity = _scan_mismatches(
        root, report_dir, plan_path if plan_path.is_file() else None,
        plan_hash, profile_data or {}, expected_height, expected_status,
        targets=verified_targets,
        profile_path=profile_path if profile_path.is_file() else None,
    )
    stale = _stale_from_versions(
        root,
        plan_path if plan_path.is_file() else None,
        plan_hash,
        targets=verified_targets,
    )

    project_name = _safe_name(
        name or (profile_data or {}).get("name") or (profile_data or {}).get("title") or root.name,
        "项目",
    )
    date_text = time.strftime("%Y%m%d")
    if not version:
        version = "v1"
        out_base = Path(out_dir).resolve() if out_dir else (root / "交付归档")
        if out_base.is_dir():
            existing = sorted(out_base.glob(f"{project_name}_{date_text}_v*"))
            numbers = []
            for folder in existing:
                match = re.search(r"_v(\d+)$", folder.name)
                if match:
                    numbers.append(int(match.group(1)))
            if numbers:
                version = f"v{max(numbers) + 1}"
    delivery_name = f"{project_name}_{date_text}_{version}"
    out_base = Path(out_dir).resolve() if out_dir else (root / "交付归档")
    delivery_dir = out_base / delivery_name

    files = _deliverable_files(report_dir, stages)
    named = _naming_plan(project_name, date_text, files)
    for item in named:
        try:
            item["source_rel"] = Path(item["source"]).resolve().relative_to(root).as_posix()
        except ValueError:
            item["source_rel"] = item["source"]

    blockers = []
    if missing:
        blockers.append(f"缺少 {len(missing)} 个阶段产物")
    if mismatched:
        blockers.append(f"发现 {len(mismatched)} 个版本错配文件")
    if stale:
        blockers.append(f"有 {len(stale)} 项旧成果待重算")
    if not named:
        blockers.append("没有可归档的正式成果")
    ready = not blockers and inspect.get("nextStage") is None

    result = {
        "schema": SCHEMA,
        "ok": True,
        "ready": ready,
        "dry_run": bool(dry_run),
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "project": project_name,
        "naming": {
            "project": project_name,
            "date": date_text,
            "version": version,
            "delivery_name": delivery_name,
            "convention": "<项目名>_<日期>_<版本>/<项目名>_<类别>_<序号>.<扩展名>",
        },
        "delivery_dir": None,
        "manifest_path": None,
        "index_path": None,
        "files": named,
        "missing": missing,
        "mismatched": mismatched,
        "stale": stale,
        "blockers": blockers,
        "stages": [
            {"stage": s["stage"], "name": s["name"], "done": s["done"], "skipped": s["skipped"], "hint": s["hint"]}
            for s in stages
        ],
        "next_steps": [],
        "rebuild_steps": [],
        "errors": [],
    }
    for item in mismatched:
        for step in item.get("rebuild_steps") or []:
            if step not in result["rebuild_steps"]:
                result["rebuild_steps"].append(step)
    for item in stale:
        step = item.get("rebuild")
        if step and step not in result["rebuild_steps"]:
            result["rebuild_steps"].append(step)
    for item in missing:
        step = item.get("next_step")
        if step and step not in result["next_steps"]:
            result["next_steps"].append(step)

    if ready and not dry_run:
        if delivery_dir.exists():
            result["ok"] = False
            result["errors"].append(f"交付目录已存在：{delivery_dir}")
            return result
        delivery_dir.mkdir(parents=True, exist_ok=False)
        for item in named:
            target = delivery_dir / item["delivery_name"]
            shutil.copy2(item["source"], target)
            item["delivery_path"] = _rel(root, target)
        result["delivery_dir"] = _rel(root, delivery_dir)
        manifest_path = delivery_dir / "delivery-manifest.json"
        index_path = delivery_dir / "交付目录.md"
        manifest = {
            "schema": MANIFEST_SCHEMA,
            "delivery": {key: result[key] for key in ("schema", "generated_at", "project", "naming", "ready")},
            "files": named,
            "stages": result["stages"],
            "missing": missing,
            "mismatched": mismatched,
            "stale": stale,
            "plan": _rel(root, plan_path) if plan_path.exists() else None,
            "planSha256": plan_hash,
            "profile": _rel(root, profile_path) if profile_path.exists() else None,
            "rebuild_steps": result["rebuild_steps"],
        }
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        result["manifest_path"] = _rel(root, manifest_path)
        result["index_path"] = _rel(root, index_path)
        index_path.write_text(_render_index(result, named, stages), encoding="utf-8")
    elif ready and dry_run:
        result["delivery_dir"] = _rel(root, delivery_dir)
    return result


def format_text(result):
    lines = ["# 项目自动交付中心"]
    if result.get("errors"):
        lines.append("- 错误：" + "；".join(result["errors"]))
        return "\n".join(lines)
    naming = result.get("naming") or {}
    lines.append(f"- 项目：{result.get('project')}；交付批次：{naming.get('delivery_name')}")
    lines.append(
        f"- 状态：{'可以交付并归档' if result.get('ready') else '尚不能交付（存在阻断项）'}"
        + ("（演练模式，未写文件）" if result.get("dry_run") else "")
    )
    for blocker in result.get("blockers") or []:
        lines.append(f"- 阻断项：{blocker}")
    for item in result.get("missing") or []:
        lines.append(f"- 缺件：第 {item['stage']} 阶段 {item['name']} —— {item['reason']}")
    for item in result.get("mismatched") or []:
        lines.append(f"- 错配文件：{item['path']} —— {item['reason']}")
        for step in item.get("rebuild_steps") or []:
            lines.append(f"  - 重建：{step}")
    for item in result.get("stale") or []:
        lines.append(f"- 过期旧成果：{item['path']} —— {item['reason']}")
    files = result.get("files") or []
    if files:
        lines.append(f"- 归档文件（{len(files)} 个）：")
        for item in files:
            lines.append(f"  - {item['delivery_name']} ← {item['source_rel'] or item['source']}（{item['category']}）")
    if result.get("delivery_dir"):
        lines.append(f"- 交付目录：{result['delivery_dir']}")
    if result.get("index_path"):
        lines.append(f"- 交付目录清单：{result['index_path']}")
    if result.get("rebuild_steps"):
        lines.append("- 重建步骤：")
        for step in result["rebuild_steps"]:
            lines.append(f"  - {step}")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description="项目自动交付中心：缺件检查、版本错配、自动命名归档")
    parser.add_argument("--root", required=True)
    parser.add_argument("--report-dir")
    parser.add_argument("--plan")
    parser.add_argument("--profile")
    parser.add_argument("--skip", help="跳过的阶段号，逗号分隔")
    parser.add_argument("--with-quote", action="store_true")
    parser.add_argument("--name", help="项目名，用于交付命名")
    parser.add_argument("--out-dir", help="归档根目录，默认 <root>/交付归档")
    parser.add_argument("--version", help="版本号，如 v1；默认自动递增")
    parser.add_argument("--dry-run", action="store_true", help="只检查与演练，不写归档目录")
    parser.add_argument("--out", help="输出 JSON 路径")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    args = parser.parse_args()
    skip = set()
    if args.skip:
        for part in args.skip.split(","):
            if part.strip().isdigit():
                skip.add(int(part.strip()))
    result = build_delivery(
        args.root,
        args.report_dir,
        args.plan,
        args.profile,
        skip,
        args.with_quote,
        args.name,
        args.out_dir,
        args.version,
        args.dry_run,
    )
    if args.out:
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(format_text(result))
        if args.out:
            print(f"- 已写入 {Path(args.out).resolve()}")
    return 0 if result.get("ok") and result.get("ready") else 1


if __name__ == "__main__":
    raise SystemExit(main())
