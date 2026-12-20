#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""单文件离线交互式方案汇报网页生成器（build_web_report.py）。

读取与 build_deck.py 同源的 deck.json 清单（支持额外传入 plan_json / building_json 与 theme / mode），
生成单文件完全离线可打开的交互式 HTML 汇报：
- 支持右上角一键切换「网页连续滚动（scroll）」与「PPT 单页翻页（slides，支持键盘 ←/→/Space）」双模式；
- 所有素材图片自动转 base64 data URL 内联，0 外部 CDN，微信发给甲方双击离线秒开；
- 传入 plan_json / building_json 时自动内嵌零依赖 Canvas 3D 体块交互漫游器（鼠标拖拽旋转、滚轮缩放、楼层剖切）。

用法：
  python build_web_report.py --manifest .design-agent/report/deck.json [--out 方案汇报.html] [--mode scroll|slides]
"""
import argparse
import base64
import hashlib
import html
import json
import math
import mimetypes
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import codecheck_view as cv  # noqa: E402
import pipeline_status as ps  # noqa: E402


def _resolve(base_dir: Path, raw):
    if not raw:
        return None
    p = Path(str(raw))
    return p if p.is_absolute() else (base_dir / p).resolve()


def _img_data_url_and_sha(path: Path | None):
    if not path or not path.exists() or not path.is_file():
        return None, None
    mime, _ = mimetypes.guess_type(str(path))
    if not mime or not mime.startswith("image/"):
        ext = path.suffix.lower()
        mime = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml"}.get(ext, "image/png")
    raw = path.read_bytes()
    b64 = base64.b64encode(raw).decode("ascii")
    return f"data:{mime};base64,{b64}", hashlib.sha256(raw).hexdigest()


def _img_data_url(path: Path | None):
    url, _sha = _img_data_url_and_sha(path)
    return url


def _esc(text):
    return html.escape(str(text or ""), quote=True)


def _sha256_file(path: Path | None):
    if not path or not path.is_file():
        return None
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


_CURRENCY_SYMBOLS = {
    "CNY": "¥",
    "RMB": "¥",
    "USD": "$",
    "EUR": "€",
    "GBP": "£",
    "HKD": "HK$",
}


def _format_currency_amount(amount: float, currency) -> str:
    code = str(currency or "CNY").strip().upper() or "CNY"
    sym = _CURRENCY_SYMBOLS.get(code)
    if sym:
        return f"{sym} {amount:,.0f}"
    return f"{code} {amount:,.0f}"


def _extract_3d_preview_payload(plan_or_building_path: Path):
    """提取轻量化楼层墙线 + 房间摘要给单文件离线 3D Canvas 漫游器。"""
    if not plan_or_building_path or not plan_or_building_path.exists():
        return None
    data = json.loads(plan_or_building_path.read_text(encoding="utf-8"))
    schema = str(data.get("schema") or "")
    floors_raw = data.get("floors") or [] if schema.startswith("design-agent/building@") else [{"level": 1, "name": "首层", "elevation": 0, "height": (data.get("storey") or {}).get("height", 2800), "plan": data}]

    floors = []
    for fl in floors_raw:
        p = fl.get("plan") if isinstance(fl.get("plan"), dict) else fl
        z0 = float(fl.get("elevation", 0))
        h = float(fl.get("height") or (p.get("storey") or {}).get("height", 2800))
        walls = []
        for w in p.get("walls") or []:
            walls.append([
                round(float(w["start"][0])),
                round(float(w["start"][1])),
                round(float(w["end"][0])),
                round(float(w["end"][1])),
                round(float(w.get("height") or h)),
            ])
        rooms = []
        for rm in p.get("rooms") or []:
            rooms.append({
                "id": rm.get("id"),
                "name": rm.get("name"),
                "type": rm.get("type", "room"),
                "area_m2": rm.get("area_m2", 0),
                "void_area_m2": rm.get("void_area_m2"),
                "confidence": rm.get("confidence", "high"),
            })
        floors.append({
            "level": fl.get("level", 1),
            "name": fl.get("name") or f"{fl.get('level', 1)}F",
            "z0": round(z0),
            "h": round(h),
            "walls": walls,
            "rooms": rooms,
        })
    return {"floors": floors}


def build_html(manifest_path: Path, out_override=None, mode_override=None):
    base_dir = manifest_path.parent.resolve()
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    title = manifest.get("title") or "空间设计方案汇报"
    subtitle = manifest.get("subtitle") or "设计方案交互式汇报"
    date_str = manifest.get("date") or ""
    default_mode = mode_override or manifest.get("mode") or "scroll"
    theme = manifest.get("theme") or "architectural"

    # 读取可选关联 JSON
    profile = {}
    pp = _resolve(base_dir, manifest.get("project_profile"))
    if pp and pp.exists():
        profile = json.loads(pp.read_text(encoding="utf-8"))

    codecheck = None
    cp = _resolve(base_dir, manifest.get("codecheck_json"))
    if cp and cp.exists():
        codecheck = json.loads(cp.read_text(encoding="utf-8"))

    quantity = None
    qp = _resolve(base_dir, manifest.get("quantity_json"))
    if qp and qp.exists():
        quantity = json.loads(qp.read_text(encoding="utf-8"))

    plan_ref = _resolve(base_dir, manifest.get("building_json") or manifest.get("plan_json"))
    model_payload = _extract_3d_preview_payload(plan_ref) if plan_ref else None

    # 内联素材图片（同步记录各角色图片内容摘要，避免网页图片与归档原图不一致）
    embedded_images_meta = []
    plan_img, plan_img_sha = _img_data_url_and_sha(_resolve(base_dir, manifest.get("plan_image")))
    if plan_img_sha:
        embedded_images_meta.append({"role": "plan_image", "index": 0, "sha256": plan_img_sha})
    mood_img, mood_img_sha = _img_data_url_and_sha(_resolve(base_dir, manifest.get("moodboard")))
    if mood_img_sha:
        embedded_images_meta.append({"role": "moodboard", "index": 0, "sha256": mood_img_sha})
    renders = []
    for idx_r, item in enumerate(manifest.get("renders") or [], start=1):
        if not isinstance(item, dict):
            continue
        rp = _resolve(base_dir, item.get("path"))
        url, r_sha = _img_data_url_and_sha(rp)
        if url:
            renders.append({"url": url, "caption": item.get("caption") or (rp.stem if rp else "")})
            if r_sha:
                embedded_images_meta.append({"role": "render", "index": idx_r, "sha256": r_sha})
    cover_img = renders[0]["url"] if renders else (mood_img or plan_img)

    chapters = []

    def add_chapter(cid, nav_label, body_html):
        idx = len(chapters) + 1
        chapters.append((cid, nav_label, f'''<section class="chapter" data-chapter-id="{_esc(cid)}" data-motion-index="{idx}" data-transition="fade-slide" data-enter="reveal">{body_html}</section>'''))

    # 1. 封面章
    cover_bg = f'<div class="cover-media"><img src="{cover_img}" alt="封面效果" /></div>' if cover_img else '<div class="cover-media cover-placeholder"><span>DESIGN PROPOSAL</span></div>'
    meta_chips = []
    if profile.get("building_type"):
        meta_chips.append(f"类型 · {profile['building_type']}")
    if profile.get("area_m2"):
        meta_chips.append(f"面积 · {profile['area_m2']} ㎡")
    if profile.get("style"):
        meta_chips.append(f"风格 · {profile['style']}")
    if date_str:
        meta_chips.append(date_str)
    chips_html = "".join(f'<span class="chip">{_esc(c)}</span>' for c in meta_chips)
    add_chapter(
        "cover",
        "封面",
        f'''<div class="cover-grid">
          <div class="cover-copy">
            <div class="kicker">ARCHITECTURAL &amp; INTERIOR PRESENTATION</div>
            <h1>{_esc(title)}</h1>
            <p class="subtitle">{_esc(subtitle)}</p>
            <div class="chips">{chips_html}</div>
          </div>
          {cover_bg}
        </div>''',
    )

    # 2. 项目概况（有 profile 时）
    if profile:
        height_text = "—"
        if profile.get("storey_height_mm") is not None:
            height_text = f"{profile['storey_height_mm']} mm"
            if profile.get("storey_height_status") == "pending":
                height_text += "（待核）"
                if profile.get("storey_height_plan_mm") not in (None, profile.get("storey_height_mm")):
                    height_text += f"，与平面 {profile['storey_height_plan_mm']} mm 不一致"
        elif profile.get("storey_height_status") == "pending":
            plan_mm = profile.get("storey_height_plan_mm")
            height_text = (
                f"待核（平面默认 {plan_mm} mm）" if plan_mm is not None else "待核（未确认层高）"
            )
        kv_pairs = [
            ("项目名称", profile.get("name") or title),
            ("建筑类型", profile.get("building_type") or "—"),
            ("设计风格", profile.get("style") or "—"),
            ("建筑面积", f"{profile['area_m2']} ㎡" if profile.get("area_m2") else "—"),
            ("层高", height_text),
            ("投资预算", str(profile.get("budget") or "—")),
            ("核心主材", "、".join(profile.get("materials") or []) if isinstance(profile.get("materials"), list) else str(profile.get("materials") or "—")),
        ]
        cards = "".join(f'<div class="kpi-card"><div class="kpi-label">{_esc(k)}</div><div class="kpi-val">{_esc(v)}</div></div>' for k, v in kv_pairs)
        constraints = profile.get("constraints") or profile.get("hard_constraints") or []
        c_html = ""
        if constraints:
            c_items = "".join(f"<li>{_esc(x)}</li>" for x in constraints)
            c_html = f'<div class="note-box"><h3>设计边界与约束</h3><ul>{c_items}</ul></div>'
        add_chapter("overview", "项目概况", f'<div class="sec-head"><span>01</span><h2>项目概况与定位</h2></div><div class="kpi-grid">{cards}</div>{c_html}')

    # 3. 平面与 3D 交互漫游（有 plan_img 或 model_payload）
    if plan_img or model_payload:
        left_part = f'<div class="media-card"><img src="{plan_img}" alt="平面布置图" class="zoomable" /><div class="caption">平面布置与核查标注图</div></div>' if plan_img else ""
        right_part = ""
        if model_payload:
            fl_btns = '<button class="f-btn active" data-floor="all">全部楼层</button>' + "".join(
                f'<button class="f-btn" data-floor="{_esc(f["level"])}">{_esc(f["name"])}</button>' for f in model_payload["floors"]
            )
            room_rows = ""
            for f in model_payload["floors"]:
                for rm in f["rooms"]:
                    area_txt = f"挑空 {rm.get('void_area_m2', 0)} ㎡" if rm.get("type") == "void" else f"{rm.get('area_m2', 0)} ㎡"
                    room_rows += f"<tr><td>{_esc(f['name'])}</td><td>{_esc(rm['name'])}</td><td class='num'>{_esc(area_txt)}</td></tr>"
            right_part = f'''<div class="viewer-card">
              <div class="viewer-bar">
                <strong>离线 3D 体块交互视口（拖拽旋转 · 滚轮缩放）</strong>
                <div class="floor-tabs">{fl_btns}</div>
              </div>
              <canvas id="da3dCanvas" width="760" height="440"></canvas>
              {f'<div class="room-mini"><table><thead><tr><th>楼层</th><th>空间</th><th class="num">面积</th></tr></thead><tbody>{room_rows}</tbody></table></div>' if room_rows else ''}
            </div>'''
        add_chapter("plan-3d", "平面与三维", f'<div class="sec-head"><span>02</span><h2>平面布局与三维体块推敲</h2></div><div class="two-col">{left_part}{right_part}</div>')

    # 4. 分析页
    for idx_a, an in enumerate(manifest.get("analysis") or [], start=1):
        a_img, a_img_sha = _img_data_url_and_sha(_resolve(base_dir, an.get("image")))
        if a_img_sha:
            embedded_images_meta.append({"role": "analysis", "index": idx_a, "sha256": a_img_sha})
        bullets = "".join(f"<li>{_esc(b)}</li>" for b in an.get("bullets") or [])
        img_block = f'<div class="media-card"><img src="{a_img}" alt="{_esc(an.get("title"))}" class="zoomable" /></div>' if a_img else ""
        add_chapter(
            f"analysis-{idx_a}",
            an.get("title") or f"分析 {idx_a}",
            f'<div class="sec-head"><span>AN</span><h2>{_esc(an.get("title") or "方案分析")}</h2></div><div class="two-col"><div class="bullet-card"><ul>{bullets}</ul></div>{img_block}</div>',
        )

    # 5. 情绪板 / 风格意向
    if mood_img:
        add_chapter(
            "moodboard",
            "风格意向",
            f'<div class="sec-head"><span>03</span><h2>风格意向与材质情绪板</h2></div><div class="media-card full"><img src="{mood_img}" alt="风格情绪板" class="zoomable" /></div>',
        )

    # 6. 效果图画廊
    if renders:
        cards = "".join(
            f'<figure class="gallery-item"><img src="{r["url"]}" alt="{_esc(r["caption"])}" class="zoomable" /><figcaption>{_esc(r["caption"])}</figcaption></figure>'
            for r in renders
        )
        add_chapter("renders", "空间效果", f'<div class="sec-head"><span>04</span><h2>关键空间效果图呈现</h2></div><div class="gallery-grid">{cards}</div>')

    # 7. 规范初查
    if codecheck:
        state = cv.judge(codecheck)
        label = cv.rules_label(codecheck)
        head = state["summary"] + (f"｜{label}" if label else "")
        body = f'<p class="disclaimer">提示：以下为依据内置规则库的初查结果，正式施工图结论以现行国家与地方规范条文为准。</p><p class="codecheck-summary">{_esc(head)}</p>'
        if state["judged"]:
            rows = ""
            for it in state["findings"][:40]:
                st = cv.status_of(it)
                badge_cls = {"fail": "bad", "warn": "warn", "pass": "ok"}.get(st, "warn")
                badge_txt = cv.STATUS_LABELS.get(st, st or "未判定")
                rows += f'<tr><td>{_esc(it.get("location") or it.get("target") or it.get("room") or "")}</td><td>{_esc(it.get("item") or it.get("rule") or "")}</td><td><span class="badge {badge_cls}">{_esc(badge_txt)}</span></td><td>{_esc(it.get("detail") or it.get("reason") or "")}</td></tr>'
            body += f'<div class="table-wrap"><table><thead><tr><th>对象</th><th>检查项</th><th>状态</th><th>说明</th></tr></thead><tbody>{rows}</tbody></table></div>'
        else:
            body += f'<div class="note-box"><h3>本次没有做判定</h3><p>{_esc(state["reason"])}</p><p>没有判定不等于满足规范，正式结论要等核对完房间、或换用对应建筑的规则库后再出。</p></div>'
        add_chapter(
            "codecheck",
            "规范初查",
            f'<div class="sec-head"><span>05</span><h2>规范初查结果</h2></div>{body}',
        )

    # 8. 工程量与造价估算（同时兼容 summary 与 plan_quantity.py 的 quantities 结构，含整楼分楼层汇总）
    if quantity:
        summary = quantity.get("summary") or {}
        q_block = quantity.get("quantities") if isinstance(quantity.get("quantities"), dict) else {}
        q_nums = q_block.get("quantities") if isinstance(q_block.get("quantities"), dict) else {}
        quote = quantity.get("quote") or {}
        floor_area = summary.get("floor_area_m2")
        if floor_area is None and q_nums.get("floor_area_all") is not None:
            floor_area = q_nums.get("floor_area_all")
        wall_area = summary.get("wall_area_m2")
        if wall_area is None and (q_nums.get("wall_area_dry") is not None or q_nums.get("wall_area_wet") is not None):
            wall_area = round(float(q_nums.get("wall_area_dry") or 0) + float(q_nums.get("wall_area_wet") or 0), 2)
        room_count = summary.get("room_count")
        if room_count is None and q_nums.get("room_count") is not None:
            room_count = q_nums.get("room_count")
        q_cards = []
        if floor_area is not None:
            q_cards.append(("地面净面积", f"{floor_area} ㎡"))
        if wall_area is not None:
            q_cards.append(("墙面面积", f"{wall_area} ㎡"))
        if room_count is not None:
            q_cards.append(("计入房间数", f"{room_count} 间"))
        if isinstance(quote, dict) and quote:
            quote_err = ps._quote_json_error(quote)
            raw_total = quote.get("total")
            try:
                total_num = None if (raw_total is None or isinstance(raw_total, bool) or (isinstance(raw_total, str) and not raw_total.strip())) else float(raw_total)
            except (TypeError, ValueError):
                total_num = None
            total_invalid = total_num is None or not math.isfinite(total_num) or total_num < 0
            incomplete_quote = bool(quote_err) or total_invalid
            if raw_total is not None:
                q_cards.append((
                    "已计价小计（报价不完整）" if incomplete_quote else "估算总造价",
                    "数值异常待核实" if total_invalid else _format_currency_amount(total_num, quote.get("currency")),
                ))
            elif quote_err:
                q_cards.append(("已计价小计（报价不完整）", "缺少合计待核实"))
        kpis = "".join(f'<div class="kpi-card"><div class="kpi-label">{_esc(k)}</div><div class="kpi-val">{_esc(v)}</div></div>' for k, v in q_cards)
        floor_table = ""
        q_floors = q_block.get("floors") if isinstance(q_block.get("floors"), list) else []
        if len(q_floors) > 1:
            f_rows = ""
            for fl in q_floors:
                if not isinstance(fl, dict):
                    continue
                fq = fl.get("quantities") if isinstance(fl.get("quantities"), dict) else {}
                fw = round(float(fq.get("wall_area_dry") or 0) + float(fq.get("wall_area_wet") or 0), 2)
                fl_label = fl.get("name") or f"第 {fl.get('level')} 层"
                f_rows += (
                    f"<tr><td>{_esc(fl_label)}</td>"
                    f"<td class='num'>{_esc(fl.get('storey_height', '—'))} mm</td>"
                    f"<td class='num'>{_esc(fq.get('floor_area_all', 0))} ㎡</td>"
                    f"<td class='num'>{_esc(fw)} ㎡</td>"
                    f"<td class='num'>{_esc(fq.get('room_count', 0))} 间</td></tr>"
                )
            if f_rows:
                floor_table = (
                    '<div class="table-wrap"><table>'
                    '<thead><tr><th>楼层</th><th class="num">层高</th><th class="num">地面面积</th><th class="num">墙面面积</th><th class="num">房间数</th></tr></thead>'
                    f'<tbody>{f_rows}</tbody></table></div>'
                )
        raw_notes = quantity.get("notes") or q_block.get("assumptions") or []
        notes = "".join(f"<li>{_esc(n)}</li>" for n in raw_notes)
        add_chapter(
            "quantity",
            "工程量造价",
            f'<div class="sec-head"><span>06</span><h2>工程量汇总与造价估算</h2></div><div class="kpi-grid">{kpis}</div>{floor_table}{f"<div class=note-box><h3>计价与口径说明</h3><ul>{notes}</ul></div>" if notes else ""}',
        )

    # 9. 下一步推进
    next_steps = manifest.get("next_steps") or []
    if next_steps:
        ns_html = "".join(f'<div class="step-item"><span class="step-num">{i:02d}</span><div>{_esc(s)}</div></div>' for i, s in enumerate(next_steps, start=1))
        add_chapter("next-steps", "下一步计划", f'<div class="sec-head"><span>07</span><h2>深化与下一步工作安排</h2></div><div class="steps-grid">{ns_html}</div>')

    nav_links = "".join(f'<button class="nav-pill" data-jump="{i}">{_esc(label)}</button>' for i, (_cid, label, _h) in enumerate(chapters))
    chapters_html = "\n".join(h for _cid, _lbl, h in chapters)
    model_json_safe = json.dumps(model_payload, ensure_ascii=False).replace("</", "<\\/") if model_payload else "null"
    # 对外交付网页仅写入来源角色与 SHA-256 摘要，不暴露本机绝对路径
    provenance_payload = {
        "schema": "design-agent/web-report-provenance@1",
        "deckSha256": _sha256_file(manifest_path),
        "projectProfileSha256": _sha256_file(pp),
        "planSha256": _sha256_file(plan_ref),
        "codecheckSha256": _sha256_file(cp),
        "quantitySha256": _sha256_file(qp),
        "images": embedded_images_meta,
    }
    provenance_json_safe = json.dumps(provenance_payload, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")

    theme_vars = {
        "minimal_dark": "--bg:#0f1115;--surface:#181b22;--fg:#f4f4f5;--muted:#a1a1aa;--accent:#38bdf8;--border:#27272a;",
        "warm_editorial": "--bg:#f7f4ef;--surface:#ffffff;--fg:#1f1c18;--muted:#6e655a;--accent:#b45309;--border:#e7dfd4;",
    }.get(theme, "--bg:#f8f9fb;--surface:#ffffff;--fg:#18181b;--muted:#64748b;--accent:#2563eb;--border:#e2e8f0;")

    doc_html = f'''<!doctype html>
<html lang="zh-CN" data-mode="{_esc(default_mode)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="design-agent-provenance-schema" content="design-agent/web-report-provenance@1" />
<title>{_esc(title)}</title>
<script id="daReportProvenance" type="application/json">{provenance_json_safe}</script>
<style>
:root {{{theme_vars}}}
*{{box-sizing:border-box}}
html,body{{margin:0;padding:0;background:var(--bg);color:var(--fg);font-family:"Microsoft YaHei","PingFang SC","Noto Sans SC",system-ui,sans-serif;line-height:1.6}}
.topbar{{position:sticky;top:0;z-index:30;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 24px;background:color-mix(in srgb,var(--surface) 92%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--border)}}
.brand{{font-weight:700;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:260px}}
.nav-strip{{display:flex;gap:6px;overflow-x:auto;padding:2px 0}}
.nav-pill{{border:1px solid var(--border);background:transparent;color:var(--muted);padding:4px 10px;border-radius:999px;font-size:12px;cursor:pointer;white-space:nowrap}}
.nav-pill.active,.nav-pill:hover{{border-color:var(--accent);color:var(--accent)}}
.mode-switch{{display:flex;gap:4px;background:color-mix(in srgb,var(--border) 55%,transparent);padding:3px;border-radius:10px;flex-shrink:0}}
.mode-btn{{border:none;background:transparent;color:var(--muted);padding:4px 10px;border-radius:7px;font-size:12px;cursor:pointer}}
.mode-btn.active{{background:var(--surface);color:var(--fg);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.08)}}
main{{max-width:1280px;margin:0 auto;padding:28px 24px 80px}}
.chapter{{background:var(--surface);border:1px solid var(--border);border-radius:20px;padding:36px 40px;margin-bottom:28px;transition:opacity .45s ease,transform .45s ease}}
html[data-mode="slides"] main{{max-width:100%;height:calc(100vh - 56px);padding:20px 32px 64px;display:flex;align-items:center;justify-content:center;overflow:hidden}}
html[data-mode="slides"] .chapter{{display:none;width:100%;max-width:1280px;max-height:100%;overflow:auto;margin:0}}
html[data-mode="slides"] .chapter.slide-active{{display:block;animation:slideIn .35s ease}}
@keyframes slideIn{{from{{opacity:0;transform:translateY(14px)}}to{{opacity:1;transform:none}}}}
.slide-controls{{display:none;position:fixed;bottom:16px;left:50%;transform:translateX(-50%);z-index:40;background:var(--surface);border:1px solid var(--border);border-radius:999px;padding:6px 14px;gap:12px;align-items:center;box-shadow:0 8px 24px rgba(0,0,0,.12);font-size:12px}}
html[data-mode="slides"] .slide-controls{{display:flex}}
.slide-controls button{{border:1px solid var(--border);background:var(--bg);color:var(--fg);padding:4px 12px;border-radius:999px;cursor:pointer}}
.cover-grid{{display:grid;grid-template-columns:1.1fr 1fr;gap:32px;align-items:center}}
.kicker{{font-size:11px;letter-spacing:.18em;color:var(--accent);font-weight:700}}
h1{{font-size:38px;line-height:1.2;margin:14px 0 12px}}
h2{{font-size:24px;margin:0}}
.subtitle{{font-size:16px;color:var(--muted);margin:0 0 20px}}
.chips{{display:flex;flex-wrap:wrap;gap:8px}}
.chip{{padding:5px 12px;border-radius:999px;background:color-mix(in srgb,var(--accent) 10%,transparent);color:var(--accent);font-size:12px;font-weight:600}}
.cover-media{{border-radius:16px;overflow:hidden;border:1px solid var(--border);min-height:320px;display:flex;align-items:center;justify-content:center;background:var(--bg)}}
.cover-media img{{width:100%;height:100%;max-height:460px;object-fit:cover;display:block}}
.cover-placeholder{{color:var(--muted);letter-spacing:.2em;font-weight:700}}
.sec-head{{display:flex;align-items:baseline;gap:12px;margin-bottom:22px;border-bottom:1px solid var(--border);padding-bottom:12px}}
.sec-head span{{font-family:monospace;font-size:13px;font-weight:700;color:var(--accent)}}
.kpi-grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px;margin-bottom:18px}}
.kpi-card{{padding:16px;border-radius:14px;border:1px solid var(--border);background:var(--bg)}}
.kpi-label{{font-size:12px;color:var(--muted)}}
.kpi-val{{font-size:20px;font-weight:700;margin-top:6px}}
.two-col{{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:20px;align-items:start}}
.media-card{{border:1px solid var(--border);border-radius:14px;overflow:hidden;background:var(--bg)}}
.media-card img{{width:100%;max-height:520px;object-fit:contain;display:block;cursor:zoom-in;background:#fff}}
.media-card .caption{{padding:10px 14px;font-size:12px;color:var(--muted)}}
.viewer-card{{border:1px solid var(--border);border-radius:14px;overflow:hidden;background:var(--bg)}}
.viewer-bar{{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:10px 14px;background:var(--surface);border-bottom:1px solid var(--border);font-size:12px}}
.floor-tabs{{display:flex;gap:4px;flex-wrap:wrap}}
.f-btn{{border:1px solid var(--border);background:var(--bg);color:var(--fg);padding:3px 9px;border-radius:999px;font-size:11px;cursor:pointer}}
.f-btn.active{{background:var(--accent);border-color:var(--accent);color:#fff}}
#da3dCanvas{{width:100%;height:380px;display:block;cursor:grab;background:linear-gradient(180deg,#f8fafc,#eef2f7)}}
.room-mini{{max-height:170px;overflow:auto;border-top:1px solid var(--border);background:var(--surface)}}
.gallery-grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px}}
.gallery-item{{margin:0;border:1px solid var(--border);border-radius:14px;overflow:hidden;background:var(--bg)}}
.gallery-item img{{width:100%;height:240px;object-fit:cover;display:block;cursor:zoom-in}}
.gallery-item figcaption{{padding:10px 12px;font-size:12px;color:var(--muted)}}
.table-wrap{{overflow:auto;border:1px solid var(--border);border-radius:12px}}
table{{width:100%;border-collapse:collapse;font-size:13px}}
th,td{{padding:9px 12px;border-bottom:1px solid var(--border);text-align:left}}
th{{background:var(--bg);font-size:12px;color:var(--muted)}}
.num{{text-align:right;font-family:monospace}}
.badge{{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600}}
.badge.ok{{background:#dcfce7;color:#166534}}.badge.warn{{background:#fef3c7;color:#92400e}}.badge.bad{{background:#fee2e2;color:#991b1b}}
.note-box,.bullet-card{{padding:16px 20px;border-radius:14px;border:1px solid var(--border);background:var(--bg)}}
.note-box h3{{margin:0 0 8px;font-size:14px}}
.disclaimer{{font-size:12px;color:var(--muted);margin:0 0 12px}}
.codecheck-summary{{font-size:14px;font-weight:600;margin:0 0 12px}}
.steps-grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}}
.step-item{{display:flex;gap:12px;align-items:flex-start;padding:16px;border-radius:14px;border:1px solid var(--border);background:var(--bg)}}
.step-num{{font-family:monospace;font-weight:700;color:var(--accent);font-size:15px}}
.lightbox{{display:none;position:fixed;inset:0;z-index:100;background:rgba(0,0,0,.85);align-items:center;justify-content:center;padding:24px;cursor:zoom-out}}
.lightbox.open{{display:flex}}
.lightbox img{{max-width:95vw;max-height:92vh;border-radius:8px}}
@media(max-width:860px){{.cover-grid{{grid-template-columns:1fr}}.chapter{{padding:22px 18px}}}}
</style>
</head>
<body>
<header class="topbar">
  <div class="brand">{_esc(title)}</div>
  <nav class="nav-strip">{nav_links}</nav>
  <div class="mode-switch">
    <button class="mode-btn" data-set-mode="scroll">网页滚动</button>
    <button class="mode-btn" data-set-mode="slides">PPT 翻页</button>
  </div>
</header>
<main>{chapters_html}</main>
<div class="slide-controls">
  <button id="prevSlide">← 上一页</button>
  <span id="slideCounter">1 / {len(chapters)}</span>
  <button id="nextSlide">下一页 →</button>
</div>
<div class="lightbox" id="lightbox"><img id="lightboxImg" src="" alt="大图预览" /></div>
<script>
(() => {{
  const root = document.documentElement;
  const chapters = Array.from(document.querySelectorAll('.chapter'));
  const navPills = Array.from(document.querySelectorAll('.nav-pill'));
  const modeBtns = Array.from(document.querySelectorAll('.mode-btn'));
  const counter = document.getElementById('slideCounter');
  let cur = 0;

  function showSlide(i) {{
    cur = Math.max(0, Math.min(chapters.length - 1, i));
    chapters.forEach((el, idx) => el.classList.toggle('slide-active', idx === cur));
    navPills.forEach((el, idx) => el.classList.toggle('active', idx === cur));
    if (counter) counter.textContent = (cur + 1) + ' / ' + chapters.length;
  }}
  function setMode(m) {{
    root.setAttribute('data-mode', m);
    modeBtns.forEach((b) => b.classList.toggle('active', b.dataset.setMode === m));
    showSlide(cur);
  }}
  modeBtns.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.setMode)));
  navPills.forEach((b) => b.addEventListener('click', () => {{
    const idx = Number(b.dataset.jump || 0);
    showSlide(idx);
    if (root.getAttribute('data-mode') === 'scroll') chapters[idx]?.scrollIntoView({{ behavior: 'smooth', block: 'start' }});
  }}));
  document.getElementById('prevSlide')?.addEventListener('click', () => showSlide(cur - 1));
  document.getElementById('nextSlide')?.addEventListener('click', () => showSlide(cur + 1));
  window.addEventListener('keydown', (e) => {{
    if (root.getAttribute('data-mode') !== 'slides') return;
    if (e.key === 'ArrowRight' || e.key === ' ') {{ e.preventDefault(); showSlide(cur + 1); }}
    if (e.key === 'ArrowLeft') {{ e.preventDefault(); showSlide(cur - 1); }}
  }});
  setMode(root.getAttribute('data-mode') || 'scroll');

  // 灯箱查看大图
  const lb = document.getElementById('lightbox');
  const lbImg = document.getElementById('lightboxImg');
  document.querySelectorAll('img.zoomable').forEach((img) => img.addEventListener('click', () => {{
    lbImg.src = img.src;
    lb.classList.add('open');
  }}));
  lb?.addEventListener('click', () => lb.classList.remove('open'));

  // 离线零依赖 3D 体块交互视口
  const MODEL = {model_json_safe};
  const cv = document.getElementById('da3dCanvas');
  if (MODEL && cv) {{
    const ctx = cv.getContext('2d');
    let yaw = -0.68, pitch = 0.52, zoom = 1.0, filterFloor = 'all', drag = null;
    const allPts = [];
    MODEL.floors.forEach((f) => f.walls.forEach(([x0,y0,x1,y1,h]) => {{
      allPts.push([x0,y0,f.z0],[x1,y1,f.z0+h]);
    }}));
    const xs = allPts.map(p => p[0]), ys = allPts.map(p => p[1]), zs = allPts.map(p => p[2]);
    const cx = xs.length ? (Math.min(...xs)+Math.max(...xs))/2 : 0;
    const cy = ys.length ? (Math.min(...ys)+Math.max(...ys))/2 : 0;
    const cz = zs.length ? (Math.min(...zs)+Math.max(...zs))/2 : 1400;
    const span = Math.max(2000, (xs.length ? Math.max(...xs)-Math.min(...xs) : 6000), (ys.length ? Math.max(...ys)-Math.min(...ys) : 6000));

    function proj(x, y, z) {{
      const dx = x - cx, dy = y - cy, dz = z - cz;
      const cyw = Math.cos(yaw), syw = Math.sin(yaw);
      const rx = dx * cyw - dy * syw;
      const ry = dx * syw + dy * cyw;
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      const py = ry * sp - dz * cp;
      const pz = ry * cp + dz * sp;
      const s = (Math.min(cv.width, cv.height) * 0.72 * zoom) / span;
      return [cv.width * 0.5 + rx * s, cv.height * 0.54 + py * s, pz];
    }}

    function render() {{
      ctx.clearRect(0, 0, cv.width, cv.height);
      const faces = [];
      MODEL.floors.forEach((f, fi) => {{
        if (filterFloor !== 'all' && String(f.level) !== String(filterFloor)) return;
        const hue = (212 + fi * 18) % 360;
        f.walls.forEach(([x0, y0, x1, y1, h]) => {{
          const p0 = proj(x0, y0, f.z0), p1 = proj(x1, y1, f.z0);
          const p2 = proj(x1, y1, f.z0 + h), p3 = proj(x0, y0, f.z0 + h);
          const depth = (p0[2] + p1[2] + p2[2] + p3[2]) * 0.25;
          faces.push({{ pts: [p0, p1, p2, p3], depth, hue }});
        }});
      }});
      faces.sort((a, b) => a.depth - b.depth);
      faces.forEach((fc) => {{
        ctx.beginPath();
        ctx.moveTo(fc.pts[0][0], fc.pts[0][1]);
        for (let i = 1; i < 4; i++) ctx.lineTo(fc.pts[i][0], fc.pts[i][1]);
        ctx.closePath();
        ctx.fillStyle = `hsla(${{fc.hue}}, 28%, 86%, 0.78)`;
        ctx.strokeStyle = `hsla(${{fc.hue}}, 38%, 42%, 0.9)`;
        ctx.lineWidth = 1.1;
        ctx.fill();
        ctx.stroke();
      }});
    }}
    cv.addEventListener('pointerdown', (e) => {{ drag = {{ x: e.clientX, y: e.clientY, yaw, pitch }}; }});
    window.addEventListener('pointermove', (e) => {{
      if (!drag) return;
      yaw = drag.yaw + (e.clientX - drag.x) * 0.008;
      pitch = Math.max(0.1, Math.min(1.45, drag.pitch + (e.clientY - drag.y) * 0.008));
      render();
    }});
    window.addEventListener('pointerup', () => {{ drag = null; }});
    cv.addEventListener('wheel', (e) => {{
      e.preventDefault();
      zoom = Math.max(0.45, Math.min(3.5, zoom * (e.deltaY > 0 ? 0.9 : 1.1)));
      render();
    }}, {{ passive: false }});
    document.querySelectorAll('.f-btn').forEach((btn) => btn.addEventListener('click', () => {{
      filterFloor = btn.dataset.floor;
      document.querySelectorAll('.f-btn').forEach((x) => x.classList.toggle('active', x === btn));
      render();
    }}));
    render();
  }}
}})();
</script>
</body>
</html>'''

    out_path = Path(out_override).resolve() if out_override else (base_dir / (Path(manifest.get("out") or "方案汇报.html").stem + ".html")).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(doc_html, encoding="utf-8")
    return {
        "path": str(out_path),
        "chapters": [cid for cid, _lbl, _h in chapters],
        "chapter_count": len(chapters),
        "embedded_images": len(renders) + int(bool(plan_img)) + int(bool(mood_img)),
        "has_3d_viewer": bool(model_payload),
        "bytes": len(doc_html.encode("utf-8")),
    }


def main():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass
    parser = argparse.ArgumentParser(description="生成单文件离线交互式设计方案汇报网页")
    parser.add_argument("--manifest", required=True, help="deck.json 清单路径")
    parser.add_argument("--out", help="输出 HTML 路径")
    parser.add_argument("--mode", choices=("scroll", "slides"), help="默认浏览模式")
    args = parser.parse_args()
    res = build_html(Path(args.manifest).resolve(), out_override=args.out, mode_override=args.mode)
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
