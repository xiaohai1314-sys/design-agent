import clsx from 'clsx'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Compass,
  FileDown,
  FolderOpen,
  Info,
  LayoutGrid,
  Loader2,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Upload,
  XCircle
} from 'lucide-react'
import React from 'react'
import type { CalibrationInspectResult } from '@shared/ipc'
import { STEPS } from './calibrationShared'
import type { CalibrationStepProps } from './calibrationShared'

/**
 * CalibrationWorkbench 的头部导航条 + 全局错误 / Toast / 忙碌条。
 * 只渲染，不含状态机。
 */
export const CalibrationHeader: React.FC<
  CalibrationStepProps & {
    step: import('./calibrationShared').WizardStep
    selectedPlansCount: number
    hasBuildResult: boolean
    goToStep2: () => void
    setStep: (s: import('./calibrationShared').WizardStep) => void
    onBackToChat: () => void
    buildResultOutputPath: string | null
    onExportDxf: () => void
    onExportGlb: () => void
    onSendToAI: () => void
    /** 取消当前正在运行的校准任务 */
    onCancel?: () => void
    /** 把校准后的白模线稿送入 AI 画布（可选：仅在拿到校准结果时提供） */
    onSendToCanvas?: () => void
    /** 以校准后的白模线稿做结构锁定出图（可选） */
    onSendToStructureRender?: () => void
    /** 当前层缺少白模底图（review.json 无 image 或文件已丢失）：按钮置灰并说明原因，而非静默隐藏 */
    missingBackdrop?: boolean
  }
> = ({
  busyText,
  error,
  setError,
  step,
  selectedPlansCount,
  hasBuildResult,
  goToStep2,
  setStep,
  onBackToChat,
  buildResultOutputPath,
  onExportDxf,
  onExportGlb,
  onSendToAI,
  onCancel,
  onSendToCanvas,
  onSendToStructureRender,
  missingBackdrop
}) => (
  <>
    <header className="h-13 shrink-0 px-4 bg-surface border-b border-line flex items-center justify-between gap-3">
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={onBackToChat}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-muted-ink hover:text-ink hover:bg-surface-hover cursor-pointer shrink-0"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>返回对话</span>
        </button>
        <div className="h-4 w-px bg-line shrink-0" />
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-brand text-white flex items-center justify-center shrink-0">
            <Compass className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-ink truncate">图纸校准台 · 建模前处理与出图</div>
            <div className="text-xs text-subtle-ink truncate">把原始 CAD 洗成毫米级精准数据包，可送 AI / SketchUp 建模，也可直接出效果图或送到 AI 画布</div>
          </div>
        </div>
      </div>

      {/* 4 步进度条：窄窗保留可点击的数字步骤，不直接隐藏 */}
      <nav className="flex items-center gap-1 bg-surface-hover/90 p-1 rounded-xl overflow-x-auto">
        {STEPS.map((s) => {
          const enabled =
            s.id === 1 ||
            (s.id === 2 && selectedPlansCount > 0) ||
            ((s.id === 3 || s.id === 4) && hasBuildResult)
          const active = step === s.id
          const done = step > s.id && enabled
          return (
            <button
              key={s.id}
              type="button"
              disabled={!enabled}
              onClick={() => {
                if (s.id === 2) goToStep2()
                else setStep(s.id)
              }}
              title={s.title}
              className={clsx(
                'px-2.5 py-1.5 rounded-lg text-xs transition-all flex items-center gap-1.5 shrink-0',
                active
                  ? 'bg-surface text-brand font-semibold shadow-2xs'
                  : enabled
                    ? 'text-secondary-ink hover:bg-surface/70 cursor-pointer'
                    : 'text-subtle-ink cursor-not-allowed'
              )}
            >
              {done && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
              <span className="hidden min-[1360px]:inline">{s.title}</span>
              <span className="min-[1360px]:hidden">{s.id}</span>
            </button>
          )
        })}
      </nav>

      {/* 右侧产出操作 */}
      <div className="flex items-center gap-2 shrink-0">
        {buildResultOutputPath && (
          <>
            <button
              type="button"
              onClick={() => void window.designAgent.shell.showItemInFolder(buildResultOutputPath)}
              title={buildResultOutputPath}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>定位标准包</span>
            </button>
            <button
              type="button"
              onClick={onExportDxf}
              title="按 1F-WALL / 2F-DOOR 这样的标准图层导出 DXF，方便给其他软件接手"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
            >
              <FileDown className="w-3.5 h-3.5" />
              <span>导出 DXF</span>
            </button>
            <button
              type="button"
              onClick={onExportGlb}
              title="无需安装 SketchUp，生成标准 glTF 2.0 (.glb) 三维白模并在内置 3D 预览器中 360° 旋转、剖切检查"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
            >
              <Building2 className="w-3.5 h-3.5" />
              <span>3D 预览 / GLB</span>
            </button>
            {(onSendToStructureRender || missingBackdrop) && (
              <button
                type="button"
                disabled={!onSendToStructureRender}
                onClick={onSendToStructureRender}
                title={
                  onSendToStructureRender
                    ? '以校准后的白模线稿为结构参考，调用 render_with_structure 出效果图'
                    : '当前层缺少白模底图（review.json 无 image 或文件已丢失），无法送结构出图'
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-surface"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>结构出图</span>
              </button>
            )}
            {(onSendToCanvas || missingBackdrop) && (
              <button
                type="button"
                disabled={!onSendToCanvas}
                onClick={onSendToCanvas}
                title={
                  onSendToCanvas
                    ? '把校准后的白模线稿发送到 AI 画布继续编辑'
                    : '当前层缺少白模底图（review.json 无 image 或文件已丢失），无法发送到画布'
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-surface"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>发送到画布</span>
              </button>
            )}
            <button
              type="button"
              onClick={onSendToAI}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-brand text-white text-xs font-medium hover:bg-brand-hover shadow-2xs cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>发送到 AI 建模</span>
            </button>
          </>
        )}
      </div>
    </header>

    {/* 全局错误与 Toast 条 */}
    {error && (
      <div className="px-4 py-2 bg-rose-50 border-b border-rose-200 text-xs text-rose-700 flex items-center justify-between gap-2 shrink-0">
        <span className="truncate">{error}</span>
        <button type="button" onClick={() => setError(null)} className="text-rose-500 hover:text-rose-800 cursor-pointer">
          关闭
        </button>
      </div>
    )}
    {busyText && (
      <div className="px-4 py-1.5 bg-brand-soft border-b border-brand-border text-xs text-brand flex items-center gap-2 shrink-0">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        <span className="flex-1 truncate">{busyText}</span>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-brand-border bg-surface text-xs text-secondary-ink hover:text-rose-600 hover:border-rose-200 cursor-pointer shrink-0"
          >
            <XCircle className="w-3.5 h-3.5" />
            <span>取消</span>
          </button>
        )}
      </div>
    )}
  </>
)

/** Step 1: 体检与分幅（导入区 + 体检报告 + 图幅卡片网格 + 底部下一步） */
export const CalibrationStep1: React.FC<
  CalibrationStepProps & {
    inspectedFiles: CalibrationInspectResult[]
    frames: import('./calibrationShared').FrameSelectionItem[]
    thumbs: Record<string, string>
    dragOver: boolean
    setDragOver: (v: boolean) => void
    selectedPlansCount: number
    selectedElevsCount: number
    onPickFiles: () => void
    onDrop: (e: React.DragEvent<HTMLDivElement>) => void
    onRemoveFile: (filePath: string) => void
    onUpdateFrame: (key: string, patch: Partial<import('./calibrationShared').FrameSelectionItem>) => void
    goToStep2: () => void
  }
> = ({
  busyText,
  inspectedFiles,
  frames,
  thumbs,
  dragOver,
  setDragOver,
  selectedPlansCount,
  selectedElevsCount,
  onPickFiles,
  onDrop,
  onRemoveFile,
  onUpdateFrame,
  goToStep2
}) => (
  <div
    className="flex-1 min-h-0 flex flex-col overflow-hidden"
    onDragOver={(e) => {
      e.preventDefault()
      setDragOver(true)
    }}
    onDragLeave={() => setDragOver(false)}
    onDrop={(e) => onDrop(e)}
  >
    <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-5">
      {/* 导入区 */}
      <div
        className={clsx(
          'rounded-2xl border-2 border-dashed p-6 transition-all bg-surface flex flex-col sm:flex-row items-center justify-between gap-4',
          dragOver ? 'border-brand bg-brand-soft/60' : 'border-line-strong'
        )}
      >
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-brand-soft text-brand flex items-center justify-center shrink-0">
            <Upload className="w-5 h-5" />
          </div>
          <div>
            <div className="text-sm font-semibold text-ink">
              拖入或选择 DWG / DXF 施工图（支持单文件多图幅，或一次选入多层 + 立面/剖面）
            </div>
            <div className="text-xs text-subtle-ink mt-0.5">
              自动完成天正对象排雷、单位换算、图幅缩略图切分与平立剖分类；天正原图请先导出 T3 版本。
            </div>
          </div>
        </div>
        <button
          type="button"
          disabled={Boolean(busyText)}
          onClick={onPickFiles}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-shade-strong text-white text-xs font-medium hover:bg-shade-raised disabled:opacity-40 cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>添加 CAD 图纸</span>
        </button>
      </div>

      {/* 体检诊断报告 */}
      {inspectedFiles.length > 0 && (
        <section className="space-y-2.5">
          <div className="text-xs font-semibold text-secondary-ink flex items-center gap-2">
            <span>图纸体检报告</span>
            <span className="text-subtle-ink font-normal">已导入 {inspectedFiles.length} 份文件</span>
          </div>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
            {inspectedFiles.map((file) => (
              <div key={file.file} className="rounded-xl border border-line bg-surface p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-ink truncate" title={file.file}>
                      {file.name}
                    </div>
                    <div className="text-xs text-subtle-ink">
                      单位：{file.units} · 图幅 {file.frames.length} 个
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRemoveFile(file.file)}
                    className="p-1 rounded-md text-subtle-ink hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                    title="移除该图纸"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="space-y-1.5">
                  {file.checks.map((chk, idx) => (
                    <div
                      key={`${chk.code}-${idx}`}
                      className={clsx(
                        'rounded-lg px-2.5 py-1.5 text-xs flex items-start gap-2',
                        chk.severity === 'error'
                          ? 'bg-rose-50 text-rose-800 border border-rose-200'
                          : chk.severity === 'warn'
                            ? 'bg-amber-50 text-amber-800 border border-amber-200'
                            : chk.severity === 'info'
                              ? 'bg-sky-50 text-sky-800 border border-sky-200'
                              : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      )}
                    >
                      {chk.severity === 'error' ? (
                        <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-600" />
                      ) : chk.severity === 'warn' ? (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                      ) : chk.severity === 'info' ? (
                        <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-sky-600" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-600" />
                      )}
                      <div className="min-w-0">
                        <div className="font-medium">{chk.title}</div>
                        <div className="opacity-85 leading-relaxed">{chk.detail}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 图幅卡片网格 */}
      {frames.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-secondary-ink">
              候选图幅与角色分配（共 {frames.length} 幅 · 已选平面 {selectedPlansCount} 幅 · 立面/剖面 {selectedElevsCount} 幅）
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
            {frames.map((item) => (
              <div
                key={item.key}
                className={clsx(
                  'rounded-xl border bg-surface overflow-hidden transition-all flex flex-col',
                  item.selected && item.kind !== 'ignore'
                    ? 'border-brand ring-1 ring-brand-border shadow-2xs'
                    : 'border-line opacity-70'
                )}
              >
                <div className="h-36 bg-surface-muted border-b border-line flex items-center justify-center relative overflow-hidden p-2">
                  {thumbs[item.key] ? (
                    <img src={thumbs[item.key]} alt={item.info.label} className="max-w-full max-h-full object-contain" />
                  ) : (
                    <span className="text-xs text-subtle-ink">正在生成缩略图…</span>
                  )}
                  <label className="absolute top-2 left-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface/95 border border-line text-xs font-medium cursor-pointer shadow-2xs">
                    <input
                      type="checkbox"
                      checked={item.selected}
                      onChange={(e) => {
                        const checked = e.target.checked
                        onUpdateFrame(item.key, {
                          selected: checked,
                          kind: checked && item.kind === 'ignore' ? 'plan' : item.kind
                        })
                      }}
                    />
                    <span>{item.info.frame === '__full__' ? '整图' : item.info.frame}</span>
                  </label>
                  <span className="absolute bottom-1.5 right-2 px-1.5 py-0.5 rounded bg-shade-strong/75 text-white text-xs">
                    {(item.info.size_mm[0] / 1000).toFixed(1)}×{(item.info.size_mm[1] / 1000).toFixed(1)}m
                  </span>
                </div>
                <div className="p-3 space-y-2 flex-1 flex flex-col justify-between">
                  <div>
                    <div className="text-xs font-semibold text-ink truncate" title={item.info.label}>
                      {item.info.label}
                    </div>
                    <div className="text-xs text-subtle-ink truncate mt-0.5">
                      {item.fileName} · 图元 {item.info.entities} · 文字 {item.info.texts}
                    </div>
                    {(item.info.floor_label ||
                      item.info.drawing_no ||
                      item.info.revision ||
                      item.info.scale ||
                      item.info.date) && (
                      <div className="text-[11px] text-subtle-ink mt-1 flex flex-wrap gap-x-2 gap-y-0.5">
                        {item.info.floor_label && <span>楼层 {item.info.floor_label}</span>}
                        {item.info.drawing_no && <span>图号 {item.info.drawing_no}</span>}
                        {item.info.revision && <span>修订 {item.info.revision}</span>}
                        {item.info.scale && <span>比例 {item.info.scale}</span>}
                        {item.info.date && <span>日期 {item.info.date}</span>}
                      </div>
                    )}
                    {item.info.auto_selected && item.info.selection_reason && (
                      <div className="text-[11px] text-brand-deep mt-1 truncate" title={item.info.selection_reason}>
                        自动选择：{item.info.selection_reason}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={item.kind}
                      onChange={(e) => {
                        const nk = e.target.value as import('./calibrationShared').FrameSelectionItem['kind']
                        onUpdateFrame(item.key, { kind: nk, selected: nk !== 'ignore' })
                      }}
                      className="flex-1 px-2 py-1 rounded-lg border border-line-strong text-xs bg-surface"
                    >
                      <option value="plan">楼层平面</option>
                      <option value="elevation">立面图（校准）</option>
                      <option value="section">剖面图（校准）</option>
                      <option value="ignore">忽略（废稿/详图）</option>
                    </select>
                    {item.kind === 'plan' && (
                      <select
                        value={String(item.level)}
                        onChange={(e) => {
                          const v = e.target.value
                          const lv: number | 'roof' = v === 'roof' ? 'roof' : Number(v)
                          onUpdateFrame(item.key, { level: lv })
                        }}
                        className="w-20 px-1.5 py-1 rounded-lg border border-brand-border bg-brand-soft text-xs text-brand-deep font-medium"
                      >
                        {[-2, -1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => (
                          <option key={n} value={String(n)}>
                            {n < 0 ? `B${-n}` : `${n}F`}
                          </option>
                        ))}
                        <option value="roof">屋顶层</option>
                      </select>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>

    <footer className="h-13 shrink-0 px-5 bg-surface border-t border-line flex items-center justify-between text-xs">
      <div className="text-subtle-ink">
        {frames.length === 0
          ? '请先拖入或选择 DWG / DXF 图纸'
          : `已选 ${selectedPlansCount} 个楼层平面 + ${selectedElevsCount} 张立面/剖面校准图`}
      </div>
      <button
        type="button"
        disabled={selectedPlansCount === 0 || Boolean(busyText)}
        onClick={goToStep2}
        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand text-white font-medium hover:bg-brand-hover disabled:opacity-40 cursor-pointer"
      >
        <span>下一步：图层映射与悬停高亮</span>
        <ArrowRight className="w-3.5 h-3.5" />
      </button>
    </footer>
  </div>
)
