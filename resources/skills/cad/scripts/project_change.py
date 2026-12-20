#!/usr/bin/env python3
"""项目设计变更联动：预览影响范围、生成新版本并更新档案/平面/整楼数据，或回滚到指定版本。

用法：
  python project_change.py --root <项目根目录> --action preview --change '{"storey_height_mm":3900,"level":3}'
  python project_change.py --root <项目根目录> --action apply --change '{"storey_height_mm":3900}'
  python project_change.py --root <项目根目录> --action rollback --version-id v_...
  python project_change.py --root <项目根目录> --action list

变更记录与备份保存在 <项目根目录>/.design-agent/versions/<version_id>/；
被变更影响但未重算的旧成果列入 stale，提醒不要继续按最新版交付。
"""
import argparse
import copy
import hashlib
import json
import random
import re
import shutil
import string
import sys
import time
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from plan_storey import apply_storey_height, building_elevation_conflicts, recompute_building_elevations  # noqa: E402

SCHEMA = "design-agent/project-change@1"
VERSION_SCHEMA = "design-agent/change-version@1"
DEFAULT_PROFILE = ".design-agent/project.json"


def _load_json(path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return default


def _json_text(data):
    return json.dumps(data, ensure_ascii=False, indent=2) + "\n"


def _write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(data, (bytes, bytearray)):
        # 原样恢复备份字节（保留原始格式与哈希）
        path.write_bytes(bytes(data))
        return
    # 固定使用 LF 换行，保证内存计算的文件哈希与落盘字节一致
    path.write_bytes(_json_text(data).encode("utf-8"))


def _sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _rel(root, path):
    try:
        return Path(path).resolve().relative_to(Path(root).resolve()).as_posix()
    except ValueError:
        return str(path)


def _new_version_id():
    suffix = "".join(random.choice(string.ascii_lowercase + string.digits) for _ in range(4))
    return "v_%s_%s" % (time.strftime("%Y%m%d_%H%M%S"), suffix)


def _scan_artifacts(root):
    root = Path(root)
    plans = sorted((root / ".design-agent" / "plans").rglob("*.plan.json")) if (root / ".design-agent" / "plans").exists() else []
    buildings = sorted((root / ".design-agent" / "plans").rglob("*.building.json")) if (root / ".design-agent" / "plans").exists() else []
    report_dir = root / ".design-agent" / "report"
    report_files = sorted(p for p in report_dir.rglob("*") if p.is_file()) if report_dir.exists() else []
    quantities, quotes, reports, others = [], [], [], []
    for path in report_files:
        name = path.name.lower()
        ext = path.suffix.lower()
        if name.startswith("quantity") and ext == ".json":
            quantities.append(path)
        elif "quote" in name and ext in (".json", ".xlsx", ".xls"):
            quotes.append(path)
        elif name == "deck.json" or ext in (".pptx", ".html", ".htm", ".pdf"):
            reports.append(path)
        else:
            others.append(path)
    return {
        "plans": plans,
        "buildings": buildings,
        "quantities": quantities,
        "quotes": quotes,
        "reports": reports,
        "others": others,
    }


def _resolve_ref(base_dir, raw):
    if not raw:
        return None
    candidate = Path(raw)
    if not candidate.is_absolute():
        candidate = Path(base_dir) / candidate
    return candidate.resolve()


def _plan_level(data):
    if not isinstance(data, dict):
        return None
    for key in ("level", "floor"):
        value = data.get(key)
        if value is not None:
            return str(value)
    source = data.get("source") or {}
    if isinstance(source, dict) and source.get("level") is not None:
        return str(source["level"])
    return None


def _plan_source_key(data):
    if not isinstance(data, dict):
        return None
    source = data.get("source") or {}
    if not isinstance(source, dict):
        return None
    file_value = source.get("file")
    frame = source.get("frame")
    if file_value:
        try:
            file_key = str(Path(file_value).resolve()).lower()
        except OSError:
            file_key = str(file_value).replace("\\", "/").lower()
    else:
        file_key = None
    if file_key is None and frame is None:
        return None
    return (file_key, str(frame) if frame is not None else None)


def _plan_signature(data):
    """用于把整楼内嵌楼层平面与同目录单层平面配对的几何/来源签名（排除层高等可变字段）。"""
    if not isinstance(data, dict):
        return None
    ignored = {
        "storey", "warnings", "review", "assumptions", "opening_evidence",
        "alignment", "meta", "updated_at", "generated_at", "building_type",
    }
    core = {key: value for key, value in data.items() if key not in ignored}
    try:
        return json.dumps(core, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    except (TypeError, ValueError):
        return None


def _floor_plan_source_key(floor, floor_plan):
    source = _plan_source_key(floor_plan)
    if source is not None:
        return source
    frame = floor.get("frame")
    if frame is not None:
        return (None, str(frame))
    return None


def _floor_matches_plan(floor, floor_plan, plan_data):
    if not isinstance(floor, dict) or not isinstance(plan_data, dict):
        return False
    floor_level = floor.get("level")
    if floor_level is None:
        floor_level = _plan_level(floor_plan)
    plan_level = _plan_level(plan_data)
    level_match = (
        floor_level is not None and plan_level is not None and str(floor_level) == str(plan_level)
    )
    floor_source = _floor_plan_source_key(floor, floor_plan)
    plan_source = _plan_source_key(plan_data)
    source_match = floor_source is not None and floor_source == plan_source
    if source_match and (level_match or plan_level is None or floor_level is None):
        # 真实 DXF 提取的单层平面可能没有 level 字段，图幅来源一致即可视为同一层
        return True
    floor_sig = _plan_signature(floor_plan)
    return floor_sig is not None and floor_sig == _plan_signature(plan_data)


def _infer_floor_plan_path(building_path, floor, *, active_plan=None, cache=None):
    """为缺少 plan_path 的整楼楼层匹配同目录单层平面（真实 DXF 的 plan_building 输出默认不带 plan_path）。"""
    building_path = Path(building_path)
    floor_plan = floor.get("plan") if isinstance(floor, dict) else None
    if not isinstance(floor_plan, dict):
        return None
    parent = building_path.parent
    if not parent.exists():
        return None
    candidates = sorted(parent.glob("*.plan.json"))
    if not candidates:
        return None
    cache = cache if cache is not None else {}

    def load(path):
        resolved = path.resolve()
        if resolved not in cache:
            cache[resolved] = _load_json(resolved)
        return cache[resolved]

    if active_plan is not None:
        active_resolved = Path(active_plan).resolve()
        if active_resolved in {item.resolve() for item in candidates}:
            if _floor_matches_plan(floor, floor_plan, load(active_resolved)):
                return active_resolved

    scored = []
    for path in candidates:
        data = load(path)
        if not isinstance(data, dict) or not _floor_matches_plan(floor, floor_plan, data):
            continue
        score = 0
        floor_level = floor.get("level")
        if floor_level is None:
            floor_level = _plan_level(floor_plan)
        plan_level = _plan_level(data)
        if floor_level is not None and plan_level is not None and str(floor_level) == str(plan_level):
            score += 4
        if _floor_plan_source_key(floor, floor_plan) == _plan_source_key(data):
            score += 4
        if _plan_signature(floor_plan) == _plan_signature(data):
            score += 8
        name = path.name.lower()
        frame = floor.get("frame")
        if frame is not None and str(frame).lower() in name:
            score += 2
        if floor_level is not None:
            level_text = str(floor_level)
            if any(token in name for token in ("l%s." % level_text, "level-%s" % level_text, "%sf" % level_text)):
                score += 2
        scored.append((score, path.resolve()))
    if not scored:
        return None
    best = max(score for score, _path in scored)
    top = [path for score, path in scored if score == best]
    return top[0] if len(top) == 1 else None


def _floor_plan_path(building_path, floor, *, active_plan=None, cache=None):
    """返回整楼某层对应的单层平面文件：优先显式 plan_path，缺失时按来源/几何配对。"""
    if not isinstance(floor, dict):
        return None
    ref = floor.get("plan_path")
    if ref:
        resolved = _resolve_ref(Path(building_path).parent, ref)
        if resolved and resolved.is_file():
            return resolved.resolve()
    return _infer_floor_plan_path(building_path, floor, active_plan=active_plan, cache=cache)


def _building_references_plan(building_path, plan_paths, *, explicit_only=False):
    data = _load_json(building_path)
    if not isinstance(data, dict):
        return False
    wanted = {Path(item).resolve() for item in plan_paths}
    floors = [floor for floor in data.get("floors") or [] if isinstance(floor, dict)]
    explicit_refs = []
    for floor in floors:
        ref = floor.get("plan_path")
        if ref:
            resolved = _resolve_ref(Path(building_path).parent, ref)
            if resolved is not None:
                explicit_refs.append(resolved)
    if explicit_refs:
        # 显式绑定优先：整楼已写明各层单层平面时，不能凭几何相似把无关备选整楼算进活动构建
        return any(item in wanted for item in explicit_refs)
    if explicit_only:
        # 跨目录查找整楼时只接受显式 plan_path 引用；真实 DXF 的不同构建目录几何/来源相同，
        # 不能凭内嵌平面相似把历史构建整楼当成当前活动整楼
        return False
    source_file = (data.get("source") or {}).get("file")
    if source_file:
        resolved = _resolve_ref(Path(building_path).parent, source_file)
        if resolved in wanted:
            return True
    cache = {}
    for plan_path in wanted:
        plan_data = _load_json(plan_path)
        if not isinstance(plan_data, dict):
            continue
        for floor in floors:
            if _floor_matches_plan(floor, floor.get("plan") or {}, plan_data):
                return True
        for floor in floors:
            inferred = _infer_floor_plan_path(building_path, floor, active_plan=plan_path, cache=cache)
            if inferred is not None and inferred in wanted:
                return True
    return False


def _active_artifacts(root, profile_path, profile, artifacts):
    """确定活动构建的平面/整楼文件，避免把历史构建目录或方案候选一起改写。

    优先使用项目档案绑定的 plan_file（其所在构建目录即活动构建）；
    整楼文件必须引用活动平面（显式 plan_path 优先；真实 DXF 整楼无 plan_path 时按楼层来源/几何匹配），
    同目录无关整楼及其备选方案不纳入活动构建；
    未绑定 plan_file 时仅在全部平面/整楼位于同一目录时回退，否则视为版本歧义。
    """
    root = Path(root)
    profile_path = Path(profile_path)
    plan_file = profile.get("plan_file")
    if plan_file:
        active_plan = _resolve_ref(profile_path.parent, plan_file)
        if active_plan is None or not active_plan.is_file():
            return [], [], ["项目档案绑定的活动平面不存在：%s" % plan_file]
        active_plan = active_plan.resolve()
        active_dir = active_plan.parent
        local_buildings = sorted(active_dir.glob("*.building.json"))
        related = [item for item in local_buildings if _building_references_plan(item, [active_plan])]
        if len(related) > 1:
            return [], [], [
                "活动构建目录 %s 存在多个引用当前平面的整楼文件，无法确定修改目标：%s"
                % (_rel(root, active_dir), "、".join(_rel(root, item) for item in related))
            ]
        if not related:
            # 档案平面可能位于 report 目录，而整楼在 plans 构建目录且显式引用该平面
            local_resolved = {item.resolve() for item in local_buildings}
            outside = [
                item for item in artifacts.get("buildings") or []
                if item.resolve() not in local_resolved
                and _building_references_plan(item, [active_plan], explicit_only=True)
            ]
            if len(outside) == 1:
                related = outside
            elif len(outside) > 1:
                return [], [], [
                    "存在多个引用当前平面的整楼文件，无法确定修改目标：%s"
                    % "、".join(_rel(root, item) for item in outside)
                ]
        buildings = related
        # 只修改档案绑定的活动平面，以及活动整楼各层对应的单层平面（显式 plan_path 或同目录配对）；
        # 同目录下的备选方案/候选平面不在活动构建内，不得被一并改写
        plans = [active_plan]
        cache = {}
        for building in buildings:
            data = _load_json(building)
            if not isinstance(data, dict):
                continue
            for floor in data.get("floors") or []:
                resolved = _floor_plan_path(building, floor, active_plan=active_plan, cache=cache)
                if resolved and resolved.is_file() and resolved.resolve() not in plans:
                    plans.append(resolved.resolve())
        return plans, buildings, []

    all_plans = list(artifacts.get("plans") or [])
    all_buildings = list(artifacts.get("buildings") or [])
    dirs = sorted({item.parent.resolve() for item in all_plans + all_buildings})
    if len(dirs) > 1:
        return [], [], [
            "存在多个平面构建目录（%s），无法确定活动构建；请在项目档案中绑定 plan_file 后重试"
            % "、".join(_rel(root, item) for item in dirs)
        ]
    if len(all_plans) > 1 or len(all_buildings) > 1:
        return [], [], [
            "存在多个平面/整楼文件，无法确定活动构建；请在项目档案中绑定 plan_file 后重试"
        ]
    return all_plans, all_buildings, []


def _render_paths(root, profile):
    paths = []
    for scheme in profile.get("schemes") or []:
        paths.extend(scheme.get("render_images") or [])
    seen = []
    for raw in paths:
        if not isinstance(raw, str) or not raw.strip():
            continue
        candidate = Path(raw)
        if not candidate.is_absolute():
            candidate = Path(root) / candidate
        candidate = candidate.resolve()
        if candidate not in seen:
            seen.append(candidate)
    return seen


def _plan_height(plan):
    return ((plan or {}).get("storey") or {}).get("height")


def _plan_needs_height_confirmation(plan):
    """平面层高是否为默认/待确认状态；显式确认相同数值时也需要写回确认状态。"""
    storey = (plan or {}).get("storey") or {}
    status = str(storey.get("height_status") or "").lower()
    source = str(storey.get("height_source") or "").lower()
    return status in ("pending", "unconfirmed") or source == "default"


def _floor_levels(data):
    if data.get("schema") == "design-agent/building@1":
        return [floor.get("level") for floor in data.get("floors") or []]
    level = data.get("level") or data.get("floor") or (data.get("source") or {}).get("level")
    return [level] if level is not None else []


def _plan_level_from_name(path):
    """从单层平面文件名推断楼层（校准台命名如 D24.L3.frame-4.plan.json）。"""
    name = Path(path).stem.lower()
    for pattern in (
        r"(?:^|[._\-\s])l(-?\d+)(?=[._\-\s]|$)",
        r"(?:level|floor)[-_]?(\d+)",
        r"(?:^|[._\-\s])(\d+)f(?=[._\-\s]|$)",
    ):
        match = re.search(pattern, name)
        if match:
            return int(match.group(1))
    match = re.search(r"(?:^|[._\-\s])b(\d+)(?=[._\-\s]|$)", name)
    if match:
        return -int(match.group(1))
    underground = "地下" in name or "负" in name
    match = re.search(r"(?:地下|负)?([一二三四五六七八九十]+)层", name)
    if match and match.group(1) in CHINESE_FLOOR_NUMBERS:
        number = CHINESE_FLOOR_NUMBERS[match.group(1)]
        return -number if underground else number
    match = re.search(r"(?:^|[._\-\s])(-?\d+)层", name)
    if match:
        number = int(match.group(1))
        return -abs(number) if underground else number
    return None


CHINESE_FLOOR_NUMBERS = {
    "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10,
    "十一": 11, "十二": 12, "十三": 13, "十四": 14, "十五": 15, "十六": 16, "十七": 17, "十八": 18,
    "十九": 19, "二十": 20,
}


def _plan_level_from_building_metadata(artifacts, active_plan_data, exclude_paths):
    """只读参考其他整楼（如历史版本）的楼层映射，用于给无 level 字段的活动平面判定目标楼层；不修改这些整楼。

    若多个历史整楼给出互相冲突的楼层归属，返回 None，不按目录排序猜一个结果。
    """
    if not isinstance(active_plan_data, dict):
        return None
    matched_levels = set()
    for building_path in artifacts.get("buildings") or []:
        if Path(building_path).resolve() in exclude_paths:
            continue
        data = _load_json(building_path)
        if not isinstance(data, dict):
            continue
        for floor in data.get("floors") or []:
            if not isinstance(floor, dict):
                continue
            floor_plan = floor.get("plan") if isinstance(floor.get("plan"), dict) else {}
            if _floor_matches_plan(floor, floor_plan, active_plan_data):
                level = floor.get("level")
                if level is not None:
                    matched_levels.add(str(level))
    if len(matched_levels) == 1:
        return next(iter(matched_levels))
    return None


def _artifact_bound_plan(path):
    """读取工程量 JSON 或报价单绑定的源平面/整楼文件路径；无法确定时返回 None。"""
    path = Path(path)
    suffix = path.suffix.lower()
    if suffix == ".json":
        doc = _load_json(path)
        if not isinstance(doc, dict):
            return None
        source = doc.get("source") if isinstance(doc.get("source"), dict) else {}
        ref = source.get("plan")
        return _resolve_ref(path.parent, ref)
    if suffix in (".xlsx", ".xls"):
        try:
            from openpyxl import load_workbook
        except ImportError:
            return None
        try:
            wb = load_workbook(path, read_only=True, data_only=True)
            try:
                if "_version" not in wb.sheetnames:
                    return None
                ws = wb["_version"]
                meta = {}
                for row in ws.iter_rows(values_only=True):
                    if row and len(row) >= 2 and row[0] is not None:
                        meta[str(row[0]).strip()] = row[1]
                if meta.get("schema") != "design-agent/quote-version@1":
                    return None
                if meta.get("plan"):
                    return _resolve_ref(path.parent, str(meta["plan"]))
            finally:
                wb.close()
        except Exception:  # noqa: BLE001
            return None
    return None


def _is_unaffected_other_floor_artifact(artifact_path, level_key, affected_source_paths, plan_level_hints):
    """按层变更时，若工程量/报价明确绑定到未被本次修改的另一单层平面，不误标为过期。"""
    if level_key is None:
        return False
    bound = _artifact_bound_plan(artifact_path)
    if bound is None or not bound.is_file():
        return False
    bound_resolved = bound.resolve()
    if bound_resolved in affected_source_paths:
        return False
    bound_doc = _load_json(bound_resolved)
    if not isinstance(bound_doc, dict) or not str(bound_doc.get("schema", "")).startswith("design-agent/plan@"):
        return False
    levels = [str(item) for item in _floor_levels(bound_doc)]
    if not levels and bound_resolved in plan_level_hints:
        levels = [plan_level_hints[bound_resolved]]
    if not levels:
        inferred = _plan_level_from_name(bound_resolved)
        if inferred is not None:
            levels = [str(inferred)]
    return bool(levels) and level_key not in levels


def compute_impact(root, profile_path, change):
    """计算变更影响范围；不修改任何文件。"""
    root = Path(root)
    profile_path = Path(profile_path)
    affected = []
    errors = []
    warnings = []
    change = change or {}
    raw_profile = _load_json(profile_path, None)
    if profile_path.exists() and not isinstance(raw_profile, dict):
        errors.append("项目档案内容无效，无法解析，未修改任何文件：%s" % _rel(root, profile_path))
        return {"ok": False, "errors": errors, "warnings": warnings, "affected": [], "change": change}
    profile = raw_profile if isinstance(raw_profile, dict) else {}
    artifacts = _scan_artifacts(root)

    height = change.get("storey_height_mm")
    level = change.get("level")
    material = change.get("material_change")
    if height is None and not material:
        errors.append("change 需要提供 storey_height_mm 或 material_change")
        return {"ok": False, "errors": errors, "warnings": warnings, "affected": [], "change": change}

    if height is not None:
        try:
            target = float(height)
            if target <= 0:
                raise ValueError
        except (TypeError, ValueError):
            errors.append("storey_height_mm 必须是正数")
            return {"ok": False, "errors": errors, "warnings": warnings, "affected": [], "change": change}
        level_key = str(level) if level is not None else None
        active_plans, active_buildings, scope_errors = _active_artifacts(root, profile_path, profile, artifacts)
        if scope_errors:
            errors.extend(scope_errors)
            return {"ok": False, "errors": errors, "warnings": warnings, "affected": [], "change": change}
        if level_key is None and profile.get("storey_height_mm") != target:
            affected.append({
                "path": _rel(root, profile_path), "kind": "profile", "exists": profile_path.exists(),
                "reason": "项目档案层高 %s → %s mm" % (profile.get("storey_height_mm"), target),
            })
        matched_target = False
        plan_level_hints = {}
        for building in active_buildings:
            building_data = _load_json(building)
            if not isinstance(building_data, dict):
                continue
            cache = {}
            for floor in building_data.get("floors") or []:
                floor_path = _floor_plan_path(building, floor, active_plan=active_plans[0] if active_plans else None, cache=cache)
                if floor_path is not None and floor.get("level") is not None:
                    plan_level_hints.setdefault(floor_path.resolve(), str(floor.get("level")))
        for path in active_plans:
            data = _load_json(path)
            if not isinstance(data, dict):
                continue
            levels = [str(item) for item in _floor_levels(data)]
            if not levels and path.resolve() in plan_level_hints:
                levels = [plan_level_hints[path.resolve()]]
            if level_key is not None and not levels:
                inferred_level = _plan_level_from_name(path)
                if inferred_level is not None:
                    levels = [str(inferred_level)]
            if level_key is not None and not levels:
                active_building_paths = {Path(item).resolve() for item in active_buildings}
                metadata_level = _plan_level_from_building_metadata(artifacts, data, active_building_paths)
                if metadata_level is not None:
                    levels = [metadata_level]
            if level_key is not None and levels and level_key not in levels:
                continue
            if level_key is not None and not levels:
                warnings.append("%s 未标注楼层，未自动归入目标楼层 %s" % (_rel(root, path), level_key))
                continue
            if level_key is not None and level_key in levels:
                matched_target = True
            old = _plan_height(data)
            if old == target:
                if not _plan_needs_height_confirmation(data):
                    continue
                affected.append({
                    "path": _rel(root, path), "kind": "plan", "exists": True,
                    "reason": "确认平面层高 %s mm（原为默认/待确认）%s" % (old, ("（第 %s 层）" % level_key) if level_key else ""),
                })
                continue
            affected.append({
                "path": _rel(root, path), "kind": "plan", "exists": True,
                "reason": "平面层高 %s → %s mm%s" % (old, target, ("（第 %s 层）" % level_key) if level_key else ""),
            })
            for message in _preview_plan_height_warnings(data, target):
                _add_warning(warnings, message)
        for path in active_buildings:
            data = _load_json(path)
            if not isinstance(data, dict):
                continue
            matched_floor = False
            for floor in data.get("floors") or []:
                if level_key is not None and str(floor.get("level")) != level_key:
                    continue
                if level_key is not None:
                    matched_target = True
                old = floor.get("height") or _plan_height(floor.get("plan"))
                if old == target and not _plan_needs_height_confirmation(floor.get("plan")):
                    continue
                if not matched_floor:
                    reason = (
                        "第 %s 层确认层高 %s mm（原为默认/待确认）" % (floor.get("level"), old)
                        if old == target else
                        "第 %s 层标高/层高 %s → %s mm" % (floor.get("level"), old, target)
                    )
                    affected.append({
                        "path": _rel(root, path), "kind": "building", "exists": True,
                        "floor": floor.get("level"),
                        "reason": reason,
                    })
                    matched_floor = True
            if matched_floor:
                for message in _preview_building_height_warnings(data, target, level_key):
                    _add_warning(warnings, message)
        if level_key is not None and not matched_target:
            errors.append("活动构建中未找到第 %s 层，未修改任何文件" % level_key)
            return {"ok": False, "errors": errors, "warnings": warnings, "affected": [], "change": change}
        if affected:
            affected_source_paths = {
                (root / entry["path"]).resolve()
                for entry in affected
                if entry["kind"] in ("plan", "building")
            }
            for path in artifacts["quantities"]:
                if _is_unaffected_other_floor_artifact(path, level_key, affected_source_paths, plan_level_hints):
                    continue
                affected.append({"path": _rel(root, path), "kind": "quantity", "exists": True, "reason": "依赖平面/整楼层高已变更，需重算工程量"})
            for path in artifacts["quotes"]:
                if _is_unaffected_other_floor_artifact(path, level_key, affected_source_paths, plan_level_hints):
                    continue
                affected.append({"path": _rel(root, path), "kind": "quote", "exists": True, "reason": "依赖工程量已变更，需重算报价"})
            for path in artifacts["reports"]:
                affected.append({"path": _rel(root, path), "kind": "report", "exists": True, "reason": "依赖平面/工程量/报价已变更，需重新生成汇报"})
            for path in _render_paths(root, profile):
                if path.exists():
                    affected.append({"path": _rel(root, path), "kind": "render", "exists": True, "reason": "层高变更可能影响立面/剖面与效果图"})

    if material:
        source = str(material.get("from") or "").strip()
        target = str(material.get("to") or "").strip()
        if not source or not target:
            errors.append("material_change 需要 from 与 to")
            return {"ok": False, "errors": errors, "warnings": warnings, "affected": [], "change": change}
        matched = False
        for item in profile.get("materials") or []:
            if source in str(item.get("item") or "") or source in str(item.get("spec") or ""):
                matched = True
                break
        if not matched:
            warnings.append("项目档案主材中未找到「%s」，仍会记录变更并标记相关成果待更新" % source)
        if not any(entry["kind"] == "profile" for entry in affected):
            affected.append({
                "path": _rel(root, profile_path), "kind": "profile", "exists": profile_path.exists(),
                "reason": "主材变更：%s → %s" % (source, target),
            })
        for path in artifacts["quantities"]:
            if not any(entry["path"] == _rel(root, path) for entry in affected):
                affected.append({"path": _rel(root, path), "kind": "quantity", "exists": True, "reason": "材料变更可能影响材料用量统计"})
        for path in artifacts["quotes"]:
            if not any(entry["path"] == _rel(root, path) for entry in affected):
                affected.append({"path": _rel(root, path), "kind": "quote", "exists": True, "reason": "材料变更可能影响报价"})
        for path in artifacts["reports"]:
            if not any(entry["path"] == _rel(root, path) for entry in affected):
                affected.append({"path": _rel(root, path), "kind": "report", "exists": True, "reason": "材料变更需更新汇报"})
        for path in _render_paths(root, profile):
            if path.exists() and not any(entry["path"] == _rel(root, path) for entry in affected):
                affected.append({"path": _rel(root, path), "kind": "render", "exists": True, "reason": "材料变更需重出效果图"})

    return {
        "schema": SCHEMA,
        "ok": not errors,
        "change": change,
        "affected": affected,
        "errors": errors,
        "warnings": list(dict.fromkeys(warnings)),
        "unaffected_count": sum(
            len(items) for key, items in artifacts.items() if key not in ("others",)
        ) - sum(1 for entry in affected if entry["kind"] in ("plan", "building", "quantity", "quote", "report")),
    }


def _apply_height_to_plan(plan, target, warnings=None):
    """调整平面层高，墙/柱/洞口/楼梯与 plan_elevation、plan_building 共用 plan_storey 规则。"""
    old, _messages = apply_storey_height(
        plan, target, source="user", status="confirmed", confirm=True, warnings=warnings
    )
    return old


def _add_warning(warnings, message):
    if message and message not in warnings:
        warnings.append(message)


def _preview_plan_height_warnings(plan, target):
    probe = copy.deepcopy(plan)
    messages = []
    _apply_height_to_plan(probe, target, messages)
    return messages


def _preview_building_height_warnings(data, target, level_key):
    probe = copy.deepcopy(data)
    messages = []
    changed = False
    for floor in probe.get("floors") or []:
        if level_key is not None and str(floor.get("level")) != level_key:
            continue
        old = floor.get("height") or _plan_height(floor.get("plan"))
        if old == target and not _plan_needs_height_confirmation(floor.get("plan")):
            continue
        floor["height"] = float(target)
        _apply_height_to_plan(floor.setdefault("plan", {}), float(target), messages)
        changed = True
    if changed:
        _recompute_building_elevations(
            probe,
            keep_per_floor="per_floor" in (probe.get("storey") or {}),
        )
        for conflict in building_elevation_conflicts(probe):
            _add_warning(messages, conflict["message"])
    return messages


def _recompute_building_elevations(data, **kwargs):
    recompute_building_elevations(data, **kwargs)


def _apply_change_to_files(root, affected, change, version_id, profile_path, warnings=None):
    root = Path(root)
    modified = []
    if warnings is None:
        warnings = []
    height = change.get("storey_height_mm")
    level = change.get("level")
    level_key = str(level) if level is not None else None
    material = change.get("material_change")

    def record_backup(path):
        rel = _rel(root, path)
        backup = root / ".design-agent" / "versions" / version_id / "files" / rel
        backup.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, backup)
        return rel, backup

    def record_after(path, rel):
        after = root / ".design-agent" / "versions" / version_id / "after" / rel
        after.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, after)
        return _rel(root, after)

    modified_plan_paths = []
    for entry in affected:
        path = root / entry["path"]
        if not path.exists():
            continue
        if entry["kind"] == "plan":
            data = _load_json(path)
            if not isinstance(data, dict):
                continue
            rel, backup = record_backup(path)
            before = _sha256(path)
            old = _apply_height_to_plan(data, float(height), warnings)
            data.setdefault("warnings", []).append("层高已按变更 %s 调整为 %s mm（原 %s）" % (version_id, height, old))
            _write_json(path, data)
            modified_plan_paths.append(path.resolve())
            modified.append({
                "path": rel, "kind": "plan", "backup": _rel(root, backup), "after": record_after(path, rel),
                "sha256_before": before, "sha256_after": _sha256(path),
            })
        elif entry["kind"] == "building":
            data = _load_json(path)
            if not isinstance(data, dict):
                continue
            rel, backup = record_backup(path)
            before = _sha256(path)
            floors = data.get("floors") or []
            changed_any = False
            for floor in floors:
                if level_key is not None and str(floor.get("level")) != level_key:
                    continue
                old = floor.get("height") or _plan_height(floor.get("plan"))
                if old == float(height) and not _plan_needs_height_confirmation(floor.get("plan")):
                    continue
                floor["height"] = float(height)
                _apply_height_to_plan(floor.setdefault("plan", {}), float(height), warnings)
                changed_any = True
            if changed_any:
                _recompute_building_elevations(
                    data,
                    keep_per_floor="per_floor" in (data.get("storey") or {}),
                )
                data.setdefault("warnings", []).append("层高已按变更 %s 调整，原立面/剖面校准数据需重新核对" % version_id)
                for conflict in building_elevation_conflicts(data):
                    _add_warning(data.setdefault("warnings", []), conflict["message"])
                    _add_warning(warnings, conflict["message"])
            _write_json(path, data)
            modified.append({
                "path": rel, "kind": "building", "backup": _rel(root, backup), "after": record_after(path, rel),
                "sha256_before": before, "sha256_after": _sha256(path),
            })

    # 档案最后写：先记录决策，再落层高/主材，避免中途失败把状态改半截
    profile_path = Path(profile_path)
    profile_entry = next((entry for entry in affected if entry["kind"] == "profile"), None)
    profile_existed = profile_path.exists()
    if profile_existed or profile_entry:
        profile = _load_json(profile_path, {}) or {}
        if profile_existed:
            rel, backup = record_backup(profile_path)
            before = _sha256(profile_path)
        else:
            rel, backup, before = _rel(root, profile_path), None, None
        bound_plan = _resolve_ref(profile_path.parent, profile.get("plan_file"))
        if bound_plan is not None:
            bound_plan = bound_plan.resolve()
        if height is not None:
            synced_height = None
            if bound_plan is not None:
                if bound_plan in modified_plan_paths:
                    plan_after = _load_json(bound_plan)
                    plan_height = _plan_height(plan_after)
                    if plan_height is not None:
                        synced_height = float(plan_height)
                    elif level_key is None:
                        synced_height = float(height)
                elif level_key is None:
                    # 整楼变更时绑定平面若已是目标层高（未产生差异），档案仍应与之一致
                    plan_after = _load_json(bound_plan)
                    plan_height = _plan_height(plan_after)
                    if plan_height is not None and abs(float(plan_height) - float(height)) <= 1e-6:
                        synced_height = float(plan_height)
                # 指定其他楼层时不动档案的单值层高/平面验收绑定，避免与 plan_file 指向的楼层冲突
            elif level_key is None:
                synced_height = float(height)
            elif len(modified_plan_paths) == 1:
                plan_after = _load_json(modified_plan_paths[0])
                plan_height = _plan_height(plan_after)
                if plan_height is not None:
                    synced_height = float(plan_height)
            if synced_height is not None:
                profile["storey_height_mm"] = synced_height
                profile["storey_height_source"] = "user"
                profile["storey_height_status"] = "confirmed"
                profile.pop("storey_height_plan_mm", None)
        if bound_plan is not None and bound_plan in modified_plan_paths:
            profile["plan_sha256"] = _sha256(bound_plan)
            profile["plan_accepted_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
        if material:
            source = str(material.get("from") or "").strip()
            target = str(material.get("to") or "").strip()
            for item in profile.get("materials") or []:
                for key in ("item", "spec"):
                    if isinstance(item.get(key), str) and source in item[key]:
                        item[key] = item[key].replace(source, target)
        decision_parts = []
        if height is not None:
            decision_parts.append("层高调整为 %s mm%s" % (height, ("（第 %s 层）" % level_key) if level_key else ""))
        if material:
            decision_parts.append("材料变更：%s → %s" % (material.get("from"), material.get("to")))
        if change.get("note"):
            decision_parts.append(str(change.get("note")))
        profile.setdefault("decisions", []).append({
            "text": "；".join(decision_parts) + "（变更版本 %s）" % version_id,
            "date": time.strftime("%Y-%m-%d"),
            "source": "project_change",
        })
        profile["updated_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
        _write_json(profile_path, profile)
        modified.append({
            "path": rel, "kind": "profile",
            **({"backup": _rel(root, backup)} if backup else {}),
            "created": not profile_existed,
            "after": record_after(profile_path, rel),
            "sha256_before": before, "sha256_after": _sha256(profile_path),
        })
    return modified


def apply_change(root, profile_path, change, version_id=None):
    impact = compute_impact(root, profile_path, change)
    if not impact["ok"]:
        return impact
    version_id = version_id or change.get("version_id") or _new_version_id()
    version_dir = Path(root) / ".design-agent" / "versions" / version_id
    if version_dir.exists():
        impact["errors"] = ["版本 %s 已存在" % version_id]
        impact["ok"] = False
        return impact
    version_dir.mkdir(parents=True, exist_ok=True)
    candidate_paths = []
    for entry in impact["affected"]:
        candidate = root / entry["path"]
        if candidate not in candidate_paths:
            candidate_paths.append(candidate)
    if Path(profile_path) not in candidate_paths:
        candidate_paths.append(Path(profile_path))
    originals = {path: path.read_bytes() for path in candidate_paths if path.exists()}

    def restore_apply_files():
        failed = []
        for path in candidate_paths:
            try:
                if path in originals:
                    if not path.exists() or path.read_bytes() != originals[path]:
                        path.parent.mkdir(parents=True, exist_ok=True)
                        path.write_bytes(originals[path])
                elif path.exists():
                    path.unlink()
            except OSError:
                failed.append(_rel(root, path))
        if not failed:
            shutil.rmtree(version_dir, ignore_errors=True)
        return failed

    artifacts = _scan_artifacts(root)
    protected_before = {
        path.resolve(): _sha256(path)
        for path in list(artifacts["plans"]) + list(artifacts["buildings"])
        if path.is_file()
    }
    change_warnings = list(impact.get("warnings") or [])
    try:
        modified = _apply_change_to_files(
            root, impact["affected"], change, version_id, profile_path, warnings=change_warnings
        )
        # 记录每个文件实际改动的字段路径，回滚时按字段归属与操作顺序判断最终写入者
        for entry in modified:
            backup_rel = entry.get("backup")
            after_rel = entry.get("after")
            if not backup_rel or not after_rel:
                continue
            before_doc = _load_json(root / backup_rel)
            after_doc = _load_json(root / after_rel)
            if isinstance(before_doc, (dict, list)) and isinstance(after_doc, (dict, list)):
                entry["field_changes"] = [
                    _path_to_json(path)
                    for path in sorted(_changed_paths(before_doc, after_doc), key=repr)
                ]
        modified_paths = {str((Path(root) / entry["path"]).resolve()) for entry in modified}
        changed_protected = []
        for path, digest in protected_before.items():
            if str(path) in modified_paths:
                continue
            try:
                if not path.is_file() or _sha256(path) != digest:
                    changed_protected.append(path)
            except OSError:
                changed_protected.append(path)
        if changed_protected:
            # 理论上不会发生：活动构建之外的文件被改动时立即恢复原文件并拒绝生成成功记录
            restore_apply_files()
            return {
                "schema": SCHEMA,
                "ok": False,
                "action": "apply",
                "change": change,
                "affected": impact["affected"],
                "modified": [],
                "stale": [],
                "warnings": list(dict.fromkeys(change_warnings)),
                "errors": ["检测到活动构建之外的历史/候选平面被改动，已恢复原文件：%s" % "、".join(_rel(root, item) for item in changed_protected)],
            }
        stale = [entry["path"] for entry in impact["affected"] if entry["kind"] in ("quantity", "quote", "report", "render") and entry.get("exists")]
        stale_details = []
        for entry in impact["affected"]:
            if entry["kind"] not in ("quantity", "quote", "report", "render") or not entry.get("exists"):
                continue
            stale_path = root / entry["path"]
            stale_details.append({
                "path": entry["path"],
                "kind": entry["kind"],
                "sha256": _sha256(stale_path) if stale_path.is_file() else None,
            })
        profile_data = _load_json(profile_path, {}) or {}
        active_plan = _resolve_ref(profile_path.parent, profile_data.get("plan_file"))
        if active_plan is None or not active_plan.is_file():
            modified_plans = [entry["path"] for entry in modified if entry.get("kind") == "plan"]
            active_plan = (root / modified_plans[0]) if modified_plans else None
        active_plan_rel = _rel(root, active_plan) if active_plan and Path(active_plan).is_file() else None
        manifest = {
            "schema": VERSION_SCHEMA,
            "version_id": version_id,
            "created_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "created_ts": time.time(),
            "change": change,
            "affected": impact["affected"],
            "modified": modified,
            "stale": stale,
            "stale_details": stale_details,
            "active_plan": active_plan_rel,
            "active_plan_sha256": _sha256(active_plan) if active_plan_rel else None,
            "warnings": list(dict.fromkeys(change_warnings)),
        }
        _write_json(version_dir / "manifest.json", manifest)
    except Exception as exc:  # noqa: BLE001
        failed = restore_apply_files()
        if failed:
            message = "应用变更写入失败：%s；以下文件无法恢复：%s；已保留版本备份目录 %s 供恢复" % (
                exc, "、".join(failed), _rel(root, version_dir)
            )
        else:
            message = "应用变更写入失败，已恢复原文件：%s" % exc
        return {
            "schema": SCHEMA,
            "ok": False,
            "action": "apply",
            "change": change,
            "affected": impact["affected"],
            "modified": [],
            "stale": [],
            "warnings": list(dict.fromkeys(change_warnings)),
            "errors": [message],
        }
    return {
        "schema": SCHEMA,
        "ok": True,
        "action": "apply",
        "version_id": version_id,
        "version_dir": _rel(Path(root), version_dir),
        "change": change,
        "affected": impact["affected"],
        "modified": modified,
        "stale": stale,
        "warnings": list(dict.fromkeys(change_warnings)),
        "errors": [],
    }


def _list_identity_key(base, after):
    """为 dict 列表选择稳定主键（墙/洞口/楼层等），用于人工增删项后的逐项三方合并。"""
    items = list(base) + list(after)
    if not items or not all(isinstance(item, dict) for item in items):
        return None
    for key in ("id", "key", "code", "level"):
        if not all(key in item for item in items):
            continue
        unique = True
        for seq in (base, after):
            seen = set()
            for item in seq:
                try:
                    marker = json.dumps(item.get(key), ensure_ascii=False, sort_keys=True)
                except (TypeError, ValueError):
                    marker = str(item.get(key))
                if marker in seen:
                    unique = False
                    break
                seen.add(marker)
            if not unique:
                break
        if unique:
            return key
    return None


def _list_item_marker(item, key):
    value = item.get(key) if isinstance(item, dict) else item
    try:
        return json.dumps(value, ensure_ascii=False, sort_keys=True)
    except (TypeError, ValueError):
        return str(value)


def _path_to_json(path):
    """把内部字段路径转成可写入版本清单的 JSON 结构（身份项用 {"$id": ...} 标记）。"""
    segments = []
    for segment in path:
        if isinstance(segment, tuple) and len(segment) == 2 and segment[0] == "#":
            segments.append({"$id": segment[1]})
        else:
            segments.append(segment)
    return segments


def _path_from_json(data):
    segments = []
    for segment in data or []:
        if isinstance(segment, dict) and "$id" in segment:
            segments.append(("#", str(segment["$id"])))
        else:
            segments.append(segment)
    return tuple(segments)


def _changed_paths(base, after, prefix=()):
    """列出 base→after 发生变化的字段路径，用于按字段记录变更归属与判定后续写入者。

    字典按 key 递归；带稳定主键的列表按主键递归；等长无主键列表按索引递归；
    追加/删除型列表按新增或删除的索引记录；其余情况把整个节点视为变化。
    """
    paths = set()
    if isinstance(base, dict) and isinstance(after, dict):
        keys = list(base.keys())
        keys += [key for key in after.keys() if key not in keys]
        for key in keys:
            if key not in base or key not in after:
                paths.add(prefix + (key,))
            else:
                paths |= _changed_paths(base[key], after[key], prefix + (key,))
        return paths
    if isinstance(base, list) and isinstance(after, list):
        identity = _list_identity_key(base, after)
        if identity is not None:
            base_map = {_list_item_marker(item, identity): item for item in base}
            after_map = {_list_item_marker(item, identity): item for item in after}
            markers = list(base_map.keys())
            markers += [marker for marker in after_map.keys() if marker not in markers]
            for marker in markers:
                item_path = prefix + (("#", marker),)
                if marker not in base_map or marker not in after_map:
                    paths.add(item_path)
                else:
                    paths |= _changed_paths(base_map[marker], after_map[marker], item_path)
            return paths
        if len(base) == len(after):
            for index, (base_item, after_item) in enumerate(zip(base, after)):
                paths |= _changed_paths(base_item, after_item, prefix + (index,))
            return paths
        if len(after) > len(base) and after[:len(base)] == base:
            for index in range(len(base), len(after)):
                paths.add(prefix + (index,))
            return paths
        if len(base) > len(after) and base[:len(after)] == after:
            for index in range(len(after), len(base)):
                paths.add(prefix + (index,))
            return paths
        paths.add(prefix)
        return paths
    if base != after:
        paths.add(prefix)
    return paths


def _entry_created(entry):
    """判断版本清单中的文件是否为本次变更新建（变更前不存在、无备份）。"""
    return bool(entry.get("created")) or ("backup" not in entry and entry.get("sha256_before") is None)


def _entry_changed_paths(entry, root):
    """优先读取版本清单里记录的字段变更归属；旧版本清单缺失时从快照重算。"""
    if "field_changes" in entry:
        return {_path_from_json(item) for item in (entry.get("field_changes") or [])}
    backup = entry.get("backup")
    after = entry.get("after")
    if not after:
        return None
    after_path = Path(root) / after
    if not backup:
        if not _entry_created(entry) or not after_path.exists():
            return None
        after_data = _json_doc(after_path)
        return _changed_paths({}, after_data) if after_data is not None else None
    backup_path = Path(root) / backup
    if not backup_path.exists() or not after_path.exists():
        return None
    base_data = _json_doc(backup_path)
    after_data = _json_doc(after_path)
    if base_data is None or after_data is None:
        return None
    return _changed_paths(base_data, after_data)


_ROLLBACK_IGNORED_KEYS = {
    "warnings", "decisions", "updated_at", "updatedAt", "plan_accepted_at",
    "height_source", "height_status", "height_plan", "storey_height_plan_mm",
}


def _substantive_changed(paths):
    """过滤版本警告、决策、时间戳与层高来源状态等元数据，只保留实质字段变更。"""
    return {
        path for path in paths
        if not any(isinstance(segment, str) and segment in _ROLLBACK_IGNORED_KEYS for segment in path)
    }


def _has_protected_below(path, protected):
    return any(len(item) > len(path) and item[:len(path)] == path for item in protected)


def _path_overlaps(left, right):
    length = min(len(left), len(right))
    return left[:length] == right[:length]


def _all_paths_protected(changed, protected):
    if not changed:
        return False
    return all(any(_path_overlaps(path, item) for item in protected) for path in changed)


def _merge_revert(base, after, current, protected=None, prefix=()):
    """把版本变更（base→after）从当前文件 current 中撤销，同时保留变更后的人工编辑。

    - 当前与版本快照一致：恢复 base；
    - 版本未改动的字段：保留 current（人工编辑）；
    - 版本改动的字段：撤销回 base；
    - 双方都改动的标量冲突：保留 current，避免覆盖人工修改。
    - protected 中的字段路径由后续未撤销版本写入：即使当前值与旧版本写入值相同，也保留 current。
    """
    protected = set(protected or ())
    if prefix in protected:
        return copy.deepcopy(current)
    if not protected:
        if current == after:
            return copy.deepcopy(base)
        if after == base:
            return copy.deepcopy(current)
        if current == base:
            return copy.deepcopy(base)
    else:
        if after == base:
            return copy.deepcopy(current)
        if current == base:
            return copy.deepcopy(base)
    if isinstance(base, dict) and isinstance(after, dict) and isinstance(current, dict):
        result = {}
        ordered_keys = list(base.keys())
        ordered_keys += [key for key in after.keys() if key not in ordered_keys]
        ordered_keys += [key for key in current.keys() if key not in ordered_keys]
        for key in ordered_keys:
            key_path = prefix + (key,)
            has_base, has_after, has_current = key in base, key in after, key in current
            if not has_current:
                if key_path in protected:
                    continue
                if has_base and not has_after:
                    # 版本删除了该键（当前也缺失）：回滚恢复 base 字段；若人工删除且版本未删则保留删除
                    result[key] = copy.deepcopy(base.get(key))
                continue
            b = base.get(key)
            a = after.get(key)
            c = current.get(key)
            if key_path in protected:
                result[key] = copy.deepcopy(c)
                continue
            if not has_base and not has_after:
                result[key] = copy.deepcopy(c)
                continue
            if not has_base and has_after:
                below = _has_protected_below(key_path, protected)
                if c == a and not below:
                    continue
                if isinstance(a, dict) and isinstance(c, dict):
                    merged_value = _merge_revert({}, a, c, protected, key_path)
                    if merged_value:
                        result[key] = merged_value
                elif isinstance(a, list) and isinstance(c, list):
                    merged_value = _merge_revert([], a, c, protected, key_path)
                    if merged_value:
                        result[key] = merged_value
                else:
                    result[key] = copy.deepcopy(c)
                continue
            if has_base and not has_after:
                result[key] = copy.deepcopy(b if c == b else c)
                continue
            below = _has_protected_below(key_path, protected)
            if not below:
                if c == a:
                    result[key] = copy.deepcopy(b)
                    continue
                if a == b:
                    result[key] = copy.deepcopy(c)
                    continue
                if c == b:
                    result[key] = copy.deepcopy(b)
                    continue
            if isinstance(b, dict) and isinstance(a, dict) and isinstance(c, dict):
                result[key] = _merge_revert(b, a, c, protected, key_path)
            elif isinstance(b, list) and isinstance(a, list) and isinstance(c, list):
                result[key] = _merge_revert(b, a, c, protected, key_path)
            elif c == a:
                result[key] = copy.deepcopy(b)
            elif a == b:
                result[key] = copy.deepcopy(c)
            elif c == b:
                result[key] = copy.deepcopy(b)
            else:
                result[key] = copy.deepcopy(c)
        return result
    if isinstance(base, list) and isinstance(after, list) and isinstance(current, list):
        identity = _list_identity_key(base, after)
        if identity is not None:
            base_map = {_list_item_marker(item, identity): item for item in base}
            after_map = {_list_item_marker(item, identity): item for item in after}
            current_map = {_list_item_marker(item, identity): item for item in current}
            ordered = []
            for seq in (base, current, after):
                for item in seq:
                    marker = _list_item_marker(item, identity)
                    if marker not in ordered:
                        ordered.append(marker)
            merged = []
            for marker in ordered:
                item_path = prefix + (("#", marker),)
                item_protected = item_path in protected
                in_base = marker in base_map
                in_after = marker in after_map
                in_current = marker in current_map
                if in_base and in_after and in_current:
                    if item_protected:
                        merged.append(copy.deepcopy(current_map[marker]))
                    else:
                        merged.append(_merge_revert(base_map[marker], after_map[marker], current_map[marker], protected, item_path))
                elif not in_base and in_after:
                    # 版本新增项：当前仍与快照一致则撤销新增；人工改过则保留人工版本
                    if in_current:
                        a = after_map[marker]
                        c = current_map[marker]
                        if item_protected:
                            merged.append(copy.deepcopy(c))
                        elif c == a:
                            continue
                        elif isinstance(a, dict) and isinstance(c, dict):
                            merged.append(_merge_revert({}, a, c, protected, item_path))
                        else:
                            merged.append(copy.deepcopy(c))
                elif in_base and not in_after:
                    # 版本删除项：回滚恢复 base；若人工已有不同版本则保留人工版本
                    if in_current:
                        b = base_map[marker]
                        c = current_map[marker]
                        if item_protected:
                            merged.append(copy.deepcopy(c))
                        else:
                            merged.append(copy.deepcopy(b if c == b else c))
                    elif not item_protected:
                        merged.append(copy.deepcopy(base_map[marker]))
                elif not in_base and not in_after and in_current:
                    # 人工新增项
                    merged.append(copy.deepcopy(current_map[marker]))
                # in_base and in_after but not in_current: 人工删除，保留删除
            return merged
        if len(base) == len(after) == len(current):
            result = []
            for index, (b, a, c) in enumerate(zip(base, after, current)):
                index_path = prefix + (index,)
                if index_path in protected:
                    result.append(copy.deepcopy(c))
                else:
                    result.append(_merge_revert(b, a, c, protected, index_path))
            return result
        if len(after) >= len(base) and after[:len(base)] == base:
            added = after[len(base):]
            merged = copy.deepcopy(current)
            for item in added:
                if item in merged:
                    merged.remove(item)
            return merged
        if len(base) >= len(after) and base[:len(after)] == after:
            removed = base[len(after):]
            merged = copy.deepcopy(current)
            for item in removed:
                if item not in merged:
                    merged.append(copy.deepcopy(item))
            return merged
        return copy.deepcopy(current)
    return copy.deepcopy(current)


def _json_doc(path):
    data = _load_json(path)
    return data if isinstance(data, (dict, list)) else None


def _rollback_state(manifest, rel_path):
    """返回某版本对某文件当前的回滚状态：active / deferred（跳过待后续撤销）/ restored（已撤销）。"""
    state = "active"
    for record in manifest.get("rollbacks") or []:
        if not isinstance(record, dict):
            continue
        if rel_path in (record.get("restored") or []):
            state = "restored"
        elif rel_path in (record.get("skipped") or []) and state != "restored":
            state = "deferred"
    return state


def _restore_files(backups):
    """按写入前字节恢复文件；返回无法恢复的文件列表。"""
    failed = []
    for path, data in backups.items():
        try:
            if data is None:
                if Path(path).exists():
                    Path(path).unlink()
            else:
                Path(path).parent.mkdir(parents=True, exist_ok=True)
                Path(path).write_bytes(data)
        except OSError:
            failed.append(path)
    return failed


def rollback_change(root, version_id):
    root = Path(root)
    versions_dir = root / ".design-agent" / "versions"
    version_dir = versions_dir / version_id
    manifest_path = version_dir / "manifest.json"
    manifest = _load_json(manifest_path)
    if not isinstance(manifest, dict):
        return {"schema": SCHEMA, "ok": False, "action": "rollback", "version_id": version_id, "errors": ["找不到版本 %s" % version_id]}
    current_version = str(manifest.get("version_id") or version_id)

    def order_of(data, path):
        value = data.get("created_ts")
        if isinstance(value, (int, float)):
            return float(value)
        created = str(data.get("created_at") or "")
        try:
            return time.mktime(time.strptime(created[:19], "%Y-%m-%dT%H:%M:%S"))
        except (ValueError, OverflowError):
            try:
                return path.stat().st_mtime
            except OSError:
                return 0.0

    all_manifests = []
    manifest_paths = {}
    for other_path in sorted(versions_dir.glob("*/manifest.json")):
        other = _load_json(other_path)
        if isinstance(other, dict):
            other_id = str(other.get("version_id") or other_path.parent.name)
            all_manifests.append((order_of(other, other_path), other_id, other))
            manifest_paths[other_id] = other_path
    all_manifests.sort(key=lambda item: (item[0], item[1]))
    manifest_by_id = {item[1]: item[2] for item in all_manifests}

    def snapshot_path(entry, key):
        rel = entry.get(key)
        if not rel:
            return None
        return root / rel

    restored = []
    skipped = []
    warnings = []
    restored_by_version = {}
    skipped_by_version = {}

    def add_restored(ver, rel):
        restored_by_version.setdefault(ver, [])
        if rel not in restored_by_version[ver]:
            restored_by_version[ver].append(rel)

    def add_skipped(ver, rel):
        skipped_by_version.setdefault(ver, [])
        if rel not in skipped_by_version[ver]:
            skipped_by_version[ver].append(rel)

    planned = {}
    error = None

    # 第一阶段：完成全部当前文件/快照校验、字段归属判定与目标内容计算，不写任何文件
    for entry in manifest.get("modified") or []:
        rel_path = entry.get("path")
        if not rel_path:
            continue
        target_path = root / rel_path
        state = _rollback_state(manifest, rel_path)
        if state == "restored":
            skipped.append(rel_path)
            add_skipped(current_version, rel_path)
            warnings.append("%s 所属版本已回滚过，跳过重复恢复以保留当前内容" % rel_path)
            continue
        chain = []
        for order, other_version, other in all_manifests:
            for other_entry in other.get("modified") or []:
                if other_entry.get("path") == rel_path:
                    chain.append((order, other_version, other, other_entry))
        chain.sort(key=lambda item: (item[0], item[1]))
        if not chain:
            continue
        current_index = next(
            (index for index, item in enumerate(chain) if item[1] == current_version),
            len(chain) - 1,
        )
        if not target_path.exists():
            error = "当前文件缺失，拒绝部分回滚：%s" % rel_path
            break
        current_data = _json_doc(target_path)
        if current_data is None:
            error = "当前文件无法解析，拒绝部分回滚：%s" % rel_path
            break

        # 需要撤销的版本：当前版本，以及此前因后续版本覆盖而延后的旧版本
        unwind_indices = []
        for index in range(0, current_index + 1):
            if index == current_index or _rollback_state(chain[index][2], rel_path) == "deferred":
                unwind_indices.append(index)

        snapshots = {}
        missing_path = None
        for index in unwind_indices:
            other_entry = chain[index][3]
            created_entry = _entry_created(other_entry)
            after_path = snapshot_path(other_entry, "after")
            if after_path is None or not after_path.exists():
                missing_path = after_path
                break
            after_data = _json_doc(after_path)
            if after_data is None:
                error = "修改后快照无法解析：%s" % _rel(root, after_path)
                break
            expected_after = other_entry.get("sha256_after")
            if expected_after and _sha256(after_path) != expected_after:
                error = "修改后快照校验失败（哈希与版本清单不一致）：%s" % _rel(root, after_path)
                break
            if created_entry:
                snapshots[index] = (None, after_data)
                continue
            backup_path = snapshot_path(other_entry, "backup")
            if backup_path is None or not backup_path.exists():
                missing_path = backup_path
                break
            base_data = _json_doc(backup_path)
            if base_data is None:
                error = "备份文件无法解析：%s" % _rel(root, backup_path)
                break
            expected_before = other_entry.get("sha256_before")
            if expected_before and _sha256(backup_path) != expected_before:
                error = "备份校验失败（哈希与版本清单不一致）：%s" % _rel(root, backup_path)
                break
            snapshots[index] = (base_data, after_data)
        if error:
            break
        if missing_path is not None:
            error = "备份缺失：%s" % (_rel(root, missing_path) if missing_path is not None else rel_path)
            break

        changed_cache = {}

        def chain_paths(index):
            if index not in changed_cache:
                changed_cache[index] = _entry_changed_paths(chain[index][3], root)
            return changed_cache[index]

        for index in range(len(chain)):
            if _rollback_state(chain[index][2], rel_path) == "active" and chain_paths(index) is None:
                error = "版本快照缺失，无法计算字段归属：%s" % chain[index][1]
                break
        if error:
            break

        # 区分版本写入与外部人工修改：人工改过的楼层标高在回滚重算时保留，不被自动累加覆盖
        manual_detected = False
        manual_elevations = {}
        latest_entry = chain[-1][3]
        if not _entry_created(latest_entry):
            latest_after_path = snapshot_path(latest_entry, "after")
            if latest_after_path is None or not latest_after_path.exists():
                manual_detected = True
            elif _sha256(target_path) != _sha256(latest_after_path):
                latest_after_data = _json_doc(latest_after_path)
                if latest_after_data is None:
                    manual_detected = True
                else:
                    diff_paths = _changed_paths(latest_after_data, current_data)
                    known = set()
                    for idx, item in enumerate(chain):
                        if _rollback_state(item[2], rel_path) != "active":
                            known |= (chain_paths(idx) or set())
                    unexplained = {
                        path for path in _substantive_changed(diff_paths)
                        if not any(_path_overlaps(path, item) for item in known)
                    }
                    manual_detected = bool(unexplained)
                    current_floors = current_data.get("floors") if isinstance(current_data, dict) else None
                    for path in unexplained:
                        if len(path) != 3 or path[0] != "floors" or path[2] != "elevation":
                            continue
                        key = path[1]
                        level_value = None
                        if isinstance(key, tuple) and len(key) == 2 and key[0] == "#":
                            try:
                                level_value = json.loads(key[1])
                            except (TypeError, ValueError):
                                level_value = None
                        elif isinstance(key, int) and isinstance(current_floors, list) and 0 <= key < len(current_floors):
                            if isinstance(current_floors[key], dict):
                                level_value = current_floors[key].get("level")
                        if level_value is None or not isinstance(current_floors, list):
                            continue
                        floor_item = next(
                            (item for item in current_floors
                             if isinstance(item, dict) and str(item.get("level")) == str(level_value)),
                            None,
                        )
                        if floor_item is not None and floor_item.get("elevation") is not None:
                            manual_elevations[str(level_value)] = floor_item["elevation"]

        working = copy.deepcopy(current_data)
        changed_any = False
        current_deferred = False
        created_delete = False
        created_kept = False
        for index in reversed(unwind_indices):
            other_version = chain[index][1]
            other_entry = chain[index][3]
            base_data, after_data = snapshots[index]
            if _entry_created(other_entry):
                later_active = any(
                    later not in unwind_indices
                    and _rollback_state(chain[later][2], rel_path) == "active"
                    for later in range(index + 1, len(chain))
                )
                if later_active:
                    if index == current_index:
                        current_deferred = True
                    continue
                # 新建文件：以空文档为基线撤销版本写入的字段，保留人工追加的决策/名称等内容
                merged_created = _merge_revert({}, after_data, working, set())
                if isinstance(merged_created, dict) and merged_created:
                    working = merged_created
                    changed_any = True
                    created_kept = True
                else:
                    created_delete = True
                if index != current_index:
                    add_restored(other_version, rel_path)
                continue
            changed_paths = chain_paths(index) or set()
            protected = set()
            for later in range(index + 1, len(chain)):
                if later in unwind_indices:
                    continue
                if _rollback_state(chain[later][2], rel_path) != "active":
                    continue
                protected |= (chain_paths(later) or set())
            substantive = _substantive_changed(changed_paths)
            if _all_paths_protected(substantive, protected):
                if index == current_index:
                    current_deferred = True
                continue
            merged = _merge_revert(base_data, after_data, working, protected)
            if merged != working:
                working = merged
                changed_any = True
            partially_protected = bool(substantive) and any(
                _path_overlaps(path, item) for path in substantive for item in protected
            )
            if partially_protected:
                if index == current_index:
                    current_deferred = True
            elif index != current_index:
                add_restored(other_version, rel_path)

        earliest_index = unwind_indices[0]
        earliest_entry = chain[earliest_index][3]
        earliest_base = snapshots[earliest_index][0]
        fully_reverted = (
            not _entry_created(earliest_entry)
            and earliest_base is not None
            and working == earliest_base
        )
        if (
            isinstance(working, dict)
            and not fully_reverted
            and (
                working.get("schema") == "design-agent/building@1"
                or target_path.name.endswith(".building.json")
            )
        ):
            base_storey = earliest_base.get("storey") if isinstance(earliest_base, dict) else None
            keep_per_floor = isinstance(base_storey, dict) and "per_floor" in base_storey
            base_offset = None
            if isinstance(earliest_base, dict):
                above_base = []
                for floor in earliest_base.get("floors") or []:
                    if not isinstance(floor, dict):
                        continue
                    try:
                        if int(floor.get("level")) >= 1:
                            above_base.append(floor)
                    except (TypeError, ValueError):
                        continue
                if above_base:
                    first_above = min(above_base, key=lambda floor: int(floor.get("level")))
                    if first_above.get("elevation") is not None:
                        base_offset = float(first_above["elevation"])
            # 完全回到修改前备份时不再重算，保留原始字节与哈希（含旧版校准的基准偏移）
            _recompute_building_elevations(
                working,
                keep_per_floor=keep_per_floor,
                preserve=manual_elevations,
                base_offset=base_offset,
            )

        if current_deferred:
            skipped.append(rel_path)
            add_skipped(current_version, rel_path)
            warnings.append("%s 已被后续未撤销的设计变更修改，跳过恢复以保留最新变更" % rel_path)
            if working != current_data and not created_delete:
                planned[rel_path] = {
                    "path": target_path,
                    "data": working,
                    "original": target_path.read_bytes() if target_path.exists() else None,
                }
        elif created_delete:
            restored.append(rel_path)
            add_restored(current_version, rel_path)
            if target_path.exists():
                planned[rel_path] = {
                    "path": target_path,
                    "delete": True,
                    "original": target_path.read_bytes(),
                }
        elif created_kept:
            restored.append(rel_path)
            add_restored(current_version, rel_path)
            if working != current_data:
                planned[rel_path] = {
                    "path": target_path,
                    "data": working,
                    "original": target_path.read_bytes() if target_path.exists() else None,
                }
        else:
            restored.append(rel_path)
            add_restored(current_version, rel_path)
            if manual_detected and changed_any:
                warnings.append("%s 回滚时已保留变更后的人工编辑" % rel_path)
            earliest_backup = snapshot_path(earliest_entry, "backup")
            if (
                not _entry_created(earliest_entry)
                and earliest_base is not None
                and working == earliest_base
                and earliest_backup is not None
                and earliest_backup.exists()
            ):
                # 无人工编辑且语义上完全回到修改前备份：直接恢复原始字节，保持原文件哈希
                original_bytes = target_path.read_bytes() if target_path.exists() else None
                backup_bytes = earliest_backup.read_bytes()
                if original_bytes != backup_bytes:
                    planned[rel_path] = {
                        "path": target_path,
                        "bytes": backup_bytes,
                        "original": original_bytes,
                    }
            elif working != current_data:
                planned[rel_path] = {
                    "path": target_path,
                    "data": working,
                    "original": target_path.read_bytes() if target_path.exists() else None,
                }

    if error:
        return {
            "schema": SCHEMA,
            "ok": False,
            "action": "rollback",
            "version_id": version_id,
            "restored": [],
            "skipped": skipped,
            "warnings": warnings,
            "errors": [error],
        }

    # 回滚时若活动平面保留了人工编辑，合并后的平面内容哈希与变更前不同；同步档案 plan_sha256，
    # 避免层高/平面已撤销但档案平面摘要仍指向旧内容导致跨字段不一致
    def planned_hash(rel_path, path):
        item = planned.get(rel_path)
        if item is not None:
            if item.get("delete"):
                return None
            if "bytes" in item:
                return hashlib.sha256(item["bytes"]).hexdigest()
            if "data" in item:
                return hashlib.sha256(_json_text(item["data"]).encode("utf-8")).hexdigest()
        return _sha256(path) if Path(path).is_file() else None

    profile_rel = next((item.get("path") for item in manifest.get("modified") or [] if item.get("kind") == "profile"), None)
    if profile_rel and profile_rel in restored:
        profile_path = root / profile_rel
        profile_item = planned.get(profile_rel)
        profile_data = None
        if profile_item and profile_item.get("delete"):
            profile_data = None
        elif profile_item and "bytes" in profile_item:
            try:
                profile_data = json.loads(profile_item["bytes"].decode("utf-8-sig"))
            except ValueError:
                profile_data = None
        elif profile_item and "data" in profile_item:
            profile_data = profile_item["data"]
        else:
            profile_data = _load_json(profile_path)
        if isinstance(profile_data, dict) and profile_data.get("plan_sha256"):
            bound_plan = _resolve_ref(profile_path.parent, profile_data.get("plan_file"))
            if bound_plan is not None and bound_plan.is_file():
                bound_rel = _rel(root, bound_plan.resolve())
                if bound_rel in restored:
                    new_hash = planned_hash(bound_rel, bound_plan)
                    if new_hash and profile_data.get("plan_sha256") != new_hash:
                        profile_data["plan_sha256"] = new_hash
                        original_bytes = (
                            profile_item.get("original")
                            if profile_item and "original" in profile_item
                            else (profile_path.read_bytes() if profile_path.exists() else None)
                        )
                        planned[profile_rel] = {
                            "path": profile_path,
                            "data": profile_data,
                            "original": original_bytes,
                        }

    # 第二阶段：准备版本清单更新，并把全部业务文件与清单纳入同一写入前备份
    now_text = time.strftime("%Y-%m-%dT%H:%M:%S")
    manifest.setdefault("rollbacks", []).append({
        "at": now_text,
        "restored": restored,
        "skipped": skipped,
    })
    manifest_writes = [(manifest_path, manifest)]
    for other_version, rels in restored_by_version.items():
        if other_version == current_version:
            continue
        other_manifest = manifest_by_id.get(other_version)
        other_path = manifest_paths.get(other_version)
        if other_manifest is None or other_path is None:
            continue
        other_manifest.setdefault("rollbacks", []).append({
            "at": now_text,
            "restored": rels,
            "skipped": [],
            "reason": "随后续版本回滚连带撤销",
        })
        manifest_writes.append((other_path, other_manifest))

    backups = {}
    for rel_path, item in planned.items():
        path = item["path"]
        backups[path] = item.get("original") if "original" in item else (path.read_bytes() if path.exists() else None)
    for path, _data in manifest_writes:
        backups[path] = path.read_bytes() if path.exists() else None

    # 第三阶段：统一写入业务文件与版本清单，任一写入失败恢复全部已写文件
    try:
        for rel_path, item in planned.items():
            path = item["path"]
            if item.get("delete"):
                if path.exists():
                    path.unlink()
            elif "bytes" in item:
                _write_json(path, item["bytes"])
            else:
                _write_json(path, item["data"])
        for path, data in manifest_writes:
            _write_json(path, data)
    except Exception as exc:  # noqa: BLE001
        failed = _restore_files(backups)
        errors = ["回滚写入失败，已恢复原文件：%s" % exc]
        if failed:
            errors.append("以下文件无法恢复：%s" % "、".join(_rel(root, item) for item in failed))
        return {
            "schema": SCHEMA,
            "ok": False,
            "action": "rollback",
            "version_id": version_id,
            "restored": [],
            "skipped": skipped,
            "warnings": warnings,
            "errors": errors,
        }

    return {
        "schema": SCHEMA,
        "ok": True,
        "action": "rollback",
        "version_id": version_id,
        "restored": restored,
        "skipped": skipped,
        "warnings": warnings,
        "errors": [],
    }


def list_versions(root):
    versions_dir = Path(root) / ".design-agent" / "versions"
    versions = []
    if versions_dir.exists():
        for manifest_path in sorted(versions_dir.glob("*/manifest.json")):
            manifest = _load_json(manifest_path)
            if isinstance(manifest, dict):
                versions.append({
                    "version_id": manifest.get("version_id") or manifest_path.parent.name,
                    "created_at": manifest.get("created_at"),
                    "change": manifest.get("change"),
                    "modified": [item.get("path") for item in manifest.get("modified") or []],
                    "stale": manifest.get("stale") or [],
                    "rollbacks": manifest.get("rollbacks") or [],
                })
    return {"schema": SCHEMA, "ok": True, "action": "list", "versions": versions, "errors": []}


def main():
    parser = argparse.ArgumentParser(description="项目设计变更影响分析与版本回滚")
    parser.add_argument("--root", required=True)
    parser.add_argument("--profile", default=DEFAULT_PROFILE)
    parser.add_argument("--action", choices=["preview", "apply", "rollback", "list"], required=True)
    parser.add_argument("--change", help="JSON 变更描述，如 {\"storey_height_mm\":3900,\"level\":3}")
    parser.add_argument("--version-id")
    parser.add_argument("--out")
    args = parser.parse_args()
    root = Path(args.root).resolve()
    profile_path = root / args.profile
    if args.action == "list":
        result = list_versions(root)
    elif args.action == "rollback":
        if not args.version_id:
            result = {"schema": SCHEMA, "ok": False, "errors": ["rollback 需要 --version-id"], "warnings": []}
        else:
            result = rollback_change(root, args.version_id)
    else:
        try:
            change = json.loads(args.change or "{}")
        except ValueError as error:
            result = {"schema": SCHEMA, "ok": False, "errors": ["change 不是有效 JSON：%s" % error], "warnings": []}
        else:
            if args.action == "preview":
                result = compute_impact(root, profile_path, change)
                result["action"] = "preview"
            else:
                result = apply_change(root, profile_path, change, version_id=args.version_id)
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text + "\n", encoding="utf-8")
    print(text)
    raise SystemExit(0 if result.get("ok") else 1)


if __name__ == "__main__":
    main()
