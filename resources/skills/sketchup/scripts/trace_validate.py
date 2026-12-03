"""Trace manifest validator for SketchUp freeform (no CAD source) modeling.

When the agent builds geometry from a reference image or pure creative intent
(no plan.json data flow), it must first record what it intends to build in a
trace manifest, then run this validator. Every ERROR must be fixed before any
geometry is created — this mirrors the plan_extract -> plan_verify discipline
for the CAD-sourced path, compensating for the missing structured data flow.

Usage:
    python trace_validate.py <trace_manifest.json> [--model <model_state.json>]

Exit code 0 = pass (no ERROR), 1 = ERROR found. WARN requires explanation
in the final report, does not fail the gate.

Manifest schema (design-agent/trace-manifest@1):
{
  "schema": "design-agent/trace-manifest@1",
  "source": {
    "kind": "reference-image" | "creative",
    "path": "C:/.../reference.png",      # omitted or null for creative
    "sha256": "...",                     # required when path given
    "description": "一句话说明依据"
  },
  "scope": {
    "workspace": "C:/<工作区>/<项目>",    # all artifacts must stay inside
    "layers": ["DA_墙体", "DA_门窗"]      # layers this task will create
  },
  "items": [                             # every distinct object to build
    {
      "id": "W01",                       # unique, stable across revisions
      "kind": "wall|slab|door|window|furniture|roof|terrain|other",
      "name": "构件类型_功能_编号",
      "placement": {"x": 0, "y": 0, "z": 0},   # meters, origin described below
      "size": {"w": 4.2, "d": 0.24, "h": 2.8}, # meters
      "rotation_deg": 0,                 # optional, around +Z
      "source": "标注在参考图东侧 | 用户原话 | AI 估算",  # provenance is mandatory
      "estimated": false,                # true when placement/size is a guess
      "notes": ""
    }
  ],
  "assumptions": ["层高取 2.8m（用户未说明，按常见住宅估算）"],
  "forbidden": ["不得改动模型中已存在的其他组", "不得删除用户既有内容"]
}
"""

import argparse
import hashlib
import json
import sys
from pathlib import Path

MIN_FREEFORM_ITEMS = 1
ALLOWED_KINDS = {
    "wall", "slab", "door", "window", "furniture",
    "roof", "terrain", "other",
}
ALLOWED_SOURCE_PREFIXES = ("用户", "标注", "图上", "图纸", "照片", "AI 估算", "AI估算", "参考")


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def validate(manifest: dict, model_state: dict | None) -> list[str]:
    errors: list[str] = []
    warns: list[str] = []

    if manifest.get("schema") != "design-agent/trace-manifest@1":
        errors.append(f"schema 必须是 design-agent/trace-manifest@1，实际为 {manifest.get('schema')!r}")
        return errors, warns

    # --- source ---
    source = manifest.get("source") or {}
    kind = source.get("kind")
    if kind not in ("reference-image", "creative"):
        errors.append(f"source.kind 必须是 reference-image 或 creative，实际为 {kind!r}")
    path = source.get("path")
    if kind == "reference-image":
        if not path:
            errors.append("source.kind=reference-image 时 source.path 必填")
        else:
            p = Path(path)
            if not p.is_file():
                errors.append(f"参考图不存在：{path}")
            else:
                expect = source.get("sha256")
                actual = sha256_file(str(p))
                if expect and expect != actual:
                    errors.append(f"参考图 sha256 不符：期望 {expect}，实际 {actual}")
                elif not expect:
                    errors.append("reference-image 必须带 source.sha256（先算再校验）")
    if not (source.get("description") or "").strip():
        errors.append("source.description 必填（一句话说明建模依据）")

    # --- scope ---
    scope = manifest.get("scope") or {}
    if not (scope.get("workspace") or "").strip():
        errors.append("scope.workspace 必填（所有产物必须留在其中）")
    layers = scope.get("layers")
    if not isinstance(layers, list) or not layers:
        errors.append("scope.layers 必须是非空数组（本任务要创建的图层名）")
    elif any(not isinstance(x, str) or not x.strip() for x in layers):
        errors.append("scope.layers 各项必须是非空字符串")

    # --- items ---
    items = manifest.get("items")
    if not isinstance(items, list) or len(items) < MIN_FREEFORM_ITEMS:
        errors.append(f"items 必须是非空数组（本任务要建的构件清单）")
        items = []
    ids = []
    for i, it in enumerate(items):
        tag = f"items[{i}]"
        iid = str(it.get("id", "")).strip()
        if not iid:
            errors.append(f"{tag}.id 必填")
        ids.append(iid)
        kind_i = it.get("kind")
        if kind_i not in ALLOWED_KINDS:
            errors.append(f"{tag}.kind 必须是 {sorted(ALLOWED_KINDS)} 之一，实际为 {kind_i!r}")
        if not str(it.get("name", "")).strip():
            errors.append(f"{tag}({iid}).name 必填（构件类型_功能_编号）")
        placement = it.get("placement")
        if not isinstance(placement, dict) or any(
            not isinstance(placement.get(k), (int, float)) for k in ("x", "y", "z")
        ):
            errors.append(f"{tag}({iid}).placement 必须是含 x/y/z 数字的对象（米）")
        size = it.get("size")
        if not isinstance(size, dict) or any(
            not isinstance(size.get(k), (int, float)) or size.get(k) <= 0
            for k in ("w", "d", "h")
        ):
            errors.append(f"{tag}({iid}).size 必须是含 w/d/h 正数的对象（米）")
        prov = str(it.get("source", "")).strip()
        if not prov:
            errors.append(f"{tag}({iid}).source 必填（每个构件必须写清依据来源）")
        elif not prov.startswith(ALLOWED_SOURCE_PREFIXES):
            warns.append(
                f"{tag}({iid}).source=「{prov}」不在惯用前缀（用户原话/图上标注/AI 估算）之内，请确认措辞可追溯"
            )
        if it.get("estimated") is True and not str(prov).startswith(("AI", "AI估算", "估算")):
            warns.append(f"{tag}({iid}) 标记 estimated=true 但 source 不是估算口径，两者应一致")

    dupes = {x for x in ids if ids.count(x) > 1 and x}
    if dupes:
        errors.append(f"items.id 重复：{sorted(dupes)}")

    if not isinstance(manifest.get("assumptions"), list):
        errors.append("assumptions 必须是数组（没有就写 []，不要省略）")

    # --- cross-check with model_state (post-build reconciliation) ---
    if model_state:
        built = model_state.get("items") or []
        built_ids = {str(x.get("id")) for x in built}
        missing = [x for x in ids if x and x not in built_ids]
        extra = [x for x in built_ids if x and x not in set(ids)]
        if missing:
            errors.append(f"清单内构件未建成：{missing}（改清单标 skipped 或补建，不得静默丢弃）")
        if extra:
            errors.append(f"建成超出清单的构件：{extra}（未声明就建属于越界，补记或移除）")

    return errors, warns


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("manifest")
    ap.add_argument("--model", help="可选：建模后的 model_state.json，做清单与实建对账")
    args = ap.parse_args()

    try:
        manifest = json.loads(Path(args.manifest).read_text("utf-8-sig"))
    except Exception as e:  # noqa: BLE001
        print(f"ERROR 无法读取清单：{e}")
        return 1
    model_state = None
    if args.model:
        try:
            model_state = json.loads(Path(args.model).read_text("utf-8-sig"))
        except Exception as e:  # noqa: BLE001
            print(f"ERROR 无法读取 model_state：{e}")
            return 1

    errors, warns = validate(manifest, model_state)
    for e in errors:
        print(f"ERROR {e}")
    for w in warns:
        print(f"WARN {w}")
    n_items = len(manifest.get("items") or [])
    print(
        f"{'FAIL' if errors else 'PASS'} items={n_items} errors={len(errors)} warns={len(warns)}"
    )
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
