import { useEffect, useRef, useState } from 'react'
import { PriceLibraryEditor } from './PriceLibraryEditor'
import { FolderOpen, RefreshCw, Save, Upload } from 'lucide-react'
import type { PriceLibraryStats } from '@shared/ipc'

/**
 * 「保存并应用」的落盘决策：未加载完成或用户没改过的部分一律不写，
 * 否则打开设置马上保存会用初始空串清空 global-preferences.md。
 */
export function memorySavePlan(s: {
  prefsLoaded: boolean
  prefsDirty: boolean
  hasLibrary: boolean
  metaDirty: boolean
}): { savePrefs: boolean; saveMeta: boolean } {
  return {
    savePrefs: s.prefsLoaded && s.prefsDirty,
    saveMeta: s.hasLibrary && s.metaDirty
  }
}

/**
 * 设置 → 全局偏好（跨项目）与全局造价单价库。
 * registerSave：把本页的「保存全部」注册给设置弹窗的「保存并应用」按钮，
 * 否则用户改完偏好/单价库元信息直接点底部保存，改动会被静默丢弃。
 */
export function MemoryTab({
  registerSave
}: {
  registerSave?: (fn: () => Promise<{ ok: boolean; error?: string }>) => void
}): React.JSX.Element {
  const [prefs, setPrefs] = useState('')
  const [prefsPath, setPrefsPath] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // 「保存并应用」守卫：未加载完成 / 用户没改过时绝不能落盘，
  // 否则打开设置马上保存会用初始空串把 global-preferences.md 清空
  const [prefsLoaded, setPrefsLoaded] = useState(false)
  const [prefsDirty, setPrefsDirty] = useState(false)
  const [metaDirty, setMetaDirty] = useState(false)

  const [library, setLibrary] = useState<PriceLibraryStats | null>(null)
  const [regionInput, setRegionInput] = useState('')
  const [dateInput, setDateInput] = useState('')
  const [importing, setImporting] = useState(false)
  const [importMsg, setImportMsg] = useState<string | null>(null)

  const loadPrefs = async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const res = await window.designAgent.memory.getGlobalPreferences()
      setPrefs(res.content)
      setPrefsPath(res.path)
      setPrefsLoaded(true)
      setPrefsDirty(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  const loadLibrary = async (): Promise<void> => {
    try {
      const stats = await window.designAgent.pricing.getLibrary()
      setLibrary(stats)
      if (stats.region) setRegionInput(stats.region)
      if (stats.effectiveDate) setDateInput(stats.effectiveDate)
      setMetaDirty(false)
    } catch {
      // 单价库状态读取失败不影响偏好编辑
    }
  }

  // 注册给设置弹窗「保存并应用」的统一保存：只写「已加载且用户改过」的部分
  const latestRef = useRef({
    prefs: '',
    regionInput: '',
    dateInput: '',
    hasLibrary: false,
    prefsLoaded: false,
    prefsDirty: false,
    metaDirty: false
  })
  latestRef.current = {
    prefs,
    regionInput,
    dateInput,
    hasLibrary: Boolean(library?.exists),
    prefsLoaded,
    prefsDirty,
    metaDirty
  }
  useEffect(() => {
    registerSave?.(async () => {
      const cur = latestRef.current
      const plan = memorySavePlan(cur)
      let saved = false
      if (plan.savePrefs) {
        try {
          await window.designAgent.memory.saveGlobalPreferences(cur.prefs)
          saved = true
          setPrefsDirty(false)
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) }
        }
      }
      if (plan.saveMeta) {
        const res = await window.designAgent.pricing.updateMeta({
          region: cur.regionInput,
          effectiveDate: cur.dateInput
        })
        if (!res.ok) return { ok: false, error: res.error ?? '单价库元信息保存失败' }
        if (res.stats) setLibrary(res.stats)
        setMetaDirty(false)
        saved = true
      }
      if (saved) setSavedAt(new Date().toLocaleTimeString())
      return { ok: true }
    })
  }, [registerSave])

  useEffect(() => {
    void loadPrefs()
    void loadLibrary()
  }, [])

  const savePrefs = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      await window.designAgent.memory.saveGlobalPreferences(prefs)
      setPrefsLoaded(true)
      setPrefsDirty(false)
      setSavedAt(new Date().toLocaleTimeString())
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const importLibrary = async (): Promise<void> => {
    setImporting(true)
    setImportMsg(null)
    try {
      const res = await window.designAgent.pricing.importLibrary({
        ...(regionInput.trim() ? { region: regionInput.trim() } : {}),
        ...(dateInput.trim() ? { effectiveDate: dateInput.trim() } : {})
      })
      if (res.canceled) return
      if (!res.ok) {
        setImportMsg(`导入失败：${res.error ?? '未知错误'}`)
        return
      }
      if (res.stats) setLibrary(res.stats)
      setMetaDirty(false)
      setImportMsg(`已导入 ${res.stats?.itemCount ?? 0} 条单价`)
    } catch (err) {
      setImportMsg(`导入失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className="flex-1 p-6 space-y-4 overflow-y-auto text-[13px]">
      <div className="p-3.5 rounded-xl bg-indigo-50/70 border border-indigo-100 text-indigo-900 leading-relaxed">
        全局偏好对所有项目生效，适合记录你长期的习惯（惯用材料搭配、出图比例、常用风格）；
        项目档案里的内容与它冲突时，以项目和本轮要求为准。智能体也可以在对话中用{' '}
        <code className="font-mono">remember(scope=&quot;global&quot;)</code> 追加条目。
      </div>

      <div>
        <div className="flex items-center justify-between mb-1.5">
          <label className="block font-medium text-secondary-ink">全局偏好（跨项目）</label>
          <div className="flex items-center gap-2">
            {savedAt && <span className="text-xs text-emerald-600">已保存 {savedAt}</span>}
            <button
              type="button"
              onClick={() => void loadPrefs()}
              title="重新读取文件"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line bg-surface text-xs text-muted-ink hover:bg-surface-hover cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>重读</span>
            </button>
            <button
              type="button"
              disabled={saving || loading}
              onClick={() => void savePrefs()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-shade-strong text-white text-xs disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-3 h-3" />
              <span>{saving ? '保存中…' : '保存'}</span>
            </button>
          </div>
        </div>
        <textarea
          value={prefs}
          onChange={(e) => {
            setPrefs(e.target.value)
            setPrefsDirty(true)
          }}
          rows={10}
          spellCheck={false}
          placeholder={'- 出图默认 16:9 横幅\n- 木作偏好浅色橡木，不用深色胡桃木\n- 汇报默认 12-16 页、素雅留白版式'}
          className="w-full px-3 py-2 rounded-lg border border-line font-mono leading-relaxed focus:border-brand outline-none resize-y"
        />
        <div className="mt-1 text-xs text-subtle-ink font-mono truncate">{prefsPath}</div>
        {error && <div className="mt-1 text-xs text-rose-600">读取/保存失败：{error}</div>}
      </div>

      <div className="rounded-xl border border-line p-3.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="font-semibold text-ink">全局造价单价库</div>
            <div className="text-xs text-subtle-ink mt-0.5">
              工程量报价时，如果本轮没有指定项目单价表，会自动套用这里的单价。
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={importing}
              onClick={() => void importLibrary()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
            >
              <Upload className="w-3 h-3" />
              <span>{importing ? '导入中…' : '导入单价表'}</span>
            </button>
            <button
              type="button"
              onClick={() => void window.designAgent.pricing.openFolder()}
              title="打开单价库所在文件夹"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
            >
              <FolderOpen className="w-3 h-3" />
              <span>打开位置</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <input
            type="text"
            value={regionInput}
            onChange={(e) => {
              setRegionInput(e.target.value)
              setMetaDirty(true)
            }}
            placeholder="适用地区（可选，如 北京 / 华东）"
            className="px-2.5 py-1.5 rounded-lg border border-line text-xs outline-none focus:border-brand"
          />
          <input
            type="text"
            value={dateInput}
            onChange={(e) => {
              setDateInput(e.target.value)
              setMetaDirty(true)
            }}
            placeholder="生效日期（可选，如 2026-11）"
            className="px-2.5 py-1.5 rounded-lg border border-line text-xs outline-none focus:border-brand"
          />
        </div>

        <div className="text-xs text-muted-ink leading-relaxed">
          {library?.exists ? (
            <>
              已载入 <strong className="text-ink">{library.itemCount}</strong> 条单价
              {library.region ? ` · 地区 ${library.region}` : ''}
              {library.effectiveDate ? ` · 生效 ${library.effectiveDate}` : ''}
              {library.currency ? ` · 币种 ${library.currency}` : ''}
              {library.updatedAt ? ` · 更新于 ${new Date(library.updatedAt).toLocaleString()}` : ''}
              {library.note ? <div className="text-subtle-ink mt-0.5">备注：{library.note}</div> : null}
            </>
          ) : (
            <>尚未导入单价表。支持直接导入 Excel（.xlsx，含「名称 + 单价」列）或 JSON 单价表。</>
          )}
        </div>
        {importMsg && <div className="text-xs text-brand">{importMsg}</div>}

        <PriceLibraryEditor onSaved={(stats) => setLibrary(stats)} />
      </div>
    </div>
  )
}
