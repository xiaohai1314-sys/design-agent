---
name: arch-image-downloader
description: 当用户需要从建筑专业网站下载高清项目实景图、平立剖与分析图时使用本技能。支持 ArchDaily（archdaily.cn）、谷德设计网（gooood.cn）和有方空间（archiposition.com）三大建筑媒体平台；适用于用户给出建筑案例文章链接批量采图、或采集案例素材充实本地灵感库。不适用于非建筑网站通用抓取或 Pinterest / Instagram 等社交平台。
---

# 建筑案例高清图采集（ArchDaily / 谷德 / 有方）

通过内置 Python 脚本一键提取 ArchDaily、谷德（gooood）、有方（archiposition）文章中的高清原图，自动过滤网站 Logo / 二维码 / SVG 图标并跳过已下载文件，支持并发与断点续传。

## 快速用法

通过 `execute` 工具运行（脚本仅依赖内置 Python 已预装的 `requests` 和 `beautifulsoup4`，无需额外安装）：

```bash
python <技能目录>/scripts/download.py "<文章链接>" --output "<工作区>/references/<项目名>" --workers 3 --min-size 30
```

### 批量采图（多篇文章）

先用 `write_file` 写一个每行一个链接的文本文件（支持 `#` 注释和空行），再批量执行：

```bash
python <技能目录>/scripts/download.py --batch "<工作区>/urls.txt" --output "<工作区>/references/gallery" --workers 3 --min-size 30
```

输出目录下会为每篇文章建独立子目录（`序号_标题`），不同文章的同名图片不会互相覆盖或被跳过。

## 常用参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `url` | 必填（或用 `--batch`） | 单篇建筑项目文章 URL |
| `-o, --output` | `downloaded_images` | 保存目录（建议放到当前工作区 `references/` 或用户指定的灵感库子目录） |
| `-b, --batch` | — | 批量链接列表文件（每行一条） |
| `-w, --workers` | `1` | 并发下载线程数，建议 `2–4`，避免过高触发站点限流 |
| `-r, --retry` | `3` | 单图失败最大重试次数（指数退避） |
| `-s, --min-size` | `0` | 跳过小于 N KB 的小图（常用 `30` 过滤缩略杂图） |
| `--no-skip-existing` | 默认跳过已存在 | 强制覆盖已下载文件 |
| `--timeout` | `20` | 单次请求超时秒数 |

脚本自带三条硬边界，不需要你另外校验：文章链接只接受 archdaily.cn / gooood.cn / archiposition.com 三个站点；图片地址解析后落在回环或内网网段时直接丢弃；响应不是图片类型或超过 40 MB 时不会写入工作区。被拦下时脚本会打印原因，把原因转述给用户即可，不要改用别的办法绕过。

## 三大站点自动高清规则

- **ArchDaily (`archdaily.cn`)**：自动把 `/thumb_jpg/`、`/newsletter/` 升级为 `/large_jpg/` 原图，兼容 `data-src` 懒加载。
- **谷德 (`gooood.cn`)**：升级图片路径取原图，查询串原样保留（兼容带签名的 CDN 链接），兼容 `lazy-src` / `data-lazy`。
- **有方 (`archiposition.com`)**：自动携带文章 `Referer` 头避免 403 防盗链；查询串保留，避免截断签名参数。

## 与灵感库联动

- 下载完成后，可用 `read_file` 抽检代表图确认画质与内容，再按需用于设计参考、PPT 汇报或生图垫图。
- 若用户希望把采集到的案例图纳入本地灵感库长期检索，保存到用户配置的灵感库目录后，提醒用户在「设置 → 灵感库」点击「重建索引」即可进入 `search_inspiration` 检索。
