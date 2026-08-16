import { useCallback, useState } from 'react'
import type { GraphNode } from '../types/graph.ts'
import { invokeCommand } from '../services/ipc.ts'

/**
 * The sidebar's node search box.
 *
 * `exploreSearchResult` deliberately lives in useGraphData instead: it replaces the
 * whole graph (graphData, cluster path, focus, expansion highlight) and only touches
 * `searchError` from here, so keeping it there needs one setter to cross the boundary
 * instead of seven.
 */
export function useNodeSearch(selectedId: number) {
  const [nodeSearch, setNodeSearch] = useState('')
  const [searchResults, setSearchResults] = useState<GraphNode[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)

  const runNodeSearch = useCallback(() => {
    const query = nodeSearch.trim()
    if (!query) {
      setSearchResults([])
      setSearchError(null)
      return
    }

    setSearching(true)
    setSearchError(null)
    invokeCommand<GraphNode[]>('search_nodes', { id: selectedId, query })
      .then(results => {
        setSearchResults(results)
        setSearching(false)
      })
      .catch(err => {
        setSearchError(String(err))
        setSearchResults([])
        setSearching(false)
      })
  }, [nodeSearch, selectedId])

  return {
    nodeSearch,
    setNodeSearch,
    searchResults,
    setSearchResults,
    searching,
    searchError,
    setSearchError,
    runNodeSearch,
  }
}
