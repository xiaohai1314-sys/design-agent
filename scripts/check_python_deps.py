#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""预检图纸/汇报脚本的 Python 依赖，缺依赖时一次性列出并给出安装命令。"""
from __future__ import annotations

import importlib.util
import sys

REQUIRED = [
    ("ezdxf", "ezdxf"),
    ("matplotlib", "matplotlib"),
    ("openpyxl", "openpyxl"),
    ("pptx", "python-pptx"),
    ("PIL", "Pillow"),
]


def main() -> int:
    missing = [package for module, package in REQUIRED if importlib.util.find_spec(module) is None]
    if not missing:
        print("Python 依赖预检通过：%s" % ", ".join(package for _, package in REQUIRED))
        return 0
    print(
        "缺少 Python 依赖：%s\n"
        "请使用随包 Python，或执行：\n"
        "  %s -m pip install -r scripts/requirements-test.txt"
        % (", ".join(missing), sys.executable),
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
