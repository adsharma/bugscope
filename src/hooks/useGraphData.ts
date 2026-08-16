import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type {
  ClusterPathItem,
  Database,
  GraphData,
  GraphNode,
  GraphViewMode,
  LlmClusterNamingConfig,
} from '../types/graph.ts'
import { invokeCommand } from '../services/ipc.ts'
import {
  buildCommunityClusterLevels,
  getClusterPathForNode,
  parseClusterNodeId,
  realNodeIds,
} from '../graph/clusters.ts'
import { normalizeGraphData } from '../graph/normalize.ts'

// The only slice of the force-graph handle the fetch path touches. The ref itself still
// lives in App with the rest of the force-renderer paraphernalia.
interface ZoomableGraphHandle {
  zoomToFit: (durationMs: number) => void
}

interface UseGraphDataParams {
  databases: Database[]
  selectedId: number
  graphViewMode: GraphViewMode
  currentLlmClusterConfig: () => LlmClusterNamingConfig | null
  resetClusterNameRequests: () => void
  setError: Dispatch<SetStateAction<string | null>>
  setSearchError: Dispatch<SetStateAction<string | null>>
  graphRef: RefObject<ZoomableGraphHandle | null>
}

/**
 * Every graph payload the app displays, plus the operations that replace one.
 *
 * `clusterPath` / `clusterViewEnabled` live here rather than in useClusterNavigation:
 * three of the loaders below reset them, and useClusterNavigation cannot be called
 * before this hook because it needs the normalized graph this hook produces. Owning the
 * state here keeps every loader's dependency array free of foreign setters;
 * useClusterNavigation receives the path and its setter as arguments instead.
 */
export function useGraphData({
  databases,
  selectedId,
  graphViewMode,
  currentLlmClusterConfig,
  resetClusterNameRequests,
  setError,
  setSearchError,
  graphRef,
}: UseGraphDataParams) {
  const [graphData, setGraphData] = useState<GraphData>({ nodes: [], links: [] })
  const [schemaGraphData, setSchemaGraphData] = useState<GraphData>({ nodes: [], links: [] })
  const [schemaGraphDatabaseId, setSchemaGraphDatabaseId] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [schemaLoading, setSchemaLoading] = useState(false)
  const [schemaError, setSchemaError] = useState<string | null>(null)
  const [clusterPath, setClusterPath] = useState<ClusterPathItem[]>([])
  const [clusterViewEnabled, setClusterViewEnabled] = useState(true)
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null)
  const [lastExpandedNodeIds, setLastExpandedNodeIds] = useState<Set<string>>(() => new Set())

  // Written synchronously by the query box's onChange/Reset handlers, because the
  // 3-second debounce timer reads it at fire time — an effect-based mirror would land
  // too late. See useLatest for why that helper must not be retrofitted here.
  const customQueryRef = useRef<string>('')
  const graphRequestInFlightRef = useRef<string | null>(null)

  const fetchGraphData = useCallback(() => {
    if (databases.length === 0) {
      resetClusterNameRequests()
      setGraphData({ nodes: [], links: [] })
      return
    }
    setLoading(true)
    setError(null)

    const query = customQueryRef.current.trim()
    const llmConfig = currentLlmClusterConfig()
    const requestKey = JSON.stringify({
      id: selectedId,
      query,
      llmConfig,
    })
    if (graphRequestInFlightRef.current === requestKey) {
      console.info('Graph fetch skipped: identical request is already in flight', {
        id: selectedId,
        queryMode: query ? 'custom' : 'default',
        llmClusterNaming: Boolean(llmConfig),
        model: llmConfig?.model,
        endpoint: llmConfig?.endpoint,
      })
      return
    }
    graphRequestInFlightRef.current = requestKey
    const finishGraphFetch = () => {
      if (graphRequestInFlightRef.current === requestKey) {
        graphRequestInFlightRef.current = null
      }
      setLoading(false)
    }
    console.info('Graph fetch started', {
      id: selectedId,
      queryMode: query ? 'custom' : 'default',
      llmClusterNaming: Boolean(llmConfig),
      model: llmConfig?.model,
      endpoint: llmConfig?.endpoint,
    })
    if (query) {
      invokeCommand<GraphData>('execute_query', { id: selectedId, query, llmConfig })
        .then(data => {
          console.info('Graph cluster debug:', data.clusterDebug)
          resetClusterNameRequests()
          setGraphData(data)
          setLastExpandedNodeIds(new Set())
          setClusterPath([])
          setFocusedNodeId(null)
          finishGraphFetch()
          setTimeout(() => {
            if (graphRef.current) {
              graphRef.current.zoomToFit(400)
            }
          }, 500)
        })
        .catch(err => {
          console.error('Graph fetch failed', err)
          setError(String(err))
          finishGraphFetch()
        })
    } else {
      invokeCommand<GraphData>('get_graph', { id: selectedId, llmConfig })
        .then(data => {
          console.info('Graph cluster debug:', data.clusterDebug)
          resetClusterNameRequests()
          setGraphData(data)
          setLastExpandedNodeIds(new Set())
          setClusterPath([])
          setFocusedNodeId(null)
          finishGraphFetch()
          setTimeout(() => {
            if (graphRef.current) {
              graphRef.current.zoomToFit(400)
            }
          }, 500)
        })
        .catch(err => {
          console.error('Graph fetch failed', err)
          setError(String(err))
          finishGraphFetch()
        })
    }
  }, [selectedId, databases.length, currentLlmClusterConfig, resetClusterNameRequests, setError, graphRef])

  const fetchSchemaGraphData = useCallback((force = false) => {
    if (databases.length === 0) {
      setSchemaGraphData({ nodes: [], links: [] })
      setSchemaGraphDatabaseId(null)
      return
    }
    if (!force && schemaGraphDatabaseId === selectedId && schemaGraphData.nodes.length > 0) {
      return
    }

    setSchemaLoading(true)
    setSchemaError(null)
    invokeCommand<GraphData>('get_schema_graph', { id: selectedId })
      .then(data => {
        setSchemaGraphData(data)
        setSchemaGraphDatabaseId(selectedId)
        setSchemaLoading(false)
      })
      .catch(err => {
        setSchemaError(String(err))
        setSchemaGraphData({ nodes: [], links: [] })
        setSchemaGraphDatabaseId(null)
        setSchemaLoading(false)
      })
  }, [databases.length, schemaGraphData.nodes.length, schemaGraphDatabaseId, selectedId])

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    fetchGraphData()
  }, [fetchGraphData])
  /* eslint-enable react-hooks/set-state-in-effect */

  const exploreSearchResult = useCallback((node: GraphNode) => {
    setLoading(true)
    setError(null)
    setSearchError(null)
    invokeCommand<GraphData>('get_node_neighborhood', {
      id: selectedId,
      nodeId: node.id,
      llmConfig: currentLlmClusterConfig(),
    })
      .then(data => {
        const normalized = normalizeGraphData(data)
        const levels = buildCommunityClusterLevels(normalized)
        resetClusterNameRequests()
        setGraphData(data)
        setClusterViewEnabled(levels.length > 0)
        setClusterPath(getClusterPathForNode(normalized, levels, node.id))
        setFocusedNodeId(node.id)
        setLastExpandedNodeIds(new Set([node.id]))
        setLoading(false)
      })
      .catch(err => {
        setError(String(err))
        setLoading(false)
      })
  }, [selectedId, currentLlmClusterConfig, resetClusterNameRequests, setError, setSearchError])

  const handleNodeClick = useCallback((nodeId: string) => {
    const node = graphData.nodes.find(item => item.id === nodeId)
    if (!node?.expansionKind || node.expansionKind !== 'node' || !node.expandNodeId) return
    const expandedNodeId = node.expandNodeId

    setLoading(true)
    setError(null)
    invokeCommand<GraphData>('expand_node', {
      id: selectedId,
      nodeId: expandedNodeId,
      visibleNodeIds: graphData.nodes.map(item => item.id),
      offset: node.offset ?? 0,
      llmConfig: currentLlmClusterConfig(),
    })
      .then(data => {
        const beforeNodeIds = realNodeIds(graphData.nodes)
        const highlightedNodeIds = realNodeIds(data.nodes)
        const normalized = normalizeGraphData(data)
        const levels = buildCommunityClusterLevels(normalized)

        beforeNodeIds.forEach(id => {
          highlightedNodeIds.delete(id)
        })
        resetClusterNameRequests()
        setGraphData(data)
        setLastExpandedNodeIds(highlightedNodeIds)
        setClusterPath(getClusterPathForNode(normalized, levels, expandedNodeId))
        setFocusedNodeId(expandedNodeId)
        setLoading(false)
      })
      .catch(err => {
        setError(String(err))
        setLoading(false)
      })
  }, [graphData, selectedId, currentLlmClusterConfig, resetClusterNameRequests, setError])

  const handleVisibleNodeClick = useCallback((nodeId: string) => {
    if (graphViewMode === 'schema') return
    const clusterNode = parseClusterNodeId(nodeId)
    if (clusterNode) {
      setClusterViewEnabled(true)
      setClusterPath(path => {
        const parentIndex = path.findIndex(item => item.level <= clusterNode.level)
        const basePath = parentIndex === -1 ? path : path.slice(0, parentIndex)
        return [...basePath, clusterNode]
      })
      return
    }
    handleNodeClick(nodeId)
  }, [graphViewMode, handleNodeClick])

  return {
    graphData,
    setGraphData,
    schemaGraphData,
    loading,
    schemaLoading,
    schemaError,
    setSchemaError,
    clusterPath,
    setClusterPath,
    clusterViewEnabled,
    setClusterViewEnabled,
    focusedNodeId,
    setFocusedNodeId,
    lastExpandedNodeIds,
    customQueryRef,
    fetchGraphData,
    fetchSchemaGraphData,
    exploreSearchResult,
    handleVisibleNodeClick,
  }
}
