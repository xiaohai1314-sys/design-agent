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
import json
import sys
from pathlib import Path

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


def _images(folder: Path) -> list[Path]:
    if not folder.is_dir():
        return []
    return [p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS]


def _glob_any(folder: Path, patterns: list[str]) -> list[Path]:
    hits: list[Path] = []
    seen: set[Path] = set()
    for pattern in patterns:
        for path in sorted(folder.glob(pattern)):
            if path.is_file() and path not in seen:
                seen.add(path)
                hits.append(path)
    return hits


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
    add(1, profile_path.is_file(), [profile_path] if profile_path.is_file() else [],
        '用 project_profile(action="get") 读取，缺项用 ask_user 问齐后 update 写回')

    # 2 平面数据
    plan_path = plan or (report_dir / 'plan.json')
    add(2, plan_path.is_file(), [plan_path] if plan_path.is_file() else [],
        '用 cad 技能 plan_extract.py 生成 plan.json，确认层高与门高')

    # 3 规范初查 / 综合审查
    codecheck_json = _glob_any(report_dir, ['*codecheck*.json', '*audit*.json'])
    codecheck_png = _glob_any(report_dir, ['*codecheck*.png'])
    add(3, bool(codecheck_json), codecheck_json + codecheck_png,
        '跑 plan_codecheck.py --plan <plan.json>（几何/多层再跑 plan_audit.py），不满足项用 retrieve_regulation_chunks 核对')

    # 4 工程量（报价可选）
    quantity_json = _glob_any(report_dir, ['quantity*.json', 'quote*.json'])
    quote_xlsx = _glob_any(report_dir, ['quote*.xlsx'])
    stage4_done = bool(quantity_json) and (not with_quote or bool(quote_xlsx))
    stage4_hint = (
        '工程量已出；要报价时加 --prices <单价表> 并输出 .xlsx'
        if quantity_json and with_quote and not quote_xlsx
        else '跑 plan_quantity.py --plan <plan.json> 出工程量；用户要报价时加 --prices <单价表> 并输出 .xlsx'
    )
    add(4, stage4_done, quantity_json + quote_xlsx, stage4_hint)

    # 5 风格意向
    moodboard = _glob_any(report_dir, ['moodboard.*', '*mood*.png', '*mood*.jpg'])
    add(5, bool(moodboard), moodboard,
        '按 image-prompt-rewrite 出情绪板，用 review_image 审查')

    # 6 效果图
    renders = _images(report_dir / 'renders')
    add(6, len(renders) > 0, renders,
        '选 3–5 个关键空间出效果图；有白模时用模型视图作底图 edit_image_with_ref')

    # 7 组装汇报
    deck = report_dir / 'deck.json'
    outputs = _glob_any(report_dir, ['*.pptx']) + _glob_any(report_dir, ['*.html'])
    add(7, deck.is_file() and bool(outputs), ([deck] if deck.is_file() else []) + outputs,
        '写 deck.json 后运行 build_deck.py 和/或 build_web_report.py，网页需过 validate_web_report.py')

    next_stage = next((s['stage'] for s in stages if not s['done']), None)
    return {
        'reportDir': str(report_dir),
        'stages': stages,
        'nextStage': next_stage,
        'nextHint': next((s['hint'] for s in stages if not s['done']), '七个阶段产物齐全，可以交付'),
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
