import React from 'react'
import { ErrorBoundary } from '../ErrorBoundary'
import { SkeletonLines } from '../ui/EmptyState'

const ReviewWorkbenchPanel = React.lazy(() =>
  import('../ReviewWorkbenchPanel').then((m) => ({ default: m.ReviewWorkbenchPanel }))
)

interface ReviewTabProps {
  rootDir?: string
  activeTaskId?: string | null
  onSelectPreview: (path: string, title: string) => void
}

export const ReviewTab: React.FC<ReviewTabProps> = ({
  rootDir,
  activeTaskId,
  onSelectPreview
}) => (
          <ErrorBoundary name="审图工作台">
            <React.Suspense fallback={<SkeletonLines rows={5} />}>
              <ReviewWorkbenchPanel
                rootDir={rootDir}
                activeTaskId={activeTaskId}
                onOpenPreview={onSelectPreview}
              />
            </React.Suspense>
          </ErrorBoundary>
)
