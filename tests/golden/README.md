# 黄金样例

准确度类问题的端到端守门样例：每个目录一份**输入**和一份 `expected.json`（期望输出），
由 `tests/golden.test.ts` 用真实解析器跑一遍并逐项比对。

## 约定

- 目录：`tests/golden/cases/<case>/`，输入文件名固定（`input.dxf` / `input.pptx` / …）。
- 期望值只写**稳定语义**：图元数量、包围盒、图层、段落文字与关键样式；不写实现细节。
- **修复任何准确度类 P0，必须新增一个对应样例。**
- 二进制输入（如 PPTX）由 `scripts/golden/build-pptx-fixture.mjs` 生成，脚本与产物一起提交，保证可复现。

## 运行

```bash
npm run test:golden        # 只跑黄金样例
npm run test:unit          # 全量单测（包含黄金样例）
```

## 首批样例

| 样例 | 来源 | 守住什么 |
|---|---|---|
| `dxf-nested-bulge-hatch` | 模块 7 Wave 2D | 嵌套块递归、Bulge 弧段离散、HATCH 多段线边界 |
| `dxf-dimension-offset` | 模块 7 Wave 2D | DIMENSION 12/22 才是块插入平移，10/20 不产生位移 |
| `dxf-xref` | 模块 7 | 外部参照按相对路径加载并套用 INSERT 变换 |
| `rhino-oblique-wall` | 模块 7 | 45° 斜墙定向测量 4000×200，世界 AABB 退化为对角投影 |
| `pptx-ooxml-order` | 模块 9 Wave 2D | 自闭合 `<a:t/>`、空段落、`rPr` 先于 `t` 的合法顺序 |
| `regulation-clauses` | 模块 8 基线 | JSON 语料的强条 / 非强条 / 无页码与相邻条文排序 |
| `model3dm-yup` | 模块 5 Wave 2C | Rhino Z-up → GLB Y-up 的轴转换 |
| `modeling-lint` | 模块 5 P3-2 | 穿插 1mm³、悬空 ±5mm、窗台偏差、上下层偏移 20mm |
| `image-html-error` | 模块 1/9 安全修复 | HTML 错误页不得当图片落盘 |
| `xss-url-attrs` | 模块 1/9 安全修复 | `javascript:` / `vbscript:` / `data:text/html` 拒绝，http(s)/相对路径/data:image 放行 |
