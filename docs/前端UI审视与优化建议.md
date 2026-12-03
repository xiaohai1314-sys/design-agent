# design-agent-desktop 前端 UI 审视与优化方案

> 审核对象：`F:\design-agengt` 项目 `src/renderer/` 渲染层界面（38 个 `.tsx` 组件 + `globals.css`）
> 审核方式：结合源码静态统计与空间设计类桌面软件交互特征逐项复核
> 更新日期：2026-11-29
>
> **执行状态（2026-12-03 核对）**：Phase 1 的语义 Token（`bg-canvas / bg-surface / text-ink / text-brand` 等）、5 个基础组件（Button / Badge / FeatureCover / EmptyState 等）、石墨青品牌色均已在后续开发中落地，文中"38 个组件 / 43 项卡片 / 216 处 bg-white"等静态数据已过时（卡片现 56 张，组件层已全面语义化）。仍有参考价值的残留：**暗色模式必须先完成语义 Token 全覆盖**的纠偏（第三节关键提示，现在依然成立）、`build/icon.ico` 应用图标（如未补齐仍是缺口）、Phase 3 暗色模式的推进顺序。其余作为历史方案存档。

---

## 一、现状诊断（附源码量化数据）

对 `src/renderer/src` 下 **38 个 `.tsx` 文件**做静态扫描后，“界面略显工程原型感 / 不够精致”可以直接归因到 6 个具体问题：

| 问题维度 | 实测数据 / 现状 | 直接观感影响 |
| --- | --- | --- |
| **CSS 变量未落地** | `globals.css` 定义了 `--background / --accent` 等变量，但 `.tsx` 中实际引用 `var(--...)` 为 **0 处** | 换主题色、调圆角、做暗色模式都无法全局联动 |
| **硬编码纯白与默认蓝** | `bg-white` 出现 **216 处**，`blue-500 / blue-600` 出现 **192 处** | 典型“程序员默认 Tailwind 后台”配色，缺少空间设计行业辨识度 |
| **字号偏小且对比度偏弱** | `text-[10px] / text-[11px]` 共 **314 处**，`text-zinc-400` 共 **173 处** | Windows 屏幕上信息显得细碎发灰，长时间看图/改参数费眼 |
| **无共享 UI 基础组件** | 按钮、徽标、卡片、弹窗壳全靠内联 Tailwind 拼接 | 同一功能在不同弹窗/页面里圆角（`rounded` 到 `rounded-2xl` 混用）、阴影、高度不统一 |
| **扁平缺分层** | 全局几乎只用 `border-zinc-200` + `shadow-2xs` | 画布、卡片、浮层之间缺少柔和的景深与悬浮层次 |
| **缺视觉锚点与品牌门面** | 43 项能力卡片全为纯文字；顶栏仅单字母 `Z`，打包仍用默认 Electron 图标 | 即使配色变好看，首页仍是“文字列表感”，不像成熟的设计软件 |

> **关键纠偏（关于暗色模式成本）**：虽然 `globals.css` 写了少量 CSS 变量，但由于组件内 **0 处引用变量、216 处硬编码 `bg-white`**，外加 CAD 矢量画布、图纸校准台、Markdown、PPT 预览等重交互区域，直接套 `.dark` 并**不省力**。必须先完成语义 Token 化，否则会出现“黑底配白弹窗”的割裂感。

---

## 二、设计方向与 3 套候选色板

### 整体风格定位：**建筑工作室 · 温润克制生产力风**
参考 **Linear / Notion / 现代建筑设计软件** 的视觉纪律：
- **功能壳层（浅色默认）**：微暖纸感画布（`#F6F5F2` / `#F8F7F4`）承载纯白浮起卡片（`#FFFFFF`），告别死白配冷灰；
- **专业看图视口独立处理**：3D 模型预览（GLB）、CAD 矢量预览、图纸校准台底图保持高对比度中性画布，不与聊天区强行同色，确保看图/审图准确；
- **克制留白 + 统一 2 档圆角**：控件用 `--radius-md (8px)`，卡片/弹窗用 `--radius-lg (14px)`，收起杂乱的 4 档混用。

### 候选品牌主色（三选一，替换全部 192 处默认 `blue-600`）

| 方案 | 品牌主色（Accent） | 悬停态 | 浅底态 | 气质定位 |
| --- | --- | --- | --- | --- |
| **A. 石墨青（推荐 · 稳重专业）** | `#1F4E5F` | `#173C4A` | `#EDF4F6` | 冷静、建筑制图感强，男女设计师接受度最高 |
| **B. 暖陶土（设计感强）** | `#B85D3B` | `#9A4B2E` | `#FBF1EC` | 温暖、室内/材料质感突出，和暖灰纸底最搭 |
| **C. 深松绿（克制东方）** | `#245947` | `#1B4436` | `#EDF5F1` | 园林/景观/新中式调性，护眼高级 |

---

## 三、核心改造点（按投入产出比排序）

### 1. 用 Tailwind v4 `@theme` 建立真正可用的语义 Token（根治硬编码）
在 `src/renderer/src/styles/globals.css` 通过 `@theme` 映射语义色与圆角阴影，让组件直接写 `bg-canvas / bg-surface / text-ink / text-subtle / bg-brand`：

```css
@theme {
  --color-canvas: var(--bg-canvas);
  --color-surface: var(--bg-surface);
  --color-surface-hover: var(--bg-surface-hover);
  --color-ink: var(--text-ink);
  --color-muted-ink: var(--text-muted);
  --color-line: var(--border-line);
  --color-brand: var(--brand);
  --color-brand-hover: var(--brand-hover);
  --color-brand-soft: var(--brand-soft);
}
```

- 收益：以后换品牌色、微调灰阶、甚至后续扩展暗色模式，只需改 `:root` / `.dark` 一处变量。

### 2. 字号阶梯与文字对比度收口（体验提升最直接）
彻底压缩 314 处 `10px/11px` 和 173 处过浅的 `text-zinc-400`：

| 层级 | 建议字号与字重 | 建议文字色 | 适用场景 |
| --- | --- | --- | --- |
| 页面 / 弹窗主标题 | `15–16px` (`font-semibold`) | `#18181B` | 首页标题、弹窗头部、区块大标题 |
| 正文 / 列表主项 | `13px` (`font-normal / medium`) | `#27272A` | 侧边栏导航、任务标题、表单项、卡片标题 |
| 辅助说明 / 摘要 | `12px` | `#52525B`（替代过浅的 `zinc-400`） | 卡片描述、提示文案、路径说明 |
| 极简徽标 / 计数 | `11px` (`font-medium`) | `#71717A` 或语义浅底深字 | 状态标签、必填项计数、快捷键 |

### 3. 轻量共享基础组件（只抽最常用的 5 个，不搞过度抽象）
在 `src/renderer/src/components/ui/` 下只建 5 个高频组件，优先在主界面与弹窗里落地：
- `Button.tsx`（`primary` / `secondary` / `ghost` / `danger`，统一高度 `sm/md`、圆角 `8px`、focus ring 与 disabled 态）
- `Badge.tsx`（`neutral` / `brand` / `success` / `warning` / `danger`）
- `Card.tsx`（统一背景、边框、hover 柔和浮起 `shadow-md` 与 `14px` 圆角）
- `ModalShell.tsx`（统一弹窗遮罩毛玻璃、头部、滚动正文区、底部按钮栏，解决 `ModelSettingsModal / ProjectMetaModal / DiagnosticsModal` 风格不齐的问题）
- `EmptyState.tsx`（统一空状态图标容器 + 标题 + 引导操作按钮，覆盖任务列表、资料库、方案分支、技能页）

### 4. 补齐“设计软件门面”内容资产（视觉跃升的关键）
仅改样式只能从“土”变成“干净的工具”，要变成“让人眼前一亮的设计软件”还需要两块内容资产：
1. **43 项卡片真实封面图**（`featureCatalog.json` 中的 `cover` 元数据已就绪：30 张单图 + 13 组前后对比）：
   - 封装 `<FeatureCover />`，支持单图微缩放、`compare` 前后对比交互、缺图自动优雅降级；
   - 优先接入目录卡片（首页「AI 生图」按需决定是否同步展示封面）。
2. **专属品牌 Logo 与应用图标**：
   - 替换 `WindowTitleBar.tsx` 左上角单字母 `Z` 为简洁的几何建筑 SVG 标识；
   - 补齐 `build/icon.ico`，消除打包时的 `default Electron icon is used`。

### 5. 空状态、骨架屏与微动效细节
- 加载态（如读取项目档案、扫描 CC Switch 节点、打开资料库）用柔和脉冲骨架条替代生硬的纯文字“加载中…”；
- 侧边栏选中态增加柔和的左侧指示条或温润卡片高光；弹窗和浮层加 150ms 淡入微缩放过渡。

---

## 四、推荐分阶段推进路线（低风险、每步立即可验）

### Phase 1：浅色设计系统 & 高频主界面焕新（投入最小、收益最大）
1. 拍板品牌主色（石墨青 / 暖陶土 / 深松绿）；
2. 在 `globals.css` 建立 Tailwind v4 `@theme` 语义 Token、阴影层级与字号规范；
3. 新增 `components/ui/` 5 个基础组件；
4. 优先改造用户 90% 时间面对的 **7 个核心壳层组件**：
   - `WindowTitleBar.tsx`、`WorkspaceSidebar.tsx`、`ComposerCard.tsx`
   - `WorkspaceModeHome.tsx`、`RightWorkbench.tsx`
   - `ModelSettingsModal.tsx`、`ProjectMetaModal.tsx`
5. 验收：零功能回归、`npm run typecheck` 通过、实机打开核对字号与层次。

### Phase 2：视觉内容与品牌门面补齐
1. 换上专属 SVG Logo 与 `build/icon.ico`；
2. 利用本机已配置的生图模型批量生成 56 张轻量封面图，接入 `<FeatureCover />`（单图 + 前后对比）；
3. 补齐资料库 / 任务列表 / 诊断弹窗的空状态与骨架屏。

### Phase 3：暗色模式（按需立项）
- 在 Phase 1 语义 Token 覆盖主界面后，再逐一补齐剩余子组件与专业视口（CAD / 校准台 / Markdown / 3D 面板）的 `.dark` 适配，确保一次做全、无白块割裂。
