/**
 * 条文强条判定（TS 侧统一口径：JSON / HTML / MD 语料包共用）。
 *
 * 先剥掉空白与控制字符再匹配：OCR 常把「不得」拆成「不　得」或插入零宽字符，
 * 直接对原文匹配会漏判；规范化只影响判定，不改写条文正文。
 * `\s` 覆盖全角空格与不换行空格，`\p{C}` 覆盖控制字符与零宽格式字符。
 */
const MANDATORY_RE = /必须|严禁|不得|不应/
const NOISE_RE = /[\s\p{C}]+/gu

export function inferClauseMandatory(text: string): boolean {
  return MANDATORY_RE.test(text.replace(NOISE_RE, ''))
}
