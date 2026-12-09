"""OOXML 包操作：跨平台、仅依赖标准库。

Windows 上没有 unzip / zip / rm / grep 时，用本脚本完成拆包、回包、
删除与文本检索。docx 技能内有一份相同实现。

用法：
    python scripts/office/zip_ops.py unpack deck.pptx unpacked/
    python scripts/office/zip_ops.py pack unpacked/ out.pptx
    python scripts/office/zip_ops.py rm "slide-*.jpg"
    python scripts/office/zip_ops.py list "slide-*.jpg"
    python scripts/office/zip_ops.py search "TODO|lorem" dump.md

解包时拒绝绝对路径与 `..` 越界条目，并跳过符号链接：外部文档不可信。
"""

import argparse
import glob
import re
import stat
import sys
import zipfile
from pathlib import Path


def _safe_members(zf: zipfile.ZipFile):
    for info in zf.infolist():
        name = info.filename.replace("\\", "/")
        parts = [p for p in name.split("/") if p not in ("", ".")]
        if not parts:
            continue
        if name.startswith("/") or re.match(r"^[A-Za-z]:", name) or ".." in parts:
            raise SystemExit(f"拒绝解包：非法路径 {info.filename}")
        mode = info.external_attr >> 16
        if stat.S_ISLNK(mode):
            continue
        if name.endswith("/"):
            yield info, None
        else:
            yield info, Path(*parts)


def cmd_unpack(archive: str, out_dir: str) -> None:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as zf:
        for info, rel in _safe_members(zf):
            if rel is None:
                (out / info.filename.rstrip("/")).mkdir(parents=True, exist_ok=True)
                continue
            dest = out / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, open(dest, "wb") as dst:
                while True:
                    chunk = src.read(1 << 20)
                    if not chunk:
                        break
                    dst.write(chunk)
    print(f"unpacked {archive} -> {out}")


def cmd_pack(src_dir: str, out_archive: str) -> None:
    src = Path(src_dir)
    if not src.is_dir():
        raise SystemExit(f"不是目录：{src}")
    out = Path(out_archive)
    out_resolved = out.resolve()
    if out.exists():
        out.unlink()
    files = sorted(
        p for p in src.rglob("*") if p.is_file() and p.resolve() != out_resolved
    )
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in files:
            zf.write(p, p.relative_to(src).as_posix())
    print(f"packed {len(files)} files -> {out}")


def cmd_rm(patterns: list[str]) -> None:
    removed = 0
    for pat in patterns:
        for name in sorted(glob.glob(pat, recursive=True)):
            p = Path(name)
            if p.is_file() or p.is_symlink():
                p.unlink()
                removed += 1
    print(f"removed {removed} file(s)")


def cmd_list(patterns: list[str]) -> None:
    for pat in patterns:
        for name in sorted(glob.glob(pat, recursive=True)):
            print(name)


def cmd_search(pattern: str, files: list[str]) -> None:
    rx = re.compile(pattern, re.IGNORECASE)
    hits = 0
    for name in files:
        try:
            text = Path(name).read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for lineno, line in enumerate(text.splitlines(), 1):
            if rx.search(line):
                print(f"{name}:{lineno}: {line.strip()[:300]}")
                hits += 1
    print(f"{hits} match(es)", file=sys.stderr)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="OOXML 包操作（跨平台）")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("unpack", help="解包 zip / OOXML 到目录")
    p.add_argument("archive")
    p.add_argument("out_dir")

    p = sub.add_parser("pack", help="把目录回包为 zip / OOXML")
    p.add_argument("src_dir")
    p.add_argument("out_archive")

    p = sub.add_parser("rm", help="删除匹配的文件")
    p.add_argument("patterns", nargs="+")

    p = sub.add_parser("list", help="列出匹配的文件")
    p.add_argument("patterns", nargs="+")

    p = sub.add_parser("search", help="在文本文件中按正则检索")
    p.add_argument("pattern")
    p.add_argument("files", nargs="+")

    args = parser.parse_args(argv)
    if args.cmd == "unpack":
        cmd_unpack(args.archive, args.out_dir)
    elif args.cmd == "pack":
        cmd_pack(args.src_dir, args.out_archive)
    elif args.cmd == "rm":
        cmd_rm(args.patterns)
    elif args.cmd == "list":
        cmd_list(args.patterns)
    elif args.cmd == "search":
        cmd_search(args.pattern, args.files)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
