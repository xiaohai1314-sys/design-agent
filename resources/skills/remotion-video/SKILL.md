---
name: remotion-video
description: 创建、预览、修改和导出 React 视频，包括动画、排版、字幕、地图及 MP4。
metadata:
  origin: ai-generated
---

# Remotion 官方完整资料与按需运行依赖

本入口是环境适配补充，不替代或概括官方技能。制作视频前必须读取完整官方入口及其路由指向的相关原文。

## 官方资料完整性

分享包的 `official/` 包含官方发布仓库固定提交 `30d4553ecd46fbc5212fd0ff006ae43af522158b` 的全部文件，保留目录结构、所有 SKILL.md 的 front matter（含 description）、正文、REFERENCE.md、代码示例、图像及其他附属文件。不得删减、翻译替换或以自写摘要代替这些资料。版本为 4.0.539；来源见 SOURCES.md，逐文件校验见 official-manifest.json。

首先读取 `official/skills/remotion-best-practices/SKILL.md`，随后根据官方路由读取与本次任务相关的完整文件。相对链接必须相对于各官方文件的位置解析。`official-entry.md` 只是总入口的原文冗余副本，不能替代完整目录。

如果当前安装来源尚未附带 official 目录，执行下述 docs 命令获取同一固定提交的完整资料，校验存档后读取返回的入口。这是缺失安装文件的修复路径，不是分享包的默认精简策略。正常分享必须包含完整 official 目录。

## 环境适配补充

- **宿主内置运行时**：`<PYTHON>` 优先使用 `<技能目录>/../../runtime/python/python.exe`，`<NODE>` 优先使用 `<技能目录>/../../runtime/node/node.exe`（若缺失则回退系统 `node`）；不要求用户另装全局 npm 包。脚本仅依赖 Python 标准库。
- npm 位于 Node.js 同目录下的 node_modules/npm/bin/npm-cli.js；缺失时明确报告。Node.js 版本条件为 ^20.19.0、^22.13.0 或 >=24。
- 仅实际创建、预览或导出项目时安装所需运行依赖；阅读文档不触发 npm 安装。缓存和项目写到本机下载区、工作区的任务子文件夹，不写技能目录。
- 下载前检查已有资源、网络和磁盘；安装建议至少预留 2 GB。渲染浏览器约 120 MB，下载前告知大小和绝对存放位置。基础视频可用 CPU，无需下载 AI 模型。
- 遵循官方完整制作流程。新项目可用 prepare 生成最小启动模板，此处仅替代官方脚手架的安装步骤；它不代替官方制作方法或完整创作过程。
- 修改已有项目先复制副本，用户明确要求原地操作除外。不得用模板覆盖用户项目；保留已有依赖版本和锁文件，使用其对应包管理器。
- 官方资料关于风格、字幕、动画、预览、渲染的正文不在此重复或压缩。平台路径、npm 调用等环境操作采用本补充；专业制作方法继续遵循原文。

## 按需初始化命令

以下占位符由助手替换为当前机器绝对路径；脚本路径相对于技能根目录。参数正确加引号。

```
<PYTHON> scripts/bootstrap.py docs --cache <下载区/Remotion缓存>
<PYTHON> scripts/bootstrap.py prepare --node <NODE> --project <新项目目录>
<PYTHON> scripts/bootstrap.py check --node <NODE> --project <项目目录>
<PYTHON> scripts/bootstrap.py preview --node <NODE> --project <项目目录> --background
<PYTHON> scripts/bootstrap.py render-check --node <NODE> --project <项目目录> --composition Starter --browser <本机浏览器路径>
```

prepare 首次安装基础依赖并生成 package-lock.json，后续同一模板项目按锁文件 npm ci。依赖完整且未变时直接使用，无须重复 prepare。scaffold 动作仅生成模板；已有项目不使用 prepare，按其锁文件安装。首次解析传递依赖由 registry 决定，锁文件生成后保留。首次安装异常（esbuild 退出码 3221225477、EPERM 清理失败等）见[初始化异常处理](INSTALL-TROUBLESHOOTING.md)。

## 浏览器与长任务

优先复用已经验证的浏览器及缓存；默认渲染可能自动下载 Chrome Headless Shell。已有 Chrome/Edge 时可显式传浏览器路径并以小样验证，不宣称任何版本均兼容。省略 --browser 使用 Remotion 默认策略。

Studio 后台运行，打开实际日志打印的 URL，不猜测端口。长任务保存日志并定期反馈，取消后核对关联进程，避免重复下载。仅停止本任务启动的进程。

render-check 输出带时间戳的 30 帧验收视频，不覆盖旧产物。完成后核验退出状态、文件编码、时长、尺寸和关键帧，区分已验证环境与未验证环境。

## 可选依赖

基础版本 Remotion 4.0.539、React/ReactDOM 19.2.3。依据官方原文和当前任务按需安装额外包，如 transitions、captions、google-fonts、shapes、three。同项目 remotion 与 @remotion/* 保持兼容且一致的版本，检查包是否存在以及 peerDependencies。出现 API 版本不一致时核查官方文档并协调升级，不静默混用。

地图凭据、付费服务、字体及素材由具体项目决定。分享包不包含凭据或用户素材。

## 分享

分享完整 ZIP，保留 official 全目录、所有补充说明和脚本。只排除 Node.js、node_modules、浏览器和平台编码二进制等运行依赖。接收方已有本助手的 Node.js；首次使用由助手按本文件下载依赖，缓存后复用。此包不是预装的离线运行环境。软件使用与分发遵循原始许可，不改变官方资料的授权。
