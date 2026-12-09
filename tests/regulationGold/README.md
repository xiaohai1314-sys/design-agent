# 规范金标集

强条判定的评测与回归基线。每个样本一行 JSON（`samples.jsonl`），由 `tests/regulationGold.test.ts`
用生产判定函数（`src/shared/regulationMandatory.ts`）跑一遍并统计指标。

## 口径

- **强条**：条文含「必须 / 严禁 / 不得 / 不应」；判定前先剥掉空白与控制字符（OCR 常把「不得」拆成「不　得」）。
- **非强条**：只有「宜 / 可」或纯说明性文字。
- **跨页**：条文跨页，关键词可能在下一页或被换行拆开。
- **扫描件**：OCR 噪声（全角空格、零宽字符、制表符、不换行空格）。
- **元数据优先**：语料显式写了 `isMandatory` 时以它为准，不由文本关键词覆盖；由 `metadata-corpus/` 单独验证。

## 指标

- 强条召回 = tp / (tp + fn)，目标 ≥98%
- 误标率 = fp / (fp + tn)，目标 ≤2%

## 运行

```bash
npm run test:regulation-gold   # 只跑金标
npm run test:unit              # 全量单测（包含金标）
```

## 加样本

在 `samples.jsonl` 追加一行：`{"id","category","text","expected"}`，`category` 取
`mandatory` / `non-mandatory` / `cross-page` / `scanned`。修改判定规则时必须先跑金标。

> 本集是**内部口径的回归基线**：标签按产品的强条定义人工标注，不替代对权威强条目录的人工核对。
