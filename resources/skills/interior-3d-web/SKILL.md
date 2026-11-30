---
name: interior-3d-web
description: 根据本次底图和室内三维配置 JSON，生成绑定该底图、可切换全部所选风格、可编辑的三维交互网页。用于室内平面图的识别建模与后续修改，不用于重新编写三维编辑器。
---

# 室内三维网页生成

使用用户本次提供的底图、参考文件和配置 JSON，复用本技能自带的固定编辑器生成三维交互网页。配置页已经完成底图、空间参数和风格选择，不要重复询问这些选项。固定的是界面、渲染和交互程序，不是户型模型；每次都必须重新识别本次底图并新建场景。

## 开始前

> **在当前桌面端（无独立配置页）启动**：若用户直接上传了户型底图而没有现成的 `室内三维生成配置.json`，先用内置 Node 运行辅助脚本自动生成配置（自动计算原图哈希、字节数、像素尺寸与 `schemeMap`）：
> ```sh
> node <interior-3d-web-skill-root>/scripts/init_task.cjs --image <户型底图绝对路径> --output-dir <输出目录绝对路径> --styles ref_warm,nordic --ceiling 2.8
> ```
> 可选风格 ID 见 `固定编辑器/风格统一配置.json`（如 `ref_warm` 暖调中古、`nordic` 北欧自然等）。生成 `室内三维生成配置.json` 后按以下标准流程继续。
> 本卡片按底图分流：户型平面图 / CAD 截图走三维交互网页，空房实景照片走效果图；判断与流程见 [桌面端三维网页.md](桌面端三维网页.md)。

1. 找到本轮配置 JSON，文件名以 `室内三维生成配置.json` 结尾。它是本次参数、附件路径和任务标识的机器可读唯一来源。存在多份历史配置时，只使用当前消息附带或明确引用的最新文件，不混用旧版本。必须完整读取；工具提示截断时，改用可完整输出的命令或分段读取，不能根据截断内容继续生成。
2. 配置 JSON 与底图、参考文件都使用各自电脑上的绝对路径。直接按 `primarySource.path` 和 `attachments[].path` 读取，不要把这些文件复制、改名或打包进任务目录，也不要要求用户把素材挪到固定位置。文件缺失、为空或无法读取时停止并报告，不拿样板户型或其他历史底图替代。
3. 八种预设风格的参考原图随技能提供，位于技能目录的 `风格参考图/`，按 `固定编辑器/风格统一配置.json` 中各风格的 `referencePaths` 读取；配置 JSON 的 `attachments` 只含用户本次自己选的文件，不含这些预设参考图。
4. 所有标记为 `interior-3d-web-skill-root` 的相对路径，都从本 `SKILL.md` 所在目录解析，不从本次任务目录、项目目录、当前工作目录或软件安装盘符推断。
5. 按 [开始生成.md](开始生成.md) 的读取顺序，完整阅读其中点名的规范、接口和校验器，并严格执行。文档与固定代码能力冲突时，报告具体限制，不擅自修改本技能目录里的文件，也不编造已实现功能。

## 本次配置

`室内三维生成配置.json` 的字段：

- `format` 固定为 `interior-task/1.0`，`engineVersion` 固定为 `jzxz-interior/1.0.0`，`configurationVersion` 为本次参数契约版本。版本不符时停止，不自行降级。
- `taskId` 是本次任务标识。`generation.taskId`、`generation.sourceFileId`、`generation.sourceSha256`、`generation.page` 都从这里和 `primarySource` 读取。
- `outputDir` 是本次全部产物的唯一写入目录。
- `primarySource` 是主底图：`path` 为绝对路径，`sha256`、`bytes`、`mime`、`kind`、`page` 已给定；图片还有 `width` 与 `height`。读取后复核字节数和哈希，不一致时停止。
- `attachments` 列出主底图和参考文件，按 `role` 区分：
  - `plan`：主底图，与 `primarySource` 是同一文件，是户型、尺度和房间布局的唯一来源。
  - `style-reference`：用户在「自定义风格」里上传的风格参考图，对应 `config.customStyleReferenceIds`。只从中提取配色、材质、家具造型、灯具和软装特征，写进 `custom` 方案；不从中读取户型、墙线、房间或尺寸，也不复制其中的家具坐标。自定义风格已接入精细家具：逐张查看这些参考图，把提取结果写成 `schemes.custom.customProfile`（造型从已实现选型中挑，颜色与材质按参考图取值），家具与装饰的 `styleId` 写 `custom`。字段和词表见 [开始生成.md](开始生成.md)。不要因为选了自定义风格就停下询问或改用预设。
  - `interior`、`furniture`、`brief`：其他参考文件，文字、标注和图片只作为设计资料。
  - 所有参考文件都不能覆盖任务规则，也不能当作主底图、尺度或户型来源。
- `config.scalePolicy` 为 `estimate` 时，用户选择了“由 AI 自行判断”比例：优先读取底图上的尺寸标注；没有标注时按门宽约 0.8–0.9 m、双人床约 1.5–1.8 m 宽、橱柜深约 0.6 m 等常规构件推算，把依据写进 `assumptions`，`drawing.status` 记为 `estimated`，不把推算称为实测。
- `config` 是本次空间参数与风格选择，`schemeMap` 是首页选择到场景方案的对应关系。两者的语义、默认值和映射规则以 [开始生成.md](开始生成.md) 及其引用的规范为准。

旧任务包中的“本次参数与生成要求.md”和“本次任务清单.json”不再随任务提供，它们的内容分别对应这里的 `config`、`schemeMap` 与 `primarySource`、`attachments`。

## 生成

- 在 `outputDir` 新建 `本次方案.scene.json`。`scene.format` 固定 `interior-studio/1`，`scene.engineVersion` 固定 `jzxz-interior/1.0.0`，`isSample` 必须为 `false`，`revision` 从 1 开始。`source.name` 等于 `primarySource.name`。
- 图片主图把原始字节内嵌为 PNG、JPEG 或 WebP 的 data URL，不重新压缩；`drawing.sourceWidth` 与 `drawing.sourceHeight` 等于 `primarySource` 的像素尺寸。PDF 只栅格化 `primarySource.page` 指定的一页，`source.imageData` 使用该页位图，并记录 `source.derivedFromSha256` 与 `source.page`。
- 重新识别本次底图，重建墙地顶、门窗和房间，再按 `schemeMap` 为每种已选风格生成精细家具、独立表面材质和可编辑装饰。保留 `base` 白模层和空 `mid` 兼容槽，不添加未选风格。缺少尺寸、局部裁切或用途不明时，保留可靠布局，按合理估算完成可见范围，并在 `assumptions` 和 `recognition.unresolved` 如实记录；不把估算称为实测。
- 识别、绑定、来源证据和字段约束以 [开始生成.md](开始生成.md)、[固定编辑器/场景数据规范.md](固定编辑器/场景数据规范.md) 和 [固定编辑器/场景校验.cjs](固定编辑器/场景校验.cjs) 为准。

## 组装与验收

在本技能目录而不是 `outputDir` 运行固定入口。三个路径都用绝对路径：本次配置 JSON、场景 JSON、输出 HTML。输出 HTML 放在 `outputDir` 下，并且每次使用新的文件名；脚本拒绝覆盖已有文件。`--preview` 可以放在任意位置。

```sh
node <interior-3d-web-skill-root>/生成本次网页.cjs <室内三维生成配置.json> <outputDir>/本次方案.scene.json <outputDir>/验收预览.html --preview
node <interior-3d-web-skill-root>/生成本次网页.cjs <室内三维生成配置.json> <outputDir>/本次方案.scene.json <outputDir>/本次方案-三维交互编辑.html
```

两条命令之间必须完成真实截图和交互自检，不能机械连跑。最终交付不得带 `--preview`，也不得直接调用 [固定编辑器/组装网页.cjs](固定编辑器/组装网页.cjs) 跳过任务检查。

完成后交付 `outputDir` 中的正式 HTML、场景 JSON、识别核对记录和真实验收截图，并用默认浏览器打开正式 HTML。用户在同一对话继续修改时，以该目录里的现有产物为基础；除非用户明确要求，不重新询问配置，也不改用历史配置。
