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
import shutil
import string
import sys
import time
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

SCHEMA = "design-agent/project-change@1"
VERSION_SCHEMA = "design-agent/change-version@1"
DEFAULT_PROFILE = ".design-agent/project.json"


def _load_json(path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return default


def _write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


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


def _floor_levels(data):
    if data.get("schema") == "design-agent/building@1":
        return [floor.get("level") for floor in data.get("floors") or []]
    level = data.get("level") or data.get("floor") or (data.get("source") or {}).get("level")
    return [level] if level is not None else []


def compute_impact(root, profile_path, change):
    """计算变更影响范围；不修改任何文件。"""
    root = Path(root)
    profile_path = Path(profile_path)
    profile = _load_json(profile_path, {}) or {}
    artifacts = _scan_artifacts(root)
    affected = []
    errors = []
    warnings = []
    change = change or {}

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
        if level_key is None and profile.get("storey_height_mm") != target:
            affected.append({
                "path": _rel(root, profile_path), "kind": "profile", "exists": profile_path.exists(),
                "reason": "项目档案层高 %s → %s mm" % (profile.get("storey_height_mm"), target),
            })
        for path in artifacts["plans"]:
            data = _load_json(path)
            if not isinstance(data, dict):
                continue
            levels = [str(item) for item in _floor_levels(data)]
            if level_key is not None and levels and level_key not in levels:
                continue
            if level_key is not None and not levels:
                warnings.append("%s 未标注楼层，未自动归入目标楼层 %s" % (_rel(root, path), level_key))
                continue
            old = _plan_height(data)
            if old == target:
                continue
            affected.append({
                "path": _rel(root, path), "kind": "plan", "exists": True,
                "reason": "平面层高 %s → %s mm%s" % (old, target, ("（第 %s 层）" % level_key) if level_key else ""),
            })
        for path in artifacts["buildings"]:
            data = _load_json(path)
            if not isinstance(data, dict):
                continue
            for floor in data.get("floors") or []:
                if level_key is not None and str(floor.get("level")) != level_key:
                    continue
                old = floor.get("height") or _plan_height(floor.get("plan"))
                if old == target:
                    continue
                affected.append({
                    "path": _rel(root, path), "kind": "building", "exists": True,
                    "floor": floor.get("level"),
                    "reason": "第 %s 层标高/层高 %s → %s mm" % (floor.get("level"), old, target),
                })
                break
        if affected:
            for path in artifacts["quantities"]:
                affected.append({"path": _rel(root, path), "kind": "quantity", "exists": True, "reason": "依赖平面/整楼层高已变更，需重算工程量"})
            for path in artifacts["quotes"]:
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
        "warnings": warnings,
        "unaffected_count": sum(
            len(items) for key, items in artifacts.items() if key not in ("others",)
        ) - sum(1 for entry in affected if entry["kind"] in ("plan", "building", "quantity", "quote", "report")),
    }


def _apply_height_to_plan(plan, target):
    old = _plan_height(plan)
    storey = plan.setdefault("storey", {})
    storey["height"] = target
    storey["height_source"] = "user"
    storey["height_status"] = "confirmed"
    storey.pop("height_plan", None)
    for wall in plan.get("walls") or []:
        wall_height = wall.get("height")
        if wall_height is None or (old is not None and abs(float(wall_height) - float(old)) <= 1.0):
            wall["height"] = target
    return old


def _apply_change_to_files(root, affected, change, version_id, profile_path):
    root = Path(root)
    modified = []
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
            old = _apply_height_to_plan(data, float(height))
            data.setdefault("warnings", []).append("层高已按变更 %s 调整为 %s mm（原 %s）" % (version_id, height, old))
            _write_json(path, data)
            modified.append({"path": rel, "kind": "plan", "backup": _rel(root, backup), "sha256_before": before, "sha256_after": _sha256(path)})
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
                if old == float(height):
                    continue
                floor["height"] = float(height)
                _apply_height_to_plan(floor.setdefault("plan", {}), float(height))
                changed_any = True
            if changed_any:
                try:
                    import plan_building
                    plan_building.compute_cumulative_elevations(floors)
                except Exception:
                    pass
                heights = {str(f.get("level")): f.get("height") for f in floors}
                unique = sorted(set(heights.values()))
                data["storey"] = {"height": unique[0] if len(unique) == 1 else floors[0].get("height"), "per_floor": heights}
                data.setdefault("warnings", []).append("层高已按变更 %s 调整，原立面/剖面校准数据需重新核对" % version_id)
            _write_json(path, data)
            modified.append({"path": rel, "kind": "building", "backup": _rel(root, backup), "sha256_before": before, "sha256_after": _sha256(path)})

    # 档案最后写：先记录决策，再落层高/主材，避免中途失败把状态改半截
    profile_path = Path(profile_path)
    profile_entry = next((entry for entry in affected if entry["kind"] == "profile"), None)
    if profile_path.exists() or profile_entry:
        profile = _load_json(profile_path, {}) or {}
        if profile_path.exists():
            rel, backup = record_backup(profile_path)
            before = _sha256(profile_path)
        else:
            rel, backup, before = _rel(root, profile_path), None, None
        if height is not None and level_key is None:
            profile["storey_height_mm"] = float(height)
            profile["storey_height_source"] = "user"
            profile["storey_height_status"] = "confirmed"
            profile.pop("storey_height_plan_mm", None)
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
    modified = _apply_change_to_files(root, impact["affected"], change, version_id, profile_path)
    stale = [entry["path"] for entry in impact["affected"] if entry["kind"] in ("quantity", "quote", "report", "render") and entry.get("exists")]
    manifest = {
        "schema": VERSION_SCHEMA,
        "version_id": version_id,
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "change": change,
        "affected": impact["affected"],
        "modified": modified,
        "stale": stale,
        "warnings": impact.get("warnings") or [],
    }
    _write_json(version_dir / "manifest.json", manifest)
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
        "warnings": impact.get("warnings") or [],
        "errors": [],
    }


def rollback_change(root, version_id):
    root = Path(root)
    version_dir = root / ".design-agent" / "versions" / version_id
    manifest_path = version_dir / "manifest.json"
    manifest = _load_json(manifest_path)
    if not isinstance(manifest, dict):
        return {"schema": SCHEMA, "ok": False, "action": "rollback", "version_id": version_id, "errors": ["找不到版本 %s" % version_id]}
    restored = []
    for entry in manifest.get("modified") or []:
        backup = entry.get("backup")
        if not backup:
            continue
        backup_path = root / backup
        target_path = root / entry["path"]
        if not backup_path.exists():
            return {"schema": SCHEMA, "ok": False, "action": "rollback", "version_id": version_id, "errors": ["备份缺失：%s" % backup]}
        target_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(backup_path, target_path)
        restored.append(entry["path"])
    manifest.setdefault("rollbacks", []).append({"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "restored": restored})
    _write_json(manifest_path, manifest)
    return {
        "schema": SCHEMA,
        "ok": True,
        "action": "rollback",
        "version_id": version_id,
        "restored": restored,
        "warnings": [],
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
