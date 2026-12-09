#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""黄金样例用：读输入 JSON，调用共享核心 geometry_lint_core.lint，输出结果 JSON。"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CORE_DIR = os.path.join(HERE, '..', '..', 'resources', 'skills', 'cad', 'scripts')
sys.path.insert(0, os.path.abspath(CORE_DIR))

from geometry_lint_core import lint  # noqa: E402


def main() -> int:
    with open(sys.argv[1], 'r', encoding='utf-8') as f:
        payload = json.load(f)
    result = lint(
        solid_objects=payload.get('solid_objects') or [],
        floors=payload.get('floors') or [],
        windows=payload.get('windows') or [],
        meshes=payload.get('meshes') or [],
        levels=payload.get('levels') or [],
    )
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
