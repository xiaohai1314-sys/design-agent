import clsx from 'clsx'
import { Building2, FolderOpen, XCircle } from 'lucide-react'
import React from 'react'
import type {
  CalibrationBuildResult,
  CalibrationBuildingReport,
  CalibrationEvidenceComponent,
  CalibrationLayerTemplate
} from '@shared/ipc'
import { PlanReviewModal } from '../PlanReviewModal'
import { ModelViewerPanel } from '../ModelViewerPanel'
import type { GlbPreviewState } from './calibrationShared'

/**
 * Step 4: 异常导航与精细构件补全（楼层切换条 + 内嵌 PlanReviewModal）
 * 以及内置 3D 白模预览弹窗（复用 ModelViewerPanel）。
 */
export const CalibrationStep4: React.FC<{
  buildResult: CalibrationBuildResult
  report: CalibrationBuildingReport | null
  activeReviewFloor: { level: number; name: string; planPath: string; prepPath: string; backdropPath: string | null }
  setActiveReviewLevel: (v: number) => void
  reviewOverlayLevel: number | 'none'
  setReviewOverlayLevel: (v: number | 'none') => void
  reviewOverlaySegments: Array<[number, number, number, number]> | undefined
  reviewOverlayLabel: string | undefined
  templates: CalibrationLayerTemplate[]
  handleSaveTemplate: (name: string, roles: Record<string, string>) => Promise<void>
  reviewReloadKey: number
  busySetter: (v: string | null) => void
  flashToast: (msg: string) => void
  setError: (v: string | null) => void
  setReport: (r: CalibrationBuildingReport) => void
  /** 重新识别后同步刷新 Step 3 的草稿输入，避免退回 Step 3 仍显示旧层高/女儿墙 */
  syncDraftsFromReport: (r: CalibrationBuildingReport) => void
  setBuildResult: React.Dispatch<React.SetStateAction<CalibrationBuildResult | null>>
  bumpReviewReloadKey: () => void
  setStep: (s: 3) => void
}> = ({
  buildResult,
  report,
  activeReviewFloor,
  setActiveReviewLevel,
  reviewOverlayLevel,
  setReviewOverlayLevel,
  reviewOverlaySegments,
  reviewOverlayLabel,
  templates,
  handleSaveTemplate,
  reviewReloadKey,
  busySetter,
  flashToast,
  setError,
  setReport,
  syncDraftsFromReport,
  setBuildResult,
  bumpReviewReloadKey,
  setStep
}) => (
  <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
    {/* 楼层切换与相邻层叠看条 */}
    <div className="h-10 shrink-0 px-4 bg-surface-muted border-b border-line flex items-center justify-between gap-3 text-xs">
      <div className="flex items-center gap-1.5 overflow-x-auto">
        <span className="text-subtle-ink mr-1 shrink-0">精修楼层：</span>
        {buildResult.floorPlans.map((fp) => {
          const flMeta = report?.floors.find((f) => f.level === fp.level)
          const warnCnt = (flMeta?.low_conf_rooms ?? 0) + (flMeta?.warnings_count ?? 0)
          const active = fp.level === activeReviewFloor.level
          return (
            <button
              key={fp.level}
              type="button"
              onClick={() => setActiveReviewLevel(fp.level)}
              className={clsx(
                'px-2.5 py-1 rounded-lg text-xs flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors',
                active
                  ? 'bg-shade-strong text-white font-medium'
                  : 'bg-surface border border-line text-secondary-ink hover:bg-surface-hover'
              )}
            >
              <span>{fp.name}</span>
              {warnCnt > 0 && (
                <span className={clsx('px-1.5 rounded-full text-xs', active ? 'bg-amber-400 text-ink' : 'bg-amber-100 text-amber-800')}>
                  {warnCnt}
                </span>
              )}
            </button>
          )
        })}
      </div>
      {report && report.floors.length > 1 && (
        <label className="flex items-center gap-1.5 shrink-0 text-xs text-muted-ink">
          <span>半透明叠看参考层</span>
          <select
            value={String(reviewOverlayLevel)}
            onChange={(e) => setReviewOverlayLevel(e.target.value === 'none' ? 'none' : Number(e.target.value))}
            className="px-2 py-0.5 rounded border border-line-strong bg-surface text-xs"
          >
            <option value="none">关闭</option>
            {report.floors
              .filter((f) => f.level !== activeReviewFloor.level)
              .map((f) => (
                <option key={f.level} value={String(f.level)}>
                  {f.name} ({f.level}F)
                </option>
              ))}
          </select>
        </label>
      )}
    </div>

    <div className="flex-1 min-h-0 overflow-hidden">
      <PlanReviewModal
        key={`${activeReviewFloor.planPath}-${reviewReloadKey}`}
        embedded
        initialTab="issues"
        hint={`${activeReviewFloor.name} 精细校准（可修改墙/门窗样式/挑空/坡屋顶/室外台阶坡道）`}
        planPath={activeReviewFloor.planPath}
        prepPath={activeReviewFloor.prepPath}
        overlayWallSegments={reviewOverlaySegments}
        overlayLabel={reviewOverlayLabel}
        layerTemplates={templates}
        onSaveLayerTemplate={handleSaveTemplate}
        evidence={report?.evidence?.components.filter((item) => String(item.floor) === String(activeReviewFloor.level))}
        confirmLabel="保存本层精修并同步标准包"
        onConfirm={async (editedPlan) => {
          busySetter(`正在合入「${activeReviewFloor.name}」精修并重算关联构件…`)
          try {
            const res = await window.designAgent.calibration.reviseFloor({
              planPath: activeReviewFloor.planPath,
              buildingPath: buildResult.isBuilding ? buildResult.outputPath : undefined,
              level: activeReviewFloor.level,
              editedPlan
            })
            if (res.report) {
              setReport(res.report)
              syncDraftsFromReport(res.report)
            }
            if (res.warnings?.length) setError(res.warnings.join('；'))
            setBuildResult((prev) =>
              prev
                ? {
                    ...prev,
                    floorPlans: prev.floorPlans.map((fp) =>
                      fp.level === activeReviewFloor.level
                        ? { ...fp, prepPath: res.prepPath, backdropPath: res.backdropPath }
                        : fp
                    )
                  }
                : prev
            )
            bumpReviewReloadKey()
            flashToast(`已保存「${activeReviewFloor.name}」精修结果，可点击右上角「发送到 AI 建模」`)
          } finally {
            busySetter(null)
          }
        }}
        onReextract={async (layers) => {
          busySetter(`正在按新图层重新识别「${activeReviewFloor.name}」…`)
          try {
            const res = await window.designAgent.calibration.reextractFloor({
              planPath: activeReviewFloor.planPath,
              buildingPath: buildResult.isBuilding ? buildResult.outputPath : undefined,
              level: activeReviewFloor.level,
              layers
            })
            if (res.report) {
              setReport(res.report)
              syncDraftsFromReport(res.report)
            }
            if (res.warnings?.length) setError(res.warnings.join('；'))
            setBuildResult((prev) =>
              prev
                ? {
                    ...prev,
                    floorPlans: prev.floorPlans.map((fp) =>
                      fp.level === activeReviewFloor.level
                        ? { ...fp, prepPath: res.prepPath, backdropPath: res.backdropPath }
                        : fp
                    )
                  }
                : prev
            )
            bumpReviewReloadKey()
            flashToast(`已重新识别「${activeReviewFloor.name}」`)
          } finally {
            busySetter(null)
          }
        }}
        onCancel={async () => setStep(3)}
      />
    </div>
  </div>
)

/** 内置 3D 白模预览弹窗（复用 ModelViewerPanel：旋转/剖切/线框/测距/目录树） */
export const CalibrationGlbPreviewModal: React.FC<{
  glbPreview: GlbPreviewState
  onClose: () => void
  flashToast: (msg: string) => void
  rootDir?: string
  /** 构件证据台账：点击 GLB 门窗构件时显示来源卡 */
  evidence?: CalibrationEvidenceComponent[]
  /** 白模视口截图送 AI 画布 / 结构出图（与 2D 底图共用 App 层回调） */
  onSendToCanvas?: (p: { path: string; name: string }) => void
  onSendToStructureRender?: (p: { imagePath: string; name: string; summary: string }) => void
}> = (props) => {
  const [shot, setShot] = React.useState<{ path: string; name: string } | null>(null)
  return <CalibrationGlbPreviewModalInner {...props} shot={shot} setShot={setShot} />
}

const CalibrationGlbPreviewModalInner: React.FC<{
  glbPreview: GlbPreviewState
  onClose: () => void
  flashToast: (msg: string) => void
  rootDir?: string
  evidence?: CalibrationEvidenceComponent[]
  onSendToCanvas?: (p: { path: string; name: string }) => void
  onSendToStructureRender?: (p: { imagePath: string; name: string; summary: string }) => void
  shot: { path: string; name: string } | null
  setShot: (s: { path: string; name: string } | null) => void
}> = ({ glbPreview, onClose, flashToast, rootDir, evidence, onSendToCanvas, onSendToStructureRender, shot, setShot }) => (
  <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-6">
    <div className="w-full h-full max-w-[1280px] max-h-[860px] bg-surface rounded-modal shadow-modal border border-line flex flex-col overflow-hidden">
      <div className="h-12 shrink-0 px-4 border-b border-line flex items-center justify-between gap-3 bg-surface">
        <div className="flex items-center gap-2 min-w-0">
          <Building2 className="w-4 h-4 text-brand shrink-0" />
          <span className="text-sm font-semibold text-ink truncate">{glbPreview.name}</span>
          <span className="text-xs text-subtle-ink shrink-0">
            {glbPreview.triangles.toLocaleString()} 三角面 · {(glbPreview.bytes / 1024).toFixed(0)} KB
          </span>
          {evidence && evidence.length > 0 && (
            <span className="text-[11px] text-brand-deep bg-brand-soft px-1.5 py-0.5 rounded shrink-0">
              点击门窗回查构件证据
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {shot && onSendToStructureRender && (
            <button
              type="button"
              onClick={() => {
                onSendToStructureRender({
                  imagePath: shot.path,
                  name: shot.name,
                  summary: `请以这张 ${glbPreview.name} 白模视口截图为结构约束，保持体块与透视不变，生成效果图：`
                })
                onClose()
              }}
              className="px-2.5 py-1.5 rounded-lg border border-brand text-xs text-brand hover:bg-surface-hover cursor-pointer"
            >
              截图送结构出图
            </button>
          )}
          {shot && onSendToCanvas && (
            <button
              type="button"
              onClick={() => {
                onSendToCanvas({ path: shot.path, name: shot.name })
                onClose()
              }}
              className="px-2.5 py-1.5 rounded-lg border border-line text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
            >
              截图送画布
            </button>
          )}
          <button
            type="button"
            onClick={() => void window.designAgent.shell.showItemInFolder(glbPreview.path)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-line bg-surface text-xs text-secondary-ink hover:bg-surface-hover cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>在文件夹中定位</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface-hover text-xs text-secondary-ink hover:bg-line cursor-pointer"
          >
            <XCircle className="w-3.5 h-3.5" />
            <span>关闭</span>
          </button>
        </div>
      </div>
      <div className="flex-1 min-h-0 relative">
        <ModelViewerPanel
          filePath={glbPreview.path}
          title={glbPreview.name}
          rootDir={rootDir}
          evidence={evidence}
          onAttachAnnotations={() => {
            flashToast('已保存标注，如需继续精修请点击右上角「发送到 AI 建模」')
          }}
          onAttachScreenshot={(att) => {
            setShot({ path: att.path, name: att.name })
            flashToast('已截取当前视口，可在右上角送结构出图或画布')
          }}
        />
      </div>
    </div>
  </div>
)
