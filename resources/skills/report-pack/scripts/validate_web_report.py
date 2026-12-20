#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""单文件离线交互式汇报网页自动校验器（validate_web_report.py）。

交付前执行，核对：
1. HTML 离线自包含：不允许任何外部脚本/样式/图片（含协议相对的 `//host/...`、
   CSS `url(...)`、动态 `import()` 与 `fetch()`），图片必须内联成 data URL；
2. 章节契约：`data-chapter-id` 与 `data-motion-index` 一一对应，且序号从 1 连续；
3. 清单里实际存在的素材图片已全部内联；
4. 若清单指定了 plan_json / building_json，确认离线 3D 视口与数据已正确嵌入。

退出码：0 = 通过，1 = 有错误。
"""
import argparse
import json
import re
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import pipeline_status as ps  # noqa: E402

# 外链判定：https?:// 与协议相对的 //host/... 都算
_EXTERNAL = r"(?:https?:)?//[^\s\"')]+"

_EXTERNAL_PATTERNS = (
    (re.compile(r'<script[^>]*\ssrc\s*=\s*["\'](%s)' % _EXTERNAL, re.I), "外部脚本"),
    (re.compile(r'<link[^>]*\shref\s*=\s*["\'](%s)' % _EXTERNAL, re.I), "外部样式"),
    (re.compile(r'<img[^>]*\ssrc\s*=\s*["\'](%s)' % _EXTERNAL, re.I), "外部图片"),
    (re.compile(r'<img[^>]*\ssrcset\s*=\s*["\']([^"\']*%s)' % _EXTERNAL, re.I), "外部图片 srcset"),
    (re.compile(r'url\(\s*["\']?(%s)' % _EXTERNAL, re.I), "外部 CSS 资源"),
    (re.compile(r'\bimport\s*\(\s*["\'](%s)' % _EXTERNAL), "动态 import 外链"),
    (re.compile(r'\bfetch\s*\(\s*["\'](%s)' % _EXTERNAL), "运行时 fetch 外链"),
)

_IMG_SRC = re.compile(r'<img[^>]*\ssrc\s*=\s*["\']([^"\']+)["\']', re.I)
_DATA_IMG = re.compile(r'src\s*=\s*["\']data:image/', re.I)


def _check_offline(content, errors):
    for pattern, label in _EXTERNAL_PATTERNS:
        hits = pattern.findall(content)
        if hits:
            errors.append("检测到%s（破坏单文件离线可用）：%s" % (label, hits[:3]))

    local = [m for m in _IMG_SRC.findall(content) if not m.startswith("data:image/")]
    if local:
        errors.append("存在未内联为 data URL 的图片（离线发给甲方会裂图）：%s" % local[:3])


def _check_chapters(content, errors):
    ids = re.findall(r'data-chapter-id=["\']([^"\']+)["\']', content)
    raw_idx = re.findall(r'data-motion-index=["\'](\d+)["\']', content)
    if not ids:
        errors.append("未找到任何 data-chapter-id 章节节点")
        return
    if len(ids) != len(raw_idx):
        errors.append("章节数 (%d) 与 data-motion-index 数 (%d) 不一致" % (len(ids), len(raw_idx)))
        return
    if len(set(ids)) != len(ids):
        errors.append("data-chapter-id 有重复值")
    indices = sorted(int(v) for v in raw_idx)
    if indices != list(range(1, len(indices) + 1)):
        errors.append("data-motion-index 不是从 1 连续递增：%s" % indices[:10])


def _check_manifest(manifest_path, html_path, content, errors):
    base_dir = manifest_path.parent.resolve()
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        errors.append("清单读取失败：%s" % exc)
        return

    def resolve(raw):
        if not raw:
            return None
        path = Path(str(raw))
        return path if path.is_absolute() else (base_dir / path).resolve()

    expected = 0
    for item in manifest.get("renders") or []:
        path = resolve(item.get("path"))
        if path and path.exists():
            expected += 1
    for key in ("plan_image", "moodboard"):
        path = resolve(manifest.get(key))
        if path and path.exists():
            expected += 1

    actual = len(_DATA_IMG.findall(content))
    if expected > 0 and actual < expected:
        errors.append("清单中有 %d 张存在的素材图片，但 HTML 仅内联了 %d 张" % (expected, actual))

    plan_ref = resolve(manifest.get("building_json") or manifest.get("plan_json"))
    if plan_ref and plan_ref.exists():
        if 'id="da3dCanvas"' not in content or "const MODEL = null" in content:
            errors.append("清单指定了平面/建筑 JSON，但 HTML 未成功嵌入离线 3D 视口数据")

    prov_err = ps._html_provenance_error(html_path, manifest_path, manifest, html_text=content)
    if prov_err:
        errors.append(prov_err)


def validate(manifest_path, html_path):
    errors = []
    if not html_path.exists():
        return ["输出 HTML 文件不存在：%s" % html_path]

    content = html_path.read_text(encoding="utf-8")
    if "<!doctype html>" not in content.lower():
        errors.append("缺少标准 HTML5 文档声明 <!doctype html>")

    _check_offline(content, errors)
    _check_chapters(content, errors)
    if manifest_path and manifest_path.exists():
        _check_manifest(manifest_path, html_path, content, errors)
    return errors


def main():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass
    parser = argparse.ArgumentParser(description="校验单文件离线汇报 HTML 完整性")
    parser.add_argument("--manifest", help="deck.json 路径")
    parser.add_argument("--html", required=True, help="生成的 HTML 路径")
    args = parser.parse_args()

    errors = validate(
        Path(args.manifest).resolve() if args.manifest else None,
        Path(args.html).resolve(),
    )
    print(json.dumps({"ok": not errors, "errors": errors}, ensure_ascii=False))
    return 0 if not errors else 1


if __name__ == "__main__":
    raise SystemExit(main())
