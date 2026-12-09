import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname } from 'node:path'
import ExcelJS from 'exceljs'
import type { PriceLibraryMetaInput, PriceLibraryStats } from '@shared/ipc'
import { normalizeBasis } from '@shared/priceLibraryRules'

export interface PriceLibraryItem {
  category?: string
  code?: string
  name: string
  spec?: string
  basis?: string
  /** 口径来源：inferred=按名称推断，manual=用户在表里指定/在应用内改过 */
  basisSource?: 'inferred' | 'manual'
  waste?: number
  price: number
  unit?: string
}

export interface PriceLibraryFile {
  currency: string
  region?: string
  effectiveDate?: string
  note?: string
  items: PriceLibraryItem[]
  fees?: Array<{ name: string; rate: number }>
}

/**
 * 按条目名推断工程量口径（与 plan_quantity.py 的键一一对应）。
 * 顺序敏感：更具体的先判（窗面积先于窗樘，墙体体积先于墙砖/墙面）。
 */
export function inferBasis(name: string, category = ''): string {
  const text = `${category} ${name}`
  if (/窗洞面积|窗面积/.test(text)) return 'window_area'
  if (/墙体体积|墙体积|砌体体积/.test(text)) return 'wall_volume'
  if (/房间数|间数/.test(text)) return 'room_count'
  if (/窗樘|窗户|窗扇|铝合金窗|断桥窗|塑钢窗/.test(text)) return 'window_count'
  if (/防水/.test(text)) return 'waterproof_area'
  if (/踢脚线/.test(text)) return 'skirting_length'
  if (/推拉门/.test(text)) return 'door_sliding_count'
  if (/平开门|房门|入户门|木门/.test(text)) return 'door_swing_count'
  if (/铝扣板|卫生间吊顶|厨卫吊顶/.test(text)) return 'ceiling_area_wet'
  if (/吊顶|顶棚|顶面/.test(text)) return 'ceiling_area_dry'
  if (/墙砖/.test(text)) return 'wall_area_wet'
  if (/乳胶漆|腻子|墙面|墙漆/.test(text)) return 'wall_area_dry'
  if (/找平/.test(text)) return 'floor_area_all'
  if (/地砖|防滑砖/.test(text)) return 'floor_area_wet'
  if (/木地板|地板/.test(text)) return 'floor_area_dry'
  return 'lump_sum'
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object' && 'result' in (value as Record<string, unknown>)) {
    return cellText((value as { result?: unknown }).result)
  }
  if (typeof value === 'object' && 'richText' in (value as Record<string, unknown>)) {
    const parts = (value as { richText?: Array<{ text?: string }> }).richText
    return Array.isArray(parts) ? parts.map((p) => p.text ?? '').join('').trim() : ''
  }
  return String(value).trim()
}

function parseNumberCell(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const raw = cellText(value).replace(/[,，￥¥元]/g, '').trim()
  if (!raw) return undefined
  if (raw.endsWith('%')) {
    const n = Number(raw.slice(0, -1))
    return Number.isFinite(n) ? n / 100 : undefined
  }
  const n = Number(raw)
  return Number.isFinite(n) ? n : undefined
}

export function validatePriceLibraryJson(raw: unknown): { ok: true; data: PriceLibraryFile } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '单价表必须是 JSON 对象' }
  }
  const obj = raw as Record<string, unknown>
  const items = obj.items
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, error: '单价表缺少非空 items 数组' }
  }
  const normalized: PriceLibraryItem[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') {
      return { ok: false, error: '每个条目都需要 name（字符串）与 price（数值）' }
    }
    const rec = item as Record<string, unknown>
    if (typeof rec.name !== 'string' || !rec.name.trim() || typeof rec.price !== 'number' || !Number.isFinite(rec.price)) {
      return { ok: false, error: '每个条目都需要 name（字符串）与 price（数值）' }
    }
    normalized.push({
      ...(typeof rec.category === 'string' && rec.category.trim() ? { category: rec.category.trim() } : {}),
      ...(typeof rec.code === 'string' && rec.code.trim() ? { code: rec.code.trim() } : {}),
      name: rec.name.trim(),
      ...(typeof rec.spec === 'string' && rec.spec.trim() ? { spec: rec.spec.trim() } : {}),
      basis: typeof rec.basis === 'string' && rec.basis.trim() ? rec.basis.trim() : inferBasis(rec.name, String(rec.category ?? '')),
      basisSource:
        rec.basisSource === 'manual' || rec.basisSource === 'inferred'
          ? rec.basisSource
          : typeof rec.basis === 'string' && rec.basis.trim()
            ? 'manual'
            : 'inferred',
      ...(typeof rec.waste === 'number' && Number.isFinite(rec.waste) ? { waste: rec.waste } : {}),
      price: rec.price,
      ...(typeof rec.unit === 'string' && rec.unit.trim() ? { unit: rec.unit.trim() } : {})
    })
  }
  return {
    ok: true,
    data: {
      currency: typeof obj.currency === 'string' && obj.currency.trim() ? obj.currency.trim() : 'CNY',
      ...(typeof obj.region === 'string' && obj.region.trim() ? { region: obj.region.trim() } : {}),
      ...(typeof obj.effectiveDate === 'string' && obj.effectiveDate.trim() ? { effectiveDate: obj.effectiveDate.trim() } : {}),
      ...(typeof obj.note === 'string' && obj.note.trim() ? { note: obj.note.trim() } : {}),
      items: normalized,
      ...(Array.isArray(obj.fees) ? { fees: obj.fees as Array<{ name: string; rate: number }> } : {})
    }
  }
}

/** 解析 .xlsx 单价表（支持中英文常见表头，自动推断缺失的 basis） */
export async function parsePriceLibraryXlsx(filePath: string): Promise<{ ok: true; data: PriceLibraryFile } | { ok: false; error: string }> {
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.readFile(filePath)
  } catch (err) {
    return { ok: false, error: `读取 Excel 失败：${err instanceof Error ? err.message : String(err)}` }
  }
  const sheet =
    wb.worksheets.find((ws) => /单价|报价|items|price/i.test(ws.name)) ??
    wb.worksheets.find((ws) => ws.rowCount > 0)
  if (!sheet) return { ok: false, error: 'Excel 中没有可用的工作表' }

  const colMap: Record<string, number> = {}
  let headerRowIdx = -1
  const matchers: Array<[string, RegExp]> = [
    ['name', /^(name|项目名称|名称|清单项|分项名称|子目名称)$/i],
    ['price', /^(price|单价|综合单价|参考单价|价格)$/i],
    ['category', /^(category|分类|分部|专业|类别)$/i],
    ['code', /^(code|编号|编码|序号)$/i],
    ['spec', /^(spec|规格|工艺|项目特征|材质规格|说明)$/i],
    ['basis', /^(basis|工程量依据|计算依据|计量依据)$/i],
    ['waste', /^(waste|损耗|损耗率)$/i],
    ['unit', /^(unit|单位|计量单位)$/i]
  ]

  const maxScan = Math.min(sheet.rowCount, 8)
  for (let r = 1; r <= maxScan; r++) {
    const row = sheet.getRow(r)
    const found: Record<string, number> = {}
    row.eachCell((cell, colNumber) => {
      const label = cellText(cell.value)
      if (!label) return
      for (const [key, re] of matchers) {
        if (!found[key] && re.test(label)) {
          found[key] = colNumber
        }
      }
    })
    if (found.name && found.price) {
      Object.assign(colMap, found)
      headerRowIdx = r
      break
    }
  }

  if (headerRowIdx < 0) {
    return {
      ok: false,
      error: '未识别到表头：前 8 行中需要同时包含「名称 / name」与「单价 / price」列'
    }
  }

  const items: PriceLibraryItem[] = []
  for (let r = headerRowIdx + 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r)
    const name = cellText(row.getCell(colMap.name).value)
    const price = parseNumberCell(row.getCell(colMap.price).value)
    if (!name || price === undefined || price < 0) continue
    if (/^(合计|小计|总计|total)$/i.test(name)) continue
    const category = colMap.category ? cellText(row.getCell(colMap.category).value) : ''
    const code = colMap.code ? cellText(row.getCell(colMap.code).value) : ''
    const spec = colMap.spec ? cellText(row.getCell(colMap.spec).value) : ''
    const rawBasis = colMap.basis ? cellText(row.getCell(colMap.basis).value) : ''
    // 表里可能填的是中文名（设置页下拉与模板说明页展示的就是中文名），先归一成已知键；
    // 未知值回退到按名称推断，否则该行会因「未知的工程量依据」被报价整行丢弃
    const basisKey = normalizeBasis(rawBasis)
    const waste = colMap.waste ? parseNumberCell(row.getCell(colMap.waste).value) : undefined
    const unit = colMap.unit ? cellText(row.getCell(colMap.unit).value) : ''

    items.push({
      ...(category ? { category } : {}),
      ...(code ? { code } : {}),
      name,
      ...(spec ? { spec } : {}),
      basis: basisKey ?? inferBasis(name, category),
      basisSource: basisKey ? 'manual' : 'inferred',
      ...(waste !== undefined ? { waste } : {}),
      price,
      ...(unit ? { unit } : {})
    })
  }

  if (items.length === 0) {
    return { ok: false, error: 'Excel 表头下方没有解析到有效的单价行（需要名称与数值单价）' }
  }

  return {
    ok: true,
    data: {
      currency: 'CNY',
      items,
      // 不内置取费：管理费/税金随地区与合同差异很大，内置等于承诺「正式报价」。
      // 需要时由用户在单价表 JSON 里显式给 fees，或出表后自行补。
      fees: []
    }
  }
}

export async function importPriceLibraryFile(
  sourceFile: string,
  targetPath: string,
  meta?: PriceLibraryMetaInput
): Promise<{ ok: true; stats: PriceLibraryStats } | { ok: false; error: string }> {
  if (!existsSync(sourceFile)) return { ok: false, error: '文件不存在' }
  if (statSync(sourceFile).size > 5 * 1024 * 1024) return { ok: false, error: '单价表文件过大（上限 5MB）' }

  const ext = extname(sourceFile).toLowerCase()
  let parsed: { ok: true; data: PriceLibraryFile } | { ok: false; error: string }
  if (ext === '.xlsx') {
    parsed = await parsePriceLibraryXlsx(sourceFile)
  } else if (ext === '.json') {
    try {
      parsed = validatePriceLibraryJson(JSON.parse(readFileSync(sourceFile, 'utf8')))
    } catch {
      return { ok: false, error: '不是合法的 JSON 文件' }
    }
  } else {
    return { ok: false, error: '仅支持导入 .json 或 .xlsx 格式单价表' }
  }

  if (!parsed.ok) return parsed
  // 重新导入只更新单价明细：已有的取费配置属于用户资产，不能被一次导入冲掉
  let preservedFees: PriceLibraryFile['fees'] = []
  if (existsSync(targetPath)) {
    try {
      const prev = JSON.parse(readFileSync(targetPath, 'utf8')) as PriceLibraryFile
      if (Array.isArray(prev.fees)) preservedFees = prev.fees
    } catch {
      // 旧文件损坏就不保留，按新导入内容写
    }
  }
  const merged: PriceLibraryFile = {
    ...parsed.data,
    ...(preservedFees.length ? { fees: preservedFees } : {}),
    ...(meta?.region?.trim() ? { region: meta.region.trim() } : {}),
    ...(meta?.effectiveDate?.trim() ? { effectiveDate: meta.effectiveDate.trim() } : {}),
    ...(meta?.note?.trim() ? { note: meta.note.trim() } : {})
  }
  mkdirSync(dirname(targetPath), { recursive: true })
  writeFileSync(targetPath, JSON.stringify(merged, null, 2), 'utf8')
  return { ok: true, stats: readPriceLibraryStatsFromPath(targetPath) }
}

/**
 * 更新单价库元信息（地区 / 生效日期）：只改已存在库的元字段，不动单价明细。
 * 设置页「保存并应用」统一调用，避免这两个输入框改完没有保存入口。
 */
export function updatePriceLibraryMeta(
  targetPath: string,
  meta: { region?: string; effectiveDate?: string }
): { ok: true; stats: PriceLibraryStats } | { ok: false; error: string } {
  if (!existsSync(targetPath)) {
    return { ok: false, error: '尚未导入单价表，先导入后再修改地区 / 生效日期' }
  }
  try {
    const data = JSON.parse(readFileSync(targetPath, 'utf8')) as PriceLibraryFile
    const region = meta.region?.trim() ?? ''
    const effectiveDate = meta.effectiveDate?.trim() ?? ''
    if (region) data.region = region
    else delete data.region
    if (effectiveDate) data.effectiveDate = effectiveDate
    else delete data.effectiveDate
    writeFileSync(targetPath, JSON.stringify(data, null, 2), 'utf8')
    return { ok: true, stats: readPriceLibraryStatsFromPath(targetPath) }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function readPriceLibraryStatsFromPath(path: string): PriceLibraryStats {  if (!existsSync(path)) return { path, exists: false, itemCount: 0 }
  try {
    const st = statSync(path)
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
      currency?: unknown
      region?: unknown
      effectiveDate?: unknown
      note?: unknown
      items?: unknown
    }
    return {
      path,
      exists: true,
      itemCount: Array.isArray(parsed.items) ? parsed.items.length : 0,
      ...(typeof parsed.currency === 'string' ? { currency: parsed.currency } : {}),
      ...(typeof parsed.region === 'string' && parsed.region.trim() ? { region: parsed.region.trim() } : {}),
      ...(typeof parsed.effectiveDate === 'string' && parsed.effectiveDate.trim()
        ? { effectiveDate: parsed.effectiveDate.trim() }
        : {}),
      ...(typeof parsed.note === 'string' ? { note: parsed.note } : {}),
      updatedAt: new Date(st.mtimeMs).toISOString()
    }
  } catch {
    return { path, exists: true, itemCount: 0 }
  }
}

/** 读取完整单价明细（设置页明细表用；统计接口只回条数，无法编辑） */
export function readPriceLibraryItems(path: string): {
  exists: boolean
  items: PriceLibraryItem[]
  meta: { currency?: string; region?: string; effectiveDate?: string; note?: string; fees?: Array<{ name: string; rate: number }> }
} {
  if (!existsSync(path)) return { exists: false, items: [], meta: {} }
  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as PriceLibraryFile
    return {
      exists: true,
      items: Array.isArray(data.items) ? data.items : [],
      meta: {
        ...(typeof data.currency === 'string' ? { currency: data.currency } : {}),
        ...(typeof data.region === 'string' && data.region.trim() ? { region: data.region.trim() } : {}),
        ...(typeof data.effectiveDate === 'string' && data.effectiveDate.trim()
          ? { effectiveDate: data.effectiveDate.trim() }
          : {}),
        ...(typeof data.note === 'string' ? { note: data.note } : {}),
        ...(Array.isArray(data.fees) ? { fees: data.fees } : {})
      }
    }
  } catch {
    return { exists: true, items: [], meta: {} }
  }
}

/**
 * 保存明细（应用内编辑后写回）。
 * 口径规则：用户显式给过的（basisSource='manual'）原样保留，不再被 inferBasis 覆盖；
 * 没给过的按名称重新推断——这样规则升级后旧条目也能受益。
 */
export function savePriceLibraryItems(
  path: string,
  items: PriceLibraryItem[]
): { ok: true; stats: PriceLibraryStats } | { ok: false; error: string } {
  if (!Array.isArray(items)) return { ok: false, error: 'items 必须是数组' }
  const normalized: PriceLibraryItem[] = []
  for (const raw of items) {
    const name = typeof raw?.name === 'string' ? raw.name.trim() : ''
    const price = typeof raw?.price === 'number' ? raw.price : Number.NaN
    if (!name) return { ok: false, error: '存在名称为空的条目' }
    if (!Number.isFinite(price) || price < 0) return { ok: false, error: `「${name}」的单价不是有效数字` }
    // 手动口径只认已知键或中文名：笔误不能带进报价（plan_quantity 遇到未知依据会整行丢弃）
    const manualBasis = raw.basisSource === 'manual' ? normalizeBasis(raw.basis) : undefined
    normalized.push({
      ...(raw.category?.trim() ? { category: raw.category.trim() } : {}),
      ...(raw.code?.trim() ? { code: raw.code.trim() } : {}),
      name,
      ...(raw.spec?.trim() ? { spec: raw.spec.trim() } : {}),
      basis: manualBasis ?? inferBasis(name, raw.category ?? ''),
      basisSource: manualBasis ? 'manual' : 'inferred',
      ...(typeof raw.waste === 'number' && Number.isFinite(raw.waste) ? { waste: raw.waste } : {}),
      price,
      ...(raw.unit?.trim() ? { unit: raw.unit.trim() } : {})
    })
  }
  try {
    const prev = existsSync(path)
      ? (JSON.parse(readFileSync(path, 'utf8')) as PriceLibraryFile)
      : ({ currency: 'CNY', items: [] } as PriceLibraryFile)
    const next: PriceLibraryFile = { ...prev, currency: prev.currency || 'CNY', items: normalized }
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(next, null, 2), 'utf8')
    return { ok: true, stats: readPriceLibraryStatsFromPath(path) }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * 生成单价表模板（xlsx）：表头与导入解析器对齐，另附口径说明页。
 * 用户填完直接「导入」即可，不必猜列名。
 */
export async function buildPriceLibraryTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  const sheet = wb.addWorksheet('单价表')
  sheet.columns = [
    { header: '分类', key: 'category', width: 14 },
    { header: '名称', key: 'name', width: 28 },
    { header: '规格', key: 'spec', width: 20 },
    { header: '单位', key: 'unit', width: 10 },
    { header: '单价', key: 'price', width: 12 },
    { header: '损耗率', key: 'waste', width: 10 },
    { header: '工程量依据', key: 'basis', width: 18 },
    { header: '备注', key: 'note', width: 24 }
  ]
  sheet.getRow(1).font = { bold: true }
  sheet.addRow({
    category: '地面',
    name: '木地板（示例，请改成自己的单价）',
    spec: '12mm 三层实木',
    unit: '㎡',
    price: 0,
    waste: 0.05,
    basis: 'floor_area_dry',
    note: '单价请按自己地区/品牌填写'
  })
  sheet.addRow({
    category: '墙面',
    name: '墙面乳胶漆（示例）',
    spec: '两底两面',
    unit: '㎡',
    price: 0,
    waste: 0,
    basis: 'wall_area_dry',
    note: '做法不同价格差一倍，建议分条列'
  })

  const help = wb.addWorksheet('工程量依据说明')
  help.columns = [
    { header: '依据键', key: 'basis', width: 22 },
    { header: '含义', key: 'label', width: 40 },
    { header: '计量单位', key: 'unit', width: 12 }
  ]
  help.getRow(1).font = { bold: true }
  for (const [basis, label, unit] of [
    ['floor_area_dry', '干区地面面积', '㎡'],
    ['floor_area_wet', '湿区地面面积（厨卫阳台）', '㎡'],
    ['floor_area_all', '全部地面面积', '㎡'],
    ['wall_area_dry', '干区墙面面积（扣门窗洞口）', '㎡'],
    ['wall_area_wet', '湿区墙面面积（扣门窗洞口）', '㎡'],
    ['ceiling_area_dry', '干区顶棚面积', '㎡'],
    ['ceiling_area_wet', '湿区顶棚面积', '㎡'],
    ['skirting_length', '踢脚线长度（干区，扣门洞）', 'm'],
    ['waterproof_area', '防水面积', '㎡'],
    ['door_swing_count', '平开门', '樘'],
    ['door_sliding_count', '推拉门', '樘'],
    ['window_area', '窗洞面积', '㎡'],
    ['window_count', '窗', '樘'],
    ['wall_volume', '墙体体积（扣洞口）', 'm³'],
    ['room_count', '房间数', '间'],
    ['lump_sum', '按项包干（无法按量计算）', '项']
  ] as Array<[string, string, string]>) {
    help.addRow({ basis, label, unit })
  }
  help.addRow({})
  help.addRow({ basis: '留空时按名称自动推断；推断不对就手动填上面的键' })

  const buf = await wb.xlsx.writeBuffer()
  return Buffer.from(buf as ArrayBuffer)
}
