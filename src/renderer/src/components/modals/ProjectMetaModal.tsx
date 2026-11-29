import { useEffect, useState } from 'react'
import { LoaderCircle, Plus, Trash2, X } from 'lucide-react'
import type { ProjectMeta } from '@shared/ipc'
import {
  applyMetaToProfile,
  applySchemeSnapshot,
  profileToMeta,
  snapshotProfileForScheme,
  type ProjectMaterial,
  type ProjectProfile,
  type ProjectRoom,
  type ProjectScheme
} from '@shared/projectProfile'

export interface ProjectMetaModalProps {
  target: { id: string; name: string }
  onClose: () => void
}

function splitLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

/** 项目档案编辑弹窗：直接编辑 project.json（与 AI 的 project_profile 工具同一份文件） */
export function ProjectMetaModal({ target, onClose }: ProjectMetaModalProps): React.JSX.Element {
  const [profile, setProfile] = useState<ProjectProfile | null>(null)
  const [meta, setMeta] = useState<ProjectMeta>({})
  const [heightMm, setHeightMm] = useState('')
  const [styleDirection, setStyleDirection] = useState('')
  const [styleKeywords, setStyleKeywords] = useState('')
  const [rooms, setRooms] = useState<ProjectRoom[]>([])
  const [materials, setMaterials] = useState<ProjectMaterial[]>([])
  const [constraintsText, setConstraintsText] = useState('')
  const [rejectedText, setRejectedText] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [schemes, setSchemes] = useState<ProjectScheme[]>([])
  const [activeScheme, setActiveScheme] = useState<string | undefined>(undefined)
  const [schemeName, setSchemeName] = useState('')
  const [schemeMsg, setSchemeMsg] = useState<string | null>(null)

  const hydrate = (loaded: ProjectProfile): void => {
    setProfile(loaded)
    setMeta(profileToMeta(loaded))
    setHeightMm(loaded.storey_height_mm !== undefined ? String(loaded.storey_height_mm) : '')
    setStyleDirection(loaded.style?.direction ?? '')
    setStyleKeywords((loaded.style?.keywords ?? []).join('、'))
    setRooms(loaded.rooms ?? [])
    setMaterials(loaded.materials ?? [])
    setConstraintsText((loaded.constraints ?? []).join('\n'))
    setRejectedText((loaded.rejected ?? []).join('\n'))
    setSchemes(loaded.schemes ?? [])
    setActiveScheme(loaded.active_scheme)
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    window.designAgent.projects
      .readProfile(target.id)
      .then((loaded) => {
        if (!cancelled) hydrate(loaded)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [target.id])

  /** 把当前表单组装成一份完整档案（AI 维护的决策、方案列表原样保留） */
  const buildEditedProfile = (): ProjectProfile | null => {
    if (!profile) return null
    const next = applyMetaToProfile(profile, meta)
    const height = Number(heightMm)
    if (Number.isFinite(height) && height > 0) next.storey_height_mm = height
    else delete next.storey_height_mm
    const direction = styleDirection.trim()
    const keywords = styleKeywords
      .split(/[、,，]/)
      .map((k) => k.trim())
      .filter(Boolean)
    next.style = {
      ...(profile.style ?? {}),
      ...(direction ? { direction } : {}),
      ...(keywords.length > 0 ? { keywords } : {})
    }
    if (!direction) delete next.style.direction
    if (keywords.length === 0) delete next.style.keywords
    next.rooms = rooms.filter((room) => room.name.trim()).map((room) => ({
      ...room,
      name: room.name.trim(),
      ...(room.area_m2 !== undefined && !Number.isFinite(room.area_m2) ? { area_m2: undefined } : {})
    }))
    next.materials = materials
      .filter((m) => m.item.trim())
      .map((m) => ({ ...m, item: m.item.trim(), spec: m.spec.trim() }))
    const constraints = splitLines(constraintsText)
    const rejected = splitLines(rejectedText)
    if (constraints.length > 0) next.constraints = constraints
    else delete next.constraints
    if (rejected.length > 0) next.rejected = rejected
    else delete next.rejected
    next.schemes = schemes
    if (activeScheme) next.active_scheme = activeScheme
    else delete next.active_scheme
    return next
  }

  const persist = async (next: ProjectProfile): Promise<void> => {
    const saved = await window.designAgent.projects.saveProfile(target.id, next)
    hydrate(saved)
  }

  const save = async (): Promise<void> => {
    const next = buildEditedProfile()
    if (!next) return
    setSaving(true)
    setError(null)
    try {
      await window.designAgent.projects.saveProfile(target.id, next)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const saveAsScheme = async (): Promise<void> => {
    const next = buildEditedProfile()
    const name = schemeName.trim()
    if (!next || !name) {
      setSchemeMsg('请先填写方案名')
      return
    }
    setSchemeMsg(null)
    try {
      const existing = schemes.find((scheme) => scheme.name === name)
      const id = existing ? existing.id : `S${schemes.length + 1}`
      const scheme: ProjectScheme = {
        id,
        name,
        created_at: new Date().toISOString(),
        profile: snapshotProfileForScheme(next)
      }
      const nextSchemes = existing ? schemes.map((item) => (item.id === id ? scheme : item)) : [...schemes, scheme]
      await persist({ ...next, schemes: nextSchemes, active_scheme: id })
      setSchemeName('')
      setSchemeMsg(`已保存方案「${name}」`)
    } catch (err) {
      setSchemeMsg(err instanceof Error ? err.message : String(err))
    }
  }

  const switchScheme = async (scheme: ProjectScheme): Promise<void> => {
    const next = buildEditedProfile()
    if (!next) return
    try {
      await persist({ ...applySchemeSnapshot(next, scheme.profile), schemes, active_scheme: scheme.id })
      setSchemeMsg(`已切换到方案「${scheme.name}」`)
    } catch (err) {
      setSchemeMsg(err instanceof Error ? err.message : String(err))
    }
  }

  const deleteScheme = async (scheme: ProjectScheme): Promise<void> => {
    const next = buildEditedProfile()
    if (!next) return
    try {
      await persist({
        ...next,
        schemes: schemes.filter((item) => item.id !== scheme.id),
        ...(activeScheme === scheme.id ? { active_scheme: undefined } : {})
      })
      setSchemeMsg(`已删除方案「${scheme.name}」`)
    } catch (err) {
      setSchemeMsg(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4">
      <div className="w-full max-w-3xl rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-200">
          <div className="text-xs font-semibold text-zinc-900">
            项目档案：{target.name}（自动注入本项目所有对话）
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-zinc-400 hover:text-zinc-700 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          <div className="rounded-lg bg-blue-50/70 border border-blue-100 px-3 py-2 text-[11px] text-blue-900 leading-relaxed">
            这份档案就是 AI 维护的 <code className="font-mono">project.json</code>：这里改过的内容会同步给后续对话，
            建模、出图与规范核查都以它为准。已确认决策、平面数据文件等由 AI 维护的字段不会在这里被改动。
          </div>

          {!loading && (
            <section className="space-y-2 rounded-xl border border-zinc-200 p-3">
              <div className="flex items-center justify-between">
                <div className="font-semibold text-zinc-900">方案分支</div>
                <span className="text-[10px] text-zinc-400">同一项目下的多个候选方案，共享项目决策</span>
              </div>
              {schemes.length === 0 && (
                <div className="text-[11px] text-zinc-400">
                  还没有方案。把当前档案存成一个命名方案，改完再存一个，就能在方案之间切换和对比。
                </div>
              )}
              <div className="space-y-1.5">
                {schemes.map((scheme) => (
                  <div
                    key={scheme.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200 px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-zinc-900 truncate">
                        {activeScheme === scheme.id && <span className="text-emerald-600 mr-1">●</span>}
                        {scheme.id} {scheme.name}
                      </div>
                      <div className="text-[10px] text-zinc-400 truncate">
                        {scheme.profile.total_area_m2 !== undefined
                          ? `${scheme.profile.total_area_m2}㎡`
                          : scheme.profile.area_text || ''}
                        {scheme.profile.rooms?.length ? ` · ${scheme.profile.rooms.length} 个房间` : ''}
                        {scheme.note ? ` · ${scheme.note}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={activeScheme === scheme.id}
                        onClick={() => void switchScheme(scheme)}
                        className="px-2 py-1 rounded-md border border-zinc-200 bg-white text-[10.5px] text-zinc-700 hover:bg-zinc-50 disabled:opacity-40 cursor-pointer"
                      >
                        切换
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteScheme(scheme)}
                        className="px-2 py-1 rounded-md border border-rose-200 bg-white text-[10.5px] text-rose-600 hover:bg-rose-50 cursor-pointer"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={schemeName}
                  onChange={(e) => setSchemeName(e.target.value)}
                  placeholder="新方案名，如「两房朝南」「造价优先」"
                  className="flex-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={() => void saveAsScheme()}
                  className="px-2.5 py-1.5 rounded-lg bg-zinc-900 text-white text-[11px] hover:bg-zinc-800 cursor-pointer"
                >
                  保存当前为方案
                </button>
              </div>
              {schemeMsg && <div className="text-[11px] text-blue-700">{schemeMsg}</div>}
            </section>
          )}

          {loading ? (
            <div className="flex items-center gap-2 text-zinc-400">
              <LoaderCircle className="w-4 h-4 animate-spin" />
              <span>正在读取项目档案…</span>
            </div>
          ) : (
            <>
              <section className="space-y-2">
                <div className="font-semibold text-zinc-900">基本信息</div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="block font-medium text-zinc-700 mb-1">所属领域</span>
                    <input
                      type="text"
                      value={meta.domain ?? ''}
                      onChange={(e) => setMeta({ ...meta, domain: e.target.value })}
                      placeholder="如 室内工装 / 住宅家装 / 建筑 / 景观"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="block">
                    <span className="block font-medium text-zinc-700 mb-1">项目类型</span>
                    <input
                      type="text"
                      value={meta.projectType ?? ''}
                      onChange={(e) => setMeta({ ...meta, projectType: e.target.value })}
                      placeholder="如 新中式茶室 / 商业展厅"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="block">
                    <span className="block font-medium text-zinc-700 mb-1">项目地区</span>
                    <input
                      type="text"
                      value={meta.region ?? ''}
                      onChange={(e) => setMeta({ ...meta, region: e.target.value })}
                      placeholder="如 北京（影响地方规范适配）"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="block">
                    <span className="block font-medium text-zinc-700 mb-1">面积</span>
                    <input
                      type="text"
                      value={meta.area ?? ''}
                      onChange={(e) => setMeta({ ...meta, area: e.target.value })}
                      placeholder="如 280㎡"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="block">
                    <span className="block font-medium text-zinc-700 mb-1">预算</span>
                    <input
                      type="text"
                      value={meta.budget ?? ''}
                      onChange={(e) => setMeta({ ...meta, budget: e.target.value })}
                      placeholder="如 60万 / 800000"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="block">
                    <span className="block font-medium text-zinc-700 mb-1">层高（mm）</span>
                    <input
                      type="number"
                      min={1500}
                      max={10000}
                      value={heightMm}
                      onChange={(e) => setHeightMm(e.target.value)}
                      placeholder="如 2900"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 outline-none focus:border-blue-500"
                    />
                  </label>
                </div>
                <label className="block">
                  <span className="block font-medium text-zinc-700 mb-1">任务书 / 客户核心要求</span>
                  <textarea
                    rows={3}
                    value={meta.brief ?? ''}
                    onChange={(e) => setMeta({ ...meta, brief: e.target.value })}
                    placeholder="填写客户明确的设计诉求、忌讳项或保留空间结构…"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 outline-none focus:border-blue-500 resize-y"
                  />
                </label>
              </section>

              <section className="space-y-2">
                <div className="font-semibold text-zinc-900">风格方向</div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="block font-medium text-zinc-700 mb-1">风格</span>
                    <input
                      type="text"
                      value={styleDirection}
                      onChange={(e) => setStyleDirection(e.target.value)}
                      placeholder="如 新中式"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="block">
                    <span className="block font-medium text-zinc-700 mb-1">关键词（顿号或逗号分隔）</span>
                    <input
                      type="text"
                      value={styleKeywords}
                      onChange={(e) => setStyleKeywords(e.target.value)}
                      placeholder="如 胡桃木、留白、温润"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 outline-none focus:border-blue-500"
                    />
                  </label>
                </div>
              </section>

              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="font-semibold text-zinc-900">房间清单</div>
                  <button
                    type="button"
                    onClick={() => setRooms([...rooms, { name: '' }])}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-zinc-200 bg-white text-[11px] text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>添加房间</span>
                  </button>
                </div>
                {rooms.length === 0 && (
                  <div className="text-[11px] text-zinc-400">
                    还没有房间数据。可用 AI 的 plan_extract 识别平面后自动同步，也可以在这里手动添加。
                  </div>
                )}
                <div className="space-y-1.5">
                  {rooms.map((room, index) => (
                    <div key={index} className="grid grid-cols-[1.4fr_0.7fr_1fr_auto] gap-1.5 items-center">
                      <input
                        type="text"
                        value={room.name}
                        onChange={(e) => {
                          const next = [...rooms]
                          next[index] = { ...room, name: e.target.value }
                          setRooms(next)
                        }}
                        placeholder="房间名，如 客厅"
                        className="px-2 py-1 rounded-md border border-zinc-200 outline-none focus:border-blue-500"
                      />
                      <input
                        type="number"
                        value={room.area_m2 ?? ''}
                        onChange={(e) => {
                          const value = e.target.value === '' ? undefined : Number(e.target.value)
                          const next = [...rooms]
                          next[index] = { ...room, area_m2: value }
                          setRooms(next)
                        }}
                        placeholder="面积㎡"
                        className="px-2 py-1 rounded-md border border-zinc-200 outline-none focus:border-blue-500"
                      />
                      <input
                        type="text"
                        value={room.function ?? ''}
                        onChange={(e) => {
                          const next = [...rooms]
                          next[index] = { ...room, function: e.target.value }
                          setRooms(next)
                        }}
                        placeholder="功能备注"
                        className="px-2 py-1 rounded-md border border-zinc-200 outline-none focus:border-blue-500"
                      />
                      <button
                        type="button"
                        onClick={() => setRooms(rooms.filter((_, i) => i !== index))}
                        className="p-1.5 rounded-md text-zinc-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="font-semibold text-zinc-900">主材</div>
                  <button
                    type="button"
                    onClick={() => setMaterials([...materials, { item: '', spec: '' }])}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-zinc-200 bg-white text-[11px] text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>添加主材</span>
                  </button>
                </div>
                {materials.length === 0 && <div className="text-[11px] text-zinc-400">还没有记录主材。</div>}
                <div className="space-y-1.5">
                  {materials.map((material, index) => (
                    <div key={index} className="grid grid-cols-[1fr_1.4fr_auto] gap-1.5 items-center">
                      <input
                        type="text"
                        value={material.item}
                        onChange={(e) => {
                          const next = [...materials]
                          next[index] = { ...material, item: e.target.value }
                          setMaterials(next)
                        }}
                        placeholder="主材，如 地面"
                        className="px-2 py-1 rounded-md border border-zinc-200 outline-none focus:border-blue-500"
                      />
                      <input
                        type="text"
                        value={material.spec}
                        onChange={(e) => {
                          const next = [...materials]
                          next[index] = { ...material, spec: e.target.value }
                          setMaterials(next)
                        }}
                        placeholder="规格，如 实木复合 15mm"
                        className="px-2 py-1 rounded-md border border-zinc-200 outline-none focus:border-blue-500"
                      />
                      <button
                        type="button"
                        onClick={() => setMaterials(materials.filter((_, i) => i !== index))}
                        className="p-1.5 rounded-md text-zinc-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              <section className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="block font-medium text-zinc-700 mb-1">硬约束（每行一条）</span>
                  <textarea
                    rows={4}
                    value={constraintsText}
                    onChange={(e) => setConstraintsText(e.target.value)}
                    placeholder={'如：\n主卧不小于 16㎡\n厨房必须封闭'}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 outline-none focus:border-blue-500 resize-y"
                  />
                </label>
                <label className="block">
                  <span className="block font-medium text-zinc-700 mb-1">已否决（每行一条）</span>
                  <textarea
                    rows={4}
                    value={rejectedText}
                    onChange={(e) => setRejectedText(e.target.value)}
                    placeholder={'如：\n不用大理石\n不要开放式厨房'}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 outline-none focus:border-blue-500 resize-y"
                  />
                </label>
              </section>
            </>
          )}

          {error && <div className="text-[11px] text-rose-600">保存失败：{error}</div>}
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-zinc-200 bg-zinc-50">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg text-xs border border-zinc-300 bg-white text-zinc-700 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={loading || saving}
            onClick={() => void save()}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
          >
            {saving ? '保存中…' : '保存项目档案'}
          </button>
        </div>
      </div>
    </div>
  )
}
