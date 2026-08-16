import { useEffect, useState } from 'react'
import type { GraphViewMode } from '../types/graph.ts'

export type RendererKind = 'sigma' | 'force'

/**
 * Presentation-only state: nothing here triggers a fetch, it only changes how the
 * current data is drawn.
 */
export function useViewSettings() {
  const [graphViewMode, setGraphViewMode] = useState<GraphViewMode>('data')
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [darkMode, setDarkMode] = useState(true)
  const [renderer, setRenderer] = useState<RendererKind>('sigma')
  const [displayColumnsByLabel, setDisplayColumnsByLabel] = useState<Record<string, string>>({})

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', darkMode ? 'dark' : 'light')
  }, [darkMode])

  return {
    graphViewMode,
    setGraphViewMode,
    sidebarOpen,
    setSidebarOpen,
    darkMode,
    setDarkMode,
    renderer,
    setRenderer,
    displayColumnsByLabel,
    setDisplayColumnsByLabel,
  }
}
