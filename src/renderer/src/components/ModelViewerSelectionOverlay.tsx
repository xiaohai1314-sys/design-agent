import React from 'react'
import type { CalibrationEvidenceComponent } from '@shared/ipc'
import type { GlbDesignAgentObject } from './glbObjectIndex'
import { OpeningEvidenceCard } from './OpeningEvidenceCard'
import { GlbMepObjectCard } from './GlbMepObjectCard'

/** 3D 视口右下角的选中构件浮层：门窗显示构件证据，机电构件显示碰撞记录。 */
export const ModelViewerSelectionOverlay: React.FC<{
  evidence: CalibrationEvidenceComponent | null
  mep: GlbDesignAgentObject | null
  onCloseEvidence: () => void
  onCloseMep: () => void
}> = ({ evidence, mep, onCloseEvidence, onCloseMep }) => {
  if (evidence) {
    return (
      <div className="absolute right-3 bottom-3 z-10 w-72 max-h-[60%] overflow-auto rounded-lg shadow-lg">
        <OpeningEvidenceCard component={evidence} onClose={onCloseEvidence} />
      </div>
    )
  }
  if (mep) {
    return (
      <div className="absolute right-3 bottom-3 z-10 w-80 max-h-[60%] overflow-auto">
        <GlbMepObjectCard record={mep} onClose={onCloseMep} />
      </div>
    )
  }
  return null
}
