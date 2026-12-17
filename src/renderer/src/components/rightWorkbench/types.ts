export interface WorkbenchPreviewState {
  loading: boolean
  kind?: 'text' | 'image' | 'binary' | 'html'
  content?: string
  size?: number
  error?: string
  naturalWidth?: number
  naturalHeight?: number
}

export interface WorkbenchPreviewTarget {
  path: string
  title: string
  compareBeforePath?: string
  compareMode?: boolean
}
