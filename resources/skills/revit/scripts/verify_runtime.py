#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""只读验证内置 RevitMCP stdio 服务。Add-In 由独立年份包安装，不随技能分发。"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path


sys.dont_write_bytecode = True

SKILL_DIR = Path(__file__).resolve().parents[1]
SERVER_DIR = SKILL_DIR / "server"
SUPPORTED_YEARS = (2023, 2024, 2025, 2026, 2027)
ADDIN_FILE_NAME = "mcp-servers-for-revit.addin"


def check_server() -> None:
    index_js = SERVER_DIR / "build" / "index.js"
    wasm = SERVER_DIR / "build" / "sql-wasm.wasm"
    package = SERVER_DIR / "package.json"
    missing = [str(p) for p in (index_js, wasm, package) if not p.is_file()]
    if missing:
        raise RuntimeError("MCP stdio server 资源缺失: " + ", ".join(missing))
    if index_js.stat().st_size == 0 or wasm.stat().st_size == 0:
        raise RuntimeError("MCP stdio server 文件大小为 0")


def installed_years() -> list[tuple[int, Path, bool]]:
    appdata = os.environ.get("APPDATA")
    result: list[tuple[int, Path, bool]] = []
    if not appdata:
        return result
    for year in SUPPORTED_YEARS:
        dest = Path(appdata) / "Autodesk" / "Revit" / "Addins" / str(year)
        addin = dest / ADDIN_FILE_NAME
        plugin = dest / "revit_mcp_plugin" / "RevitMCPPlugin.dll"
        result.append((year, dest, addin.is_file() and plugin.is_file()))
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="验证内置 RevitMCP stdio 服务")
    parser.add_argument("--require-installed", action="store_true", help="将未安装 Revit Add-In 视为错误")
    args = parser.parse_args()

    check_server()
    print(f"stdio server: {SERVER_DIR / 'build' / 'index.js'}")

    installed = [item for item in installed_years() if item[2]]
    if installed:
        print("已安装年份:")
        for year, dest, _ in installed:
            print(f"  {year}: {dest}")
    else:
        print("本机尚未安装 Revit MCP Add-In。请双击对应年份独立包中的安装脚本。")

    if args.require_installed and not installed:
        raise RuntimeError("未在 %APPDATA%\\Autodesk\\Revit\\Addins\\<year> 发现已安装插件")

    print("运行时检查通过。")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as ex:
        print(f"验证失败: {ex}", file=sys.stderr)
        raise SystemExit(1)
