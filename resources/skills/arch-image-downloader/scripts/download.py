#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""建筑案例图采集：ArchDaily / 谷德 / 有方。

给一篇建筑案例文章的链接，把正文里的高清项目图抓下来。

安全边界（脚本自己守，不依赖调用方）：
- 文章链接只接受这三个站点的域名，其余一律拒绝；
- 图片地址必须是 http/https，且域名解析后不能落在回环、内网、链路本地或保留网段上，
  避免页面把请求引到本机服务；
- 响应必须是图片类型，且不超过 40 MB，避免把错误页或超大文件写进工作区。

用法：
    python download.py <文章链接> [-o 输出目录] [-w 并发数] [-s 最小体积KB]
    python download.py --batch urls.txt [-o 输出目录]
"""
from __future__ import annotations

import argparse
import ipaddress
import re
import socket
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urljoin, urlparse

import requests
from bs4 import BeautifulSoup

MAX_BYTES = 40 * 1024 * 1024
# 重定向最多跟 3 跳；每一跳都必须重新通过公网校验（防被引到本机/内网/云元数据地址）
MAX_REDIRECTS = 3
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
LAZY_ATTRS = ("data-src", "data-original", "data-lazy", "lazy-src", "data-url")
SKIP_TOKENS = ("logo", "qrcode", "avatar", "icon", ".svg", "placeholder", "no-image", "no-result")
IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp")


# ---------------------------------------------------------------- 站点规则


@dataclass(frozen=True)
class SiteRule:
    """一个站点的取图规则。"""

    key: str
    hosts: tuple[str, ...]
    # 把缩略图地址换成原图地址；不认识的地址原样返回
    upgrades: tuple[tuple[str, str], ...] = ()

    def accepts(self, host: str) -> bool:
        host = host.lower().split(":")[0]
        return any(host == h or host.endswith("." + h) for h in self.hosts)

    def upgrade(self, url: str) -> str:
        for old, new in self.upgrades:
            if old in url:
                return url.replace(old, new)
        return url


SITE_RULES = (
    SiteRule(
        key="archdaily",
        hosts=("archdaily.cn",),
        upgrades=(("/thumb_jpg/", "/large_jpg/"), ("/newsletter/", "/large_jpg/")),
    ),
    SiteRule(key="gooood", hosts=("gooood.cn",)),
    SiteRule(key="archiposition", hosts=("archiposition.com",)),
)

SUPPORTED = "、".join(rule.key for rule in SITE_RULES)


def find_rule(host: str) -> SiteRule | None:
    for rule in SITE_RULES:
        if rule.accepts(host):
            return rule
    return None


def upgrade_image_url(rule: SiteRule, url: str) -> str:
    """只升级路径段、保留查询串：带签名的 CDN 地址丢掉 ?token=... 会直接 403。"""
    parsed = urlparse(url)
    upgraded = rule.upgrade(parsed.path)
    if upgraded == parsed.path:
        return url
    return parsed._replace(path=upgraded).geturl()


# ---------------------------------------------------------------- 地址安全检查

_dns_cache: dict[str, bool] = {}
_dns_lock = threading.Lock()


def is_public_host(host: str) -> bool:
    """域名解析后全部落在公网地址上才放行（拦回环、内网、链路本地、保留段）。"""
    if not host:
        return False
    with _dns_lock:
        cached = _dns_cache.get(host)
    if cached is not None:
        return cached
    try:
        infos = socket.getaddrinfo(host, None)
    except (socket.gaierror, UnicodeError):
        return False
    ok = True
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0])
        except ValueError:
            ok = False
            break
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            ok = False
            break
    with _dns_lock:
        _dns_cache[host] = ok
    return ok


def is_fetchable(url: str) -> bool:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        return False
    return is_public_host(parsed.netloc.split(":")[0])


# ---------------------------------------------------------------- 文件名


def safe_filename(index: int, url: str, limit: int = 80) -> str:
    """序号打头保证顺序稳定，断点续传才认得出已下过的文件。"""
    tail = urlparse(url).path.rsplit("/", 1)[-1]
    stem, dot, ext = tail.rpartition(".")
    if not dot or len(ext) > 5:
        stem, ext = tail, "jpg"
    stem = re.sub(r"[^0-9A-Za-z一-鿿_-]+", "_", stem).strip("_")[:limit]
    ext = re.sub(r"[^0-9A-Za-z]+", "", ext).lower() or "jpg"
    return f"{index:03d}_{stem or 'image'}.{ext}"


# ---------------------------------------------------------------- 抓取


def _get(session: requests.Session, url: str, referer: str, timeout: int) -> requests.Response | None:
    """手动跟跳转：每一跳都重新做公网校验，避免被 30x 引到本机、内网或云元数据地址。"""
    target = url
    headers = {"User-Agent": USER_AGENT}
    if referer:
        headers["Referer"] = referer
    for _ in range(MAX_REDIRECTS + 1):
        if not is_fetchable(target):
            return None
        try:
            resp = session.get(
                target,
                headers=headers,
                timeout=timeout,
                stream=True,
                allow_redirects=False,
            )
        except requests.RequestException:
            return None
        if resp.is_redirect:
            location = (resp.headers.get("Location") or "").strip()
            resp.close()
            if not location:
                return None
            target = urljoin(target, location)
            continue
        return resp
    return None


def collect_image_urls(session: requests.Session, article_url: str, rule: SiteRule, timeout: int) -> list[str]:
    resp = _get(session, article_url, article_url, timeout)
    if resp is None:
        raise RuntimeError("文章页面打不开")
    try:
        html = resp.text
    finally:
        resp.close()

    soup = BeautifulSoup(html, "html.parser")
    seen: set[str] = set()
    urls: list[str] = []
    for img in soup.find_all("img"):
        raw = next((img.get(a) for a in LAZY_ATTRS if img.get(a)), None) or img.get("src")
        if not raw:
            continue
        absolute = urljoin(article_url, raw.strip())
        if any(token in absolute.lower() for token in SKIP_TOKENS):
            continue
        cleaned = upgrade_image_url(rule, absolute)
        if cleaned in seen or not is_fetchable(cleaned):
            continue
        seen.add(cleaned)
        urls.append(cleaned)
    return urls


def _looks_like_image(resp: requests.Response, url: str) -> bool:
    ctype = (resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()
    if ctype.startswith("image/"):
        return True
    # 有些站点给图片发 application/octet-stream，靠扩展名兜底
    return ctype in ("", "application/octet-stream") and urlparse(url).path.lower().endswith(IMAGE_EXTS)


def _read_capped(resp: requests.Response) -> bytes | None:
    chunks: list[bytes] = []
    total = 0
    for chunk in resp.iter_content(65536):
        if not chunk:
            continue
        total += len(chunk)
        if total > MAX_BYTES:
            return None
        chunks.append(chunk)
    return b"".join(chunks)


@dataclass
class Stats:
    found: int = 0
    saved: int = 0
    skipped: int = 0
    failed: int = 0
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def bump(self, name: str) -> None:
        with self._lock:
            setattr(self, name, getattr(self, name) + 1)


def _grab(
    session: requests.Session,
    index: int,
    url: str,
    referer: str,
    out_dir: Path,
    timeout: int,
    retries: int,
    min_kb: int,
    skip_existing: bool,
    stats: Stats,
) -> None:
    dest = out_dir / safe_filename(index, url)
    if skip_existing and dest.exists() and dest.stat().st_size > 0:
        stats.bump("skipped")
        print(f"  [{index:>3}] 已存在，跳过：{dest.name}")
        return

    body = None
    for attempt in range(1, retries + 1):
        resp = _get(session, url, referer, timeout)
        if resp is not None:
            try:
                if resp.status_code == 200 and _looks_like_image(resp, url):
                    body = _read_capped(resp)
            finally:
                resp.close()
            if body:
                break
        if attempt < retries:
            time.sleep(2 ** (attempt - 1))

    if not body:
        stats.bump("failed")
        print(f"  [{index:>3}] 失败：{url}")
        return
    if min_kb > 0 and len(body) < min_kb * 1024:
        stats.bump("skipped")
        print(f"  [{index:>3}] 小于 {min_kb}KB，跳过：{dest.name}")
        return

    dest.write_bytes(body)
    stats.bump("saved")
    print(f"  [{index:>3}] 已保存：{dest.name}（{len(body) / 1024:.0f} KB）")


def run_article(
    session: requests.Session,
    article_url: str,
    out_dir: Path,
    workers: int,
    retries: int,
    min_kb: int,
    skip_existing: bool,
    timeout: int,
) -> Stats:
    stats = Stats()
    parsed = urlparse(article_url)
    rule = find_rule(parsed.netloc)
    if rule is None:
        print(f"  跳过：{article_url} 不在支持范围内（只支持 {SUPPORTED}）")
        return stats

    print(f"\n文章：{article_url}")
    try:
        urls = collect_image_urls(session, article_url, rule, timeout)
    except Exception as exc:  # 单篇失败不影响批量里其他文章
        print(f"  页面读取失败：{exc}")
        return stats

    stats.found = len(urls)
    print(f"  识别到 {len(urls)} 张候选图片")

    out_dir.mkdir(parents=True, exist_ok=True)
    jobs = list(enumerate(urls, start=1))
    if workers <= 1:
        for index, url in jobs:
            _grab(session, index, url, article_url, out_dir, timeout, retries, min_kb, skip_existing, stats)
    else:
        with ThreadPoolExecutor(max_workers=min(workers, 8)) as pool:
            for future in [
                pool.submit(
                    _grab, session, i, u, article_url, out_dir, timeout, retries, min_kb, skip_existing, stats
                )
                for i, u in jobs
            ]:
                future.result()
    return stats


# ---------------------------------------------------------------- 入口


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="从 ArchDaily / 谷德 / 有方 文章采集高清案例图")
    parser.add_argument("url", nargs="?", help="文章链接")
    parser.add_argument("-o", "--output", default="downloaded_images", help="保存目录")
    parser.add_argument("-b", "--batch", help="每行一个链接的文本文件（# 开头为注释）")
    parser.add_argument("-w", "--workers", type=int, default=1, help="并发数，建议 2-4")
    parser.add_argument("-r", "--retry", type=int, default=3, help="单图重试次数")
    parser.add_argument("-s", "--min-size", type=int, default=0, help="跳过小于 N KB 的图")
    parser.add_argument("--no-skip-existing", action="store_true", help="已存在的文件也重新下载")
    parser.add_argument("--timeout", type=int, default=20, help="单次请求超时秒数")
    return parser


def _read_batch(path: Path) -> list[str]:
    lines = path.read_text(encoding="utf-8").splitlines()
    return [ln.strip() for ln in lines if ln.strip() and not ln.strip().startswith("#")]


def article_dir_name(index: int, url: str, limit: int = 60) -> str:
    """批量模式给每篇文章一个独立子目录：不同文章的同名图不再互相顶掉或被误跳过。"""
    parsed = urlparse(url)
    stem = parsed.path.rstrip("/").rsplit("/", 1)[-1] or parsed.netloc
    stem = re.sub(r"[^0-9A-Za-z一-鿿_-]+", "_", stem).strip("_")[:limit]
    return f"{index:03d}_{stem or 'article'}"


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass

    args = build_parser().parse_args()
    if not args.url and not args.batch:
        print("请提供文章链接，或用 --batch 指定链接列表文件", file=sys.stderr)
        return 2

    if args.batch:
        batch_path = Path(args.batch)
        if not batch_path.exists():
            print(f"找不到列表文件：{batch_path}", file=sys.stderr)
            return 2
        targets = _read_batch(batch_path)
    else:
        targets = [args.url]

    out_dir = Path(args.output)
    session = requests.Session()
    total = Stats()
    try:
        for i, url in enumerate(targets, start=1):
            print(f"[{i}/{len(targets)}]", end="")
            # 批量模式按文章分目录：所有文章共用 index 序号，同目录会互相覆盖/误跳过
            article_out = out_dir / article_dir_name(i, url) if args.batch else out_dir
            got = run_article(
                session, url, article_out, args.workers, args.retry,
                args.min_size, not args.no_skip_existing, args.timeout,
            )
            total.found += got.found
            total.saved += got.saved
            total.skipped += got.skipped
            total.failed += got.failed
    finally:
        session.close()

    print(
        f"\n完成：候选 {total.found}，保存 {total.saved}，"
        f"跳过 {total.skipped}，失败 {total.failed}\n输出目录：{out_dir.resolve()}"
    )
    return 0 if total.failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
