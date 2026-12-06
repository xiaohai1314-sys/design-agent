import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { EyedropperOverlay } from './components/EyedropperOverlay'
import { initThemeFromCache } from './lib/theme'
import './styles/globals.css'

initThemeFromCache()

const isEyedropper = new URLSearchParams(window.location.search).get('eyedropper') === '1'

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    {isEyedropper ? (
      <EyedropperOverlay />
    ) : (
      <ErrorBoundary name="应用根">
        <App />
      </ErrorBoundary>
    )}
  </React.StrictMode>
)
