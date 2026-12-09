# design-agent

空间设计智能体桌面工作台：面向建筑、室内、景观设计师的 Windows 桌面应用。智能体运行在独立进程中，通过 MCP 连接本机的 SketchUp、Blender、3ds Max、Rhino、AutoCAD 等设计软件，并内置 CAD 图纸解析、规范检索、出图提示词改写、汇报文档（PPT / Word / Excel / PDF）等技能。

> 本项目为**个人自用**，不对外分发。知末 1.2.3 对标结论见 [`docs/知末对标结论.md`](docs/知末对标结论.md)。

## 功能概览

- **设计软件连接器**：SketchUp、Blender、3ds Max、Rhino、Revit（2023–2027）、Photoshop、Illustrator（需 Illustrator CC 2024+）、InDesign（需 InDesign CC 2022+）、multicad（AutoCAD / 中望 / 浩辰 / BricsCAD）、computer-use，默认关闭、按需启用。
- **技能**：`resources/skills/` 下每个子目录一个技能（`SKILL.md` + 脚本），智能体按需读取。
- **规范库**：本地规范目录 + SQLite 全文索引，完全离线；语料支持 `.json` / `.pdf` / `.md` / `.txt` / `.docx` / `.html` / `.htm`，其中 `.docx` 的表格按「表头：值」展开成文本、HTML 保留段落与表格行，限值表也能被检索（旧版 `.doc` 需先另存为 `.docx`）。**扫描件不在应用内 OCR**：请先用 ABBYY 等工具转成带文本层的可搜索 PDF 再入库，索引报告会标出哪些页没有文本层。检索结果可点开「查看原文」，按 cite 定位条文并显示同标准的前后条文；阅读器里的「新旧对照」会按替代标准定位继任条文，并排展示两边限值。可选启用本地中文语义模型（约 24MB，按需下载），检索升级为 BM25 + 向量 RRF 混合召回；未启用时保持纯 BM25。可选在线语料更新（https 清单 + sha256 校验，只手动检查），格式见下文「规范库语料在线更新」。
- **平面转模型**：`cad/scripts/plan_extract.py` 把任意 DWG / DXF 户型平面转成结构化的 `plan.json`（墙体、门窗洞口、柱、房间与面积），`sketchup/scripts/plan_builder.rb` 按它生成白模（墙、门窗构件、柱、地面、顶棚；楼梯间按通高洞口处理），`cad/scripts/plan_verify.py` 把模型实测尺寸与 plan.json 逐项核对。同一份 `plan.json` 也能直接驱动 Revit（`revit/scripts/plan_to_revit.py` 生成建模指令清单）和 Blender / Rhino（`blender/scripts/plan_to_blender.py`、`rhino/scripts/plan_to_rhino.py` 按层建白模），不需要在软件之间转格式。施工图里常并排画着各层平面、剖面、立面，先 `--list-plans` 列出图幅（编号、图名、尺寸、框内图层），再用 `--frame N` 选一个提取；天正把几十个图幅平铺在同一张图纸边框里的出图方式按图名分幅，检测到多个图幅却没指定时会拒绝提取并给出清单。整栋楼用 `cad/scripts/plan_building.py` 把各层合并成 `building.json`（`--auto` 按图名认层号，或 `--level 1=frame-5` 指定），建模时按层堆叠、核对时按层号逐层比。门窗宽度以图上编号为准（门窗块通常比洞口画小一圈，实测与编号差 5% 以内时改用编号的名义值）；房间优先用图上的闭合轮廓线，没有时从房间名出发泛洪取被墙围住的那一片，L 形和走廊都能算对，泛洪没围住的退回矩形并标为低置信度（需人工核对）；房间合计占外包面积不到一半时直接报警，提示房间没识别全、不要直接用于算量。上面四步都封装成了智能体可直接调用的工具（`plan_extract` / `plan_building` / `plan_check` / `plan_quantity` / `plan_furnish`），参数类型化、路径限定在工作区内、直接返回 JSON 摘要。
- **规范初查与工程量**：`cad/scripts/plan_codecheck.py` 按 plan.json 检查房间面积、门洞、层高净高、窗台防护、采光（按 GB 55038-2025《住宅项目规范》，只作初查），输出问题清单和标注图；规则文件用 `building_types` 声明适用范围，图上的建筑类型不在范围内时不做判定（拿住宅限值去判教室、病房，报出来的「不满足」全是误报），房间没识别全时同样不做判定；`cad/scripts/plan_quantity.py` 计算地面 / 墙面 / 顶棚 / 防水 / 踢脚线工程量和门窗表，套用单价表生成带公式的 Excel 报价单（示例单价表见 `resources/presets/price-table.sample.json`）。
- **家具布置校验**：`cad/scripts/plan_furnish.py` 拿 plan.json 和一版家具清单，直接算出穿墙、出房间、家具重叠、挡门、无效缝隙（离墙 500mm 以内又贴不上，既卡不进也走不过去），输出 DXF（墙 / 房间 / 家具 / 问题标注四个图层）、问题清单和标注图。家具是已知坐标、墙和洞口也在 plan.json 里，所以是算出来的而不是看图比对。只校验和出图，不生成布置方案；挡门核的是洞口前 门宽×门宽 的通行区，plan.json 没有铰接侧，画不出真实开启弧。
- **方案汇报包**：`report-pack` 技能把资料确认、平面数据、规范初查、工程量、情绪板、效果图、PPT 组装串成带检查点的流程，报价是可选步骤；`report-pack/scripts/build_deck.py` 按清单生成汇报 PPT。卡片「全套方案交付」先用 `pipeline_status.py` 查出断点，再从该阶段往下推进，一条流水线出到 PPT 或单文件网页，中途重启不用重做已完成的阶段。
- **效果图审查**：`review_image` 工具用视觉模型对照出图要求和项目档案检查效果图，不通过时给出改提示词的建议并重出。视觉模型可在「设置 → 视觉模型（审图）」里单独配置——生图渠道只出不看，主对话模型也常是纯文本的（如 DeepSeek），两者都不能替代审图；主模型本身看不了图时，`read_file` 读到的图片（参考图、现场照片、CAD 渲染结果、SketchUp 截图）也会先交给这个视觉模型转述成文字再返回。没配独立视觉模型时，只有主模型本身支持看图（Claude / GPT-4o / Gemini / Qwen-VL 等）才会启用该工具。
- **结构锁定出图**：白模或 CAD 线稿先用 Blender 的 `render_conditions.py` 出线稿图与深度图，再交给 `render_with_structure` 按「结构基准 → 深度 → 材质参考」的顺序多参考图出效果图；出图后自动比边缘算 IoU，低于阈值会追加结构约束自动重试一次，仍不达标才标记为结构漂移。生图渠道支持三类协议：OpenAI 兼容层（`/images/generations|edits`、`/chat/completions`）、火山方舟 Doubao Seedream（最多 10 张参考图）、本地 ComfyUI ControlNet（模型与 workflow 自备，不随包分发）。
- **项目档案**：每个项目一份 `project.json`（面积、层高、房间、风格、主材、预算、硬约束、否决项、已确认决策），由 `project_profile` 工具维护，建模、出图、汇报都以它为准。
- **确定性预设**：`resources/presets/`，如客厅 SketchUp 参数化工程包、CAD 户型种子图包。
- **长任务机制**：断点续跑、审批挂起（可跨重启）、上下文自动压缩、超长输出转存、子智能体。
- **工作台**：CAD、三维模型、PDF、Office 文件预览，改图前后对比；PPT 工作台支持缩略图导航、`.potx` 模板（可另存为 `.pptx`）、原生图表与 SmartArt、渐变/图片填充还原，以及双击改字、属性栏（字号/加粗/颜色/对齐）、拖动缩放、置顶置底、插入文本框与图片、改背景、删除页，所有编辑直接写回 PPTX 并可撤销。
- **AI 画布与工具箱**：全屏画布支持图片 / 文件 / 备注节点、连线、分组、对齐、撤销重做、画布内 AI 创作与高清导出，任务画布与全局画布分别落盘；侧栏「更多」里另有 56 张按场景分类的工具箱卡片，每张绑定对应技能和表单。
- **全局取色器**：默认 `Alt+F2` 在系统任意位置取色，可在「设置 → 桌面」关闭，或查看快捷键是否注册成功。

## 目录结构

```
src/
  main/       主进程：窗口、IPC（含路径授权校验）、本地存储、MCP 管理、预览转换
  preload/    contextBridge 暴露的 window.designAgent 接口
  runtime/    智能体进程：主循环、工具、断点与压缩、子智能体、MCP 桥接
  renderer/   界面（React 19 + Zustand + Tailwind 4）
  shared/     IPC 协议类型、路径安全工具、PPT 解析等
resources/
  skills/     技能
  presets/    预设工程包
  mcp/        各连接器的配置与依赖
  regulations/ 示例规范库
  runtime/    内置运行时（Python、reg-indexer.exe、design_native.dll 等，未纳入 Git）
scripts/      verify-runtime.ts（端到端测试）、check-resources.mjs、mock-mcp-server.mjs
tools/        RegIndexerCs（C# 规范索引器）、native-core（C++ 原生库）
```

## 环境要求

- Windows 10 / 11 x64
- Node.js 22 及以上、npm
- 可选：Python 3.10+（未放置内置 Python 时，CAD 解析等技能会使用系统 Python）
- 可选：LibreOffice（部分文档技能用于格式转换与渲染）
- 可选：.NET SDK 10 与 MinGW（g++），从源码编译 `reg-indexer.exe` / `design_native.dll` 时需要
- 使用对应连接器时，需要本机已安装相应设计软件及其插件（见下文）

## 快速开始

```bash
npm install
npm run fetch:resources   # 首次或换机器时：拉取内置运行资源（见「运行资源」）
npm run check:resources   # 检查内置运行资源是否齐全（缺失时会列出受影响的功能）
npm run dev               # 开发模式
```

首次启动后，在左下角「设置 → 模型与 API」中添加模型配置（支持 OpenAI 兼容与 Anthropic 协议）。也可以通过环境变量预置：`DEEPSEEK_API_KEY`、`DASHSCOPE_API_KEY`、`OPENAI_API_KEY`（配合 `OPENAI_BASE_URL`）、`ANTHROPIC_API_KEY`（配合 `ANTHROPIC_BASE_URL`），生图渠道可用 `IMAGE_GEN_API_KEY`。

API Key 保存在用户数据目录的 `model-settings.json` 中，系统支持时使用 Electron `safeStorage` 加密；界面只拿到脱敏后的值。

## 常用命令

| 命令 | 说明 |
|---|---|
| `npm run dev` | 开发模式启动 |
| `npm run build` | 构建到 `out/` |
| `npm run typecheck` | 主进程与界面两套 TypeScript 类型检查 |
| `npm run test:runtime` | 端到端测试（需先 `npm run build`，测试会启动 `out/main/runtime.js`） |
| `npm run test:unit` | 纯逻辑单元测试（vitest：PPT 写回与撤销、规范条文、结构评分、生图渠道协议） |
| `npm run test:fast` | 不依赖运行资源包的快速回归（单元 + 平面 + 建模板 + 技能热更新 + 资源清单） |
| `npm run test:plan` | 平面脚本基准测试（算量、规范初查、图纸提取的具体数值） |
| `npm run test:resources` | 资源包清单与写入回滚的测试 |
| `npm run check:resources` | 检查 `resources/` 下的内置运行资源 |
| `npm run verify:resources` | 按清单逐文件核对运行资源的 sha256 |
| `npm run pack:resources` | 把内置运行资源打成 `dist-resources/*.tar.gz` |
| `npm run fetch:resources` | 从 `resources-bundle.json` 配置的地址下载并解压运行资源 |
| `npm run build:runtime` | 从源码编译 `reg-indexer.exe` 与 `design_native.dll`（需要 .NET SDK 10 与 g++） |
| `npm run dist:win` | 构建并打包 Windows 安装包（输出到 `dist/`） |

### 持续集成

`.github/workflows/ci.yml` 在 push 到 `main` 和 PR 时跑：`typecheck` → `build` → `test:unit` → `test:plan` → `test:builder`（没装 Ruby 自动跳过）→ `test:skill-sync` → `test:resources`。全量端到端 `test:runtime` 依赖约 900 MB 运行资源，不在每次 push 跑，需要时在 Actions 页面手动触发（`workflow_dispatch`）。

测试分工：`verify-runtime.ts` 里的 `main()` 已拆成四个场景函数（主链路、重启压缩、中断续跑、审批挂起恢复），共用的 mock 模型服务与 runtime 启动逻辑在 `scripts/test/harness.ts`；纯逻辑模块（PPT 写回与撤销、规范条文、结构评分、生图渠道协议）由 `tests/*.test.ts` 用 vitest 直接跑源码，不需要先 build。

## 运行资源（未纳入 Git）

以下二进制与第三方依赖体积较大，已在 `.gitignore` 中排除，需要单独放置到对应目录。缺少时应用仍能启动，但相关功能不可用：

| 路径 | 用途 | 缺少时的影响 |
|---|---|---|
| `resources/runtime/python/python.exe` | 内置 Python（技能脚本与 Python 类 MCP 连接器） | 回退到系统 `python`；连接器依赖可能不全 |
| `resources/runtime/node/node.exe` | 内置 Node（Photoshop 连接器） | 回退到 Electron 自带的 Node |
| `resources/runtime/reg-indexer.exe`、`design_native.dll` | 规范库 SQLite 全文索引 | 回退到较慢的逐文件扫描 |
| `resources/skills/cad/vendor/win64/` | dwg2dxf / LibreDWG，DWG 转 DXF | 无法解析 DWG（DXF 不受影响） |
| `resources/mcp/sketchup/lib/` | `sketchup_mcp` Python 包 | SketchUp 连接器不可用 |
| `resources/mcp/blender/lib/` | `blender_mcp` Python 包 | Blender 连接器不可用 |
| `resources/mcp/3dsmax/lib/` | `maxmcp` Python 包与 3ds Max 插件 bundle | 3ds Max 连接器不可用 |
| `resources/mcp/multicad/lib/` | multicad 连接器（`server.py`） | CAD 编辑连接器不可用 |
| `resources/mcp/photoshop/node_modules/` | `@alisaitteke/photoshop-mcp`（可在该目录执行 `npm install` 获取） | Photoshop 连接器不可用 |
| `resources/mcp/indesign/lib/` | `server.py` + pywin32（COM 调用 InDesign），需 InDesign CC 2022+ | InDesign 连接器不可用 |
| `resources/mcp/illustrator/lib/` | `illustrator-mcp-server`（Node，ExtendScript），需 Illustrator CC 2024+ | Illustrator 连接器不可用 |
| `resources/mcp/revit/build/` | Revit MCP Add-In 配套 Node 服务，需 Revit 2023–2027 并在 Revit 中开启 Revit MCP Switch | Revit 连接器不可用 |
| `resources/mcp/computer-use/cua-driver.exe` | 电脑操控驱动 | computer-use 连接器不可用 |

各设计软件还需要安装宿主侧插件：SketchUp 扩展、Blender 插件 `blender_mcp.py`、3ds Max 插件包、Rhino 的 Rhino-MCP-Platform、Revit 的 MCP Add-In（安装后在 Revit 中开启 Revit MCP Switch）；可在设置中一键安装的会有提示。

### 用资源包在多台机器间同步

这些资源不在 Git 里，换机器时用资源包还原：

```bash
# 1. 在一台已备齐资源的机器上打包，输出 dist-resources/design-agent-resources-v*.tar.gz
npm run pack:resources

# 2. 把压缩包上传到 GitHub Release（私有仓库的 Release 同样可用），
#    将下载地址与 sha256 填进仓库根目录的 resources-bundle.json

# 3. 在新机器 clone 之后（私有仓库需先在仓库根目录放好 gh-token.txt，见下文）
npm run fetch:resources
npm run check:resources   # 应显示 14 项全部就绪
npm run verify:resources  # 再逐文件核对 sha256
```

`pack:resources` 除了压缩包还会生成 `resources/.resources-manifest.json`，记录每个文件的路径、大小和 sha256，并一起打进包里。`fetch:resources` 的流程因此是：

1. 校验整包 sha256（`resources-bundle.json` 里的值）
2. 解压到 `dist-resources/.staging-*`，**不直接写 `resources/`**
3. 按包内清单逐个文件核对，缺文件或哈希不符就中止，现有 `resources/` 一个字节都不动
4. 全部通过后才写入，被覆盖的文件先挪到 `.backup-*`，中途出错整体回滚

下载本身支持断点续传：连接中断会自动重试（最多 5 次），从已收到的字节继续；60 秒收不到数据判定卡死并重连。半截包留在 `dist-resources/.fetch-<地址哈希>.tar.gz`，重跑时直接接着下，不会从头再来；换资源包地址后旧的半截包会被清掉。

所以下载中断、解压中断、包传了一半、文件被替换这几种情况都能拦住。装好之后 `verify:resources` 可以用同一个清单做日常自检。清单文件不进 Git（见 `.gitignore`）。

`resources-bundle.json` 默认指向私有仓库 `xiaohai1314-sys/design-agent-resources` 的 Release 资产。私有仓库不能直接用 `releases/download/` 直链（带令牌也会 404），脚本走的是 API 资产端点 `https://api.github.com/repos/{owner}/{repo}/releases/assets/{id}`，需要令牌：在 <https://github.com/settings/personal-access-tokens/new> 新建 Fine-grained token，只授权 `design-agent-resources` 一个仓库、Repository permissions → Contents 选 **Read-only**，然后把令牌写进仓库根目录的 `gh-token.txt`（只有一行，已被 `.gitignore` 忽略），或用 `GH_TOKEN` 环境变量。重新上传资源包后资产 ID 会变，需要同步更新 `resources-bundle.json` 里的 `url`。

也可以临时指定地址，不写配置文件：

```bash
RESOURCES_BUNDLE_URL=<地址> npm run fetch:resources
```

`RESOURCES_BUNDLE_URL` 支持 `http(s)://` 地址，也支持本地路径（U 盘、局域网共享或离线校验时用）：

```bash
RESOURCES_BUNDLE_URL=dist-resources/design-agent-resources-v1.0.0.tar.gz npm run fetch:resources
```

网盘（115、百度网盘等）的分享链接不能直接填 —— 那类页面需要登录，`fetch` 拿到的是 HTML 而不是文件。用法是先在浏览器里把资源包下载到本地，再按上面的本地路径方式指定。

### 从源码编译

`npm run dist:win` 会先编译 C# 与 C++ 原生组件，再打包安装包。需要以下工具：

| 工具 | winget 包 | 用途 |
|---|---|---|
| Node.js | `OpenJS.NodeJS.LTS` | 构建前端与主进程 |
| .NET SDK 10 | `Microsoft.DotNet.SDK.10` | 编译 C# 的 `reg-indexer.exe` |
| MinGW（WinLibs） | `BrechtSanders.WinLibs.POSIX.UCRT` | 编译 C++ 的 `design_native.dll` |

.NET 要看的是 `dotnet --list-sdks` 里有没有 10.x，只装 .NET Runtime 时 `dotnet` 命令也在，但编译 `reg-indexer` 会失败。C# 工程目标框架是 `net10.0-windows10.0.19041.0`，Windows 相关引用包由 NuGet 还原，不需要 Visual Studio 或 Windows SDK。

打包时 electron-builder 要下载 Electron 与签名工具，直连 GitHub 经常中断，可以改用镜像：

```cmd
set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
set "ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/"
npm run dist:win
```

中途失败直接重跑，已下载的部分有缓存。

`resources/runtime/reg-indexer.exe` 与 `design_native.dll` 可以从源码重建（`npm run build:runtime`，需要 .NET SDK 10 与 g++）；其余资源（Python/Node 运行时、连接器依赖、LibreDWG、cua-driver）只能从资源包获取。

## 规范库语料在线更新

规范库默认使用随包分发的 `resources/regulations/`（目前是一份无障碍设计规范示例）。团队维护自己的语料时，可以把语料和清单放在任意 https 静态托管上，应用按清单检查并更新到用户数据目录，不覆盖内置资源和用户自己指定的目录。

**启用**：设置 → 规范库 → 「语料更新地址」填 manifest 的 https 地址并保存，然后在同一卡片点「检查更新」。留空则完全不联网。

**生效顺序**：用户自定义的「本地建筑规范库目录」 > 在线更新的托管语料（`%APPDATA%/design-agent-desktop/regulations-corpus/`） > 内置 `resources/regulations/`。使用自定义目录时，在线更新不会生效，设置页会提示。

本地目录里的语料支持 JSON / PDF / Markdown / 文本 / `.docx` / `.html`；`.docx` 的表格会按「表头：值」展开成文本，HTML 保留段落与表格行后再索引。在线更新清单仍要求一个带 `corpusVersion` 的 JSON 主文件做版本校验，`.docx` / `.html` 可以作为附带文件一起下发。

### 清单格式（manifest.json）

```json
{
  "schema": "design-agent/regulations-manifest@1",
  "corpusVersion": "2026.11.30.1",
  "updatedAt": "2026-11-30T10:00:00+08:00",
  "notes": "新增 DB11/T xxx；GB 50096 标注为被替代",
  "region": { "province": "北京", "scope": ["GB", "GB/T", "JGJ", "DB11"] },
  "corpusFile": "规范库.json",
  "files": {
    "规范库.json": { "size": 1234567, "sha256": "<64 位十六进制>" }
  }
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `corpusVersion` | 是 | 语料版本，按数字段比较，推荐 `YYYY.MM.DD.N` |
| `files` | 是 | 相对路径 → `{ size, sha256 }`；可以列多个 JSON / PDF 文件 |
| `corpusFile` | 否 | 语料主文件的相对路径；不填时自动找带 `corpusVersion` 的那个 `.json` |
| `updatedAt` / `notes` / `region` | 否 | 显示在设置页；`region` 的 `province` / `scope` 用于展示覆盖范围 |
| `baseUrl` / `files[].url` | 否 | 文件不在清单同目录时指定下载地址，只接受 https |

### 语料格式（规范库.json）

```json
{
  "schema": "design-agent/regulations@1",
  "corpusVersion": "2026.11.30.1",
  "citations": [
    {
      "cite": "GB50763-2012-3.9.3",
      "standardNo": "GB 50763-2012",
      "standardName": "无障碍设计规范",
      "standardLevel": "国家强制性标准",
      "clauseId": "3.9.3",
      "text": "条文正文……",
      "explanation": "条文说明……",
      "validityStatus": "现行",
      "isMandatory": true,
      "supersededBy": null
    }
  ]
}
```

`corpusVersion` 必须和清单一致，否则更新会被拒绝。`validityStatus` 用「现行 / 即将实施 / 废止 / 被替代」等；索引器还会把同一标准号里较旧年份的条目自动标为 `superseded_version`，`current_only` 检索时过滤。`isMandatory` 用于强条筛选。

### 生成文件哈希

```bash
node -e "const fs=require('fs'),c=require('crypto');const b=fs.readFileSync('规范库.json');console.log(JSON.stringify({size:b.length,sha256:c.createHash('sha256').update(b).digest('hex')}))"
```

### 客户端行为

- 只接受 `https://`；清单上限 1MB、单文件 64MB、总量 512MB。
- 每个文件必须带 `sha256`；清单里的路径不允许绝对路径、盘符或 `..`。
- 「检查更新」只拉清单；点「下载并更新」才下载。全部文件校验通过后才写入托管目录，并删除上一版多出的文件。
- 更新后自动跑 `reg-indexer index` 重建索引；任一步失败都保留旧语料并在设置页显示原因。

## 灵感 / 素材库导入与离线索引

`search_inspiration` 检索的是「本地灵感 / 素材库目录」（设置 → 本地规范知识库页签）。这个目录由用户自己准备，应用不内置素材。索引支持三类来源：

1. `catalog.json`：素材清单（模型 / 贴图 / HDRI），`local_path` 相对清单所在目录。
2. `dataset-photo-render.jsonl`（+ `dataset-clean.jsonl` / `typed_indices.json` / `imgs/`）：带提示词的配方库导出。
3. 散文件：图片算配方，模型 / HDRI 算素材，贴图集合成一条素材。

贴图集按文件名识别通道（`diffuse` / `normal` / `roughness` / `metalness` / `ao` / `height` 等），同一材质的 1K / 2K / 4K 目录会合并成一条记录：`channels` 指向最高分辨率那份通道文件，`resolutions` 列出可用分辨率。检索结果直接给出每个通道的绝对路径，建模时不用再猜哪张是法线。

检索默认只查本地索引，不联网。本地没有结果时，智能体先询问是否要联网找外部案例，用户同意后才走 `web_search`（DuckDuckGo / Tavily / 博查），返回的是网页链接与摘要、不是图片。要图就把链接交给 `arch-image-downloader` 下载，下完放进灵感库并重建索引，之后就是本地检索。

### 导入下载好的素材包

```bash
npm run inspiration:import -- --src <素材包目录> --lib <灵感库目录> \
  [--name <库内子目录名>] [--category furniture|textures|hdri|trees|plants|cars|people|street|rocks] \
  [--source <来源说明>] [--source-url <链接>] [--move] [--force] [--dry-run]
```

- 默认复制并保留目录结构，目标为 `<lib>/<name>/`；`--move` 移动，`--force` 覆盖同名目录。
- 模型、HDRI、贴图目录会写入 `catalog.json`（标题、分类、格式、来源）；纯图片包不写，重建索引时按散图算配方。
- 包里自带 `catalog.json` 时按它的条目重新映射路径后合并，不会覆盖已有清单。
- 先加 `--dry-run` 可以只看会导入哪些文件和条目。

### 生成索引

```bash
npm run inspiration:index -- --folder <灵感库目录> [--pretty]
```

输出 `<灵感库目录>/inspiration-index.json`，只含关键词元数据、不含向量。在应用里下载向量模型（约 377 MB）后点「重建索引」，会补齐语义检索和以图搜图用的向量。

### 素材来源

优先用自己的项目成果和 CC0 素材（如 Poly Haven 的 HDRI / 材质 / 模型、ambientCG 的 PBR 材质）。第三方站点的会员下载只适合个人使用，不要把素材再分发给别人。

## 安全相关的默认行为

| 项目 | 当前行为 | 调整位置 |
|---|---|---|
| API Key | 用 `safeStorage` 加密保存；界面只拿到脱敏值，从 CC Switch / Claude / Codex 导入的 Key 只留在主进程 | `src/main/store.ts`、`src/main/index.ts` |
| 写文件、执行命令、生图、MCP 工具 | 默认逐次审批；可切到“自动”模式，或在审批时选“本轮全部允许”（只对当前这一轮生效） | 界面右下角权限模式 |
| 写项目记忆（`remember`） | 自用版本不审批 | `src/runtime/index.ts` 的 `gatedToolNames` |
| 打开文件 | 可执行文件与脚本（`.exe`、`.bat`、`.ps1` 等）不直接运行，改为在资源管理器中定位 | `src/main/index.ts` 的 `BLOCKED_OPEN_EXTS` |
| 外链 | 只允许 `http`、`https`、`mailto`，主窗口不会被导航到其他页面 | `src/main/index.ts` |
| 外发请求 | 设置 → 桌面可查看本次运行的外发请求（主机 + 路径 + 方法 + 来源）；不记录查询串、请求头、请求体，重启后清空 | `src/shared/outboundLog.ts` |
| 渲染进程 | 开启 `sandbox`；打包版注入 CSP，允许从 `https:` 加载脚本、样式、字体和图片，`fetch` / XHR 只能访问本地 | `electron.vite.config.ts` |

## 打包

```bash
npm run dist:win
```

`electron-builder.yml` 会把 `resources/skills`、`presets`、`regulations`、`mcp`、`runtime` 作为 extraResources 打进安装包。安装包只供自己的机器使用；如果打算给别人，请先阅读 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)：部分内置技能与依赖的许可证限制再分发。

## 发版与自动更新

安装包由 GitHub Actions 构建并发布到本仓库的 Release，客户端从 Release 上的 `latest.yml` 检查新版本。

### 发一次版

```bash
# 1. 改 package.json 的 version（必须与 tag 一致，CI 会校验）
npm version 1.0.1 --no-git-tag-version
git commit -am "chore: 1.0.1"
git tag v1.0.1
git push origin main --tags
```

打 tag 后 `.github/workflows/release.yml` 会自动：拉运行资源 → 编译原生组件 → 构建 → 打包 → 上传安装包、`latest.yml` 和 `.blockmap` 到 Release。整个过程约 30–60 分钟，产物约 540 MB。

CI 需要两个配置：

- **Secret `RESOURCES_TOKEN`**：只读的 Fine-grained token，授权 `design-agent-resources` 仓库的 Contents（Read-only），供 `fetch:resources` 拉取那 900 MB 运行资源。仓库自带的 `GITHUB_TOKEN` 跨不到另一个仓库。
- **`g++`**：`reg-indexer.exe` 的 C++ 部分要编译，workflow 用 MSYS2 的 mingw64 提供。

### 自动更新行为

- 启动 15 秒后自动检查一次，失败不弹错（用户没主动要）
- 发现新版本时顶部出现提示条，**用户点「下载」才开始**，不会后台偷拉几百 MB
- 下载完成后提示「立即重启」，点一下退出并安装；不点则下次退出时自动安装
- 设置 → 桌面与通知里可以手动「检查更新」，并显示当前版本

首次安装必须手动下载安装包；从第二个版本起才会走自动更新。安装包未做代码签名，首次安装时 Windows SmartScreen 会拦一下，选「更多信息 → 仍要运行」即可；自动更新本身不依赖签名。

## 许可证

本项目为个人自用，未声明许可证。第三方组件的许可情况见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
