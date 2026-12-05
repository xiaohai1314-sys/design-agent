#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""摄影测量编排脚本（建模真实度第 5 项）：多角度照片 → COLMAP → 点云/网格。

用法：
    python3 colmap_pipeline.py --photos <照片目录> --workspace <工作目录>
    python3 colmap_pipeline.py --workspace <工作目录> --status     # 只看进度
    python3 colmap_pipeline.py --photos <目录> --workspace <目录> --dry-run

纪律（不许绕）：
- COLMAP 没装 → 打印安装指引并以退出码 2 停止，绝不假装跑过。
- 每步执行后校验预期产物文件存在才算完成；失败立刻停，报告失败步与
  stderr 摘要，退出码 1。断点续跑：产物已存在的步自动跳过。
- 点云/网格没有真实尺度：定标（量已知尺寸算比例）在宿主里做，见 SKILL.md。

步骤与产物（工作目录下）：
    1. feature_extractor   → database.db
    2. matcher             → database.db（匹配写入同一库）
    3. mapper              → sparse/0/cameras.bin 等
    4. image_undistorter   → dense/images + dense/sparse
    5. patch_match_stereo  → dense/stereo/depth_maps（需 GPU，--skip-dense 可跳）
    6. stereo_fusion       → dense/fused.ply
    7. mesher              → dense/meshed-poisson.ply 或 meshed-delaunay.ply
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys

IMAGE_EXTS = {'.jpg', '.jpeg', '.png', '.tif', '.tiff'}

INSTALL_GUIDANCE = """未检测到 COLMAP，本管线停止（不会假装能跑）。安装后重试：
- 官方发布页：https://colmap.github.io/ → Download（Windows 有免安装包，解压后把 colmap.bat 所在目录加 PATH，或设环境变量 COLMAP_PATH 指向可执行文件）
- macOS：brew install colmap
- Linux：sudo apt install colmap，或 conda install -c conda-forge colmap
- 稠密重建（patch_match_stereo）需要 NVIDIA GPU + CUDA；没有 GPU 时加 --skip-dense，只出稀疏点云（可定标参考，但不能融合出稠密点云）。
装好后验证：命令行执行 colmap help 能出帮助即为可用。"""


def find_colmap() -> str | None:
    env_path = os.environ.get('COLMAP_PATH')
    if env_path and os.path.isfile(env_path):
        return env_path
    return shutil.which('colmap') or shutil.which('colmap.bat')


def list_photos(photo_dir: str) -> list[str]:
    if not os.path.isdir(photo_dir):
        return []
    return sorted(
        f for f in os.listdir(photo_dir)
        if os.path.splitext(f)[1].lower() in IMAGE_EXTS
        and os.path.isfile(os.path.join(photo_dir, f))
    )


def scale_factor(known_mm: float, measured_units: float) -> float | None:
    """定标：点云里量到的某特征长度（任意单位）→ 真实毫米的比例因子。"""
    if measured_units <= 0 or known_mm <= 0:
        return None
    return known_mm / measured_units


def build_step_commands(colmap: str, photo_dir: str, ws: str,
                        matcher: str = 'exhaustive', skip_dense: bool = False,
                        mesher: str = 'poisson') -> list[dict]:
    """按顺序生成各步命令与预期产物（纯函数，可单测）。"""
    db = os.path.join(ws, 'database.db')
    sparse = os.path.join(ws, 'sparse')
    dense = os.path.join(ws, 'dense')
    steps = [
        {'name': 'feature_extractor',
         'argv': [colmap, 'feature_extractor', '--database_path', db,
                  '--image_path', photo_dir],
         'artifact': db},
        {'name': f'{matcher}_matcher',
         'argv': [colmap, f'{matcher}_matcher', '--database_path', db],
         'artifact': db},
        {'name': 'mapper',
         'argv': [colmap, 'mapper', '--database_path', db,
                  '--image_path', photo_dir, '--output_path', sparse],
         'artifact': os.path.join(sparse, '0')},
        {'name': 'image_undistorter',
         'argv': [colmap, 'image_undistorter', '--image_path', photo_dir,
                  '--input_path', os.path.join(sparse, '0'),
                  '--output_path', dense, '--output_type', 'COLMAP'],
         'artifact': os.path.join(dense, 'images')},
    ]
    if not skip_dense:
        steps += [
            {'name': 'patch_match_stereo',
             'argv': [colmap, 'patch_match_stereo', '--workspace_path', dense],
             'artifact': os.path.join(dense, 'stereo', 'depth_maps')},
            {'name': 'stereo_fusion',
             'argv': [colmap, 'stereo_fusion', '--workspace_path', dense,
                      '--output_path', os.path.join(dense, 'fused.ply')],
             'artifact': os.path.join(dense, 'fused.ply')},
            {'name': f'{mesher}_mesher',
             'argv': [colmap, f'{mesher}_mesher', '--input_path', os.path.join(dense, 'fused.ply'),
                      '--output_path', os.path.join(dense, f'meshed-{mesher}.ply')],
             'artifact': os.path.join(dense, f'meshed-{mesher}.ply')},
        ]
    return steps


def pipeline_status(ws: str, **kwargs) -> list[dict]:
    """每步产物是否已在盘上（断点续跑/进度查询用，不需要 COLMAP 在场）。"""
    steps = build_step_commands('colmap', kwargs.get('photo_dir', ''), ws,
                                  matcher=kwargs.get('matcher', 'exhaustive'),
                                  skip_dense=kwargs.get('skip_dense', False),
                                  mesher=kwargs.get('mesher', 'poisson'))
    return [{'step': s['name'], 'done': os.path.exists(s['artifact']),
             'artifact': s['artifact']} for s in steps]


def run_pipeline(photo_dir: str, ws: str, matcher: str, skip_dense: bool,
                 mesher: str, dry_run: bool = False) -> int:
    photos = list_photos(photo_dir)
    if len(photos) < 5:
        print(f'照片不足：{photo_dir} 里只找到 {len(photos)} 张图片（至少 5 张，'
              f'可靠重建建议 20 张以上且相邻照片重叠 60% 以上）。停止。')
        return 1
    colmap = find_colmap()
    if not colmap:
        print(INSTALL_GUIDANCE)
        return 2
    os.makedirs(os.path.join(ws, 'sparse'), exist_ok=True)
    steps = build_step_commands(colmap, photo_dir, ws, matcher, skip_dense, mesher)
    # 断点续跑按每步的完成标记判定（.steps/<name>.done）：feature_extractor 与
    # matcher 共用 database.db，单看产物分不清谁完成了，标记才准。
    marker_dir = os.path.join(ws, '.steps')
    os.makedirs(marker_dir, exist_ok=True)
    report = {'workspace': ws, 'photos': len(photos), 'steps': []}
    for step in steps:
        marker = os.path.join(marker_dir, f"{step['name']}.done")
        if os.path.exists(marker) and not dry_run:
            report['steps'].append({'step': step['name'], 'status': 'skipped-done'})
            print(f"[跳过] {step['name']}（完成标记已存在）")
            continue
        print(f"[执行] {step['name']}: {' '.join(step['argv'])}")
        if dry_run:
            report['steps'].append({'step': step['name'], 'status': 'dry-run'})
            continue
        proc = subprocess.run(step['argv'], capture_output=True, text=True)
        if proc.returncode != 0 or not os.path.exists(step['artifact']):
            tail = (proc.stderr or proc.stdout or '')[-500:]
            report['steps'].append({'step': step['name'], 'status': 'failed',
                                     'returncode': proc.returncode, 'stderr_tail': tail})
            print(json.dumps(report, ensure_ascii=False, indent=2))
            print(f"失败于 {step['name']}（退出码 {proc.returncode}），产物校验："
                  f"{'有' if os.path.exists(step['artifact']) else '无'}。stderr 摘要：{tail}")
            return 1
        with open(marker, 'w', encoding='utf-8') as fh:
            fh.write(step['artifact'])
        report['steps'].append({'step': step['name'], 'status': 'done'})
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if not dry_run:
        print('管线完成。下一步：把点云/网格导入宿主做规整化——先按已知尺寸定标'
              '（scale_factor = 已知毫米 ÷ 点云里量到的对应长度），再按点云重建'
              '主体，最后跑尺寸断言验收。细则见 SKILL.md。')
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='COLMAP 摄影测量编排')
    parser.add_argument('--photos', default='', help='照片目录')
    parser.add_argument('--workspace', required=True, help='工作目录（产物落盘处）')
    parser.add_argument('--matcher', default='exhaustive',
                        choices=['exhaustive', 'sequential', 'spatial'],
                        help='照片多且有序时 sequential 更快（默认 exhaustive）')
    parser.add_argument('--mesher', default='poisson', choices=['poisson', 'delaunay'])
    parser.add_argument('--skip-dense', action='store_true', help='只做稀疏重建（无 GPU 时）')
    parser.add_argument('--dry-run', action='store_true', help='只打印命令不执行')
    parser.add_argument('--status', action='store_true', help='只报告每步产物是否已存在')
    args = parser.parse_args(argv)

    if args.status:
        print(json.dumps(pipeline_status(args.workspace, photo_dir=args.photos,
                                         matcher=args.matcher, skip_dense=args.skip_dense,
                                         mesher=args.mesher),
                         ensure_ascii=False, indent=2))
        return 0
    if not args.photos:
        print('缺 --photos 照片目录')
        return 1
    return run_pipeline(args.photos, args.workspace, args.matcher,
                        args.skip_dense, args.mesher, args.dry_run)


if __name__ == '__main__':
    sys.exit(main())
