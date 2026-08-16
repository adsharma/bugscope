import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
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
import type { BirthAnchor } from '../graph/genealogy.ts'
import { normalizeGraphData } from '../graph/normalize.ts'

interface UseGraphDataParams {
  databases: Database[]
  selectedId: number
  graphViewMode: GraphViewMode
  currentLlmClusterConfig: () => LlmClusterNamingConfig | null
  resetClusterNameRequests: () => void
  setError: Dispatch<SetStateAction<string | null>>
  setSearchError: Dispatch<SetStateAction<string | null>>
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
  // --- picture identity (lib/swapClass.ts) -------------------------------------------------
  // Two counters, because "is this a different picture?" cannot be answered from the payload: the
  // LLM naming path replaces graphData with a graph that has the same nodes and different labels,
  // which is indistinguishable from a fresh load by identity and must not be treated as one.
  //   worldId     bumped by every load that produces a genuinely NEW graph.
  //   expansionId bumped by an expansion, which is a superset of the picture it replaces.
  // Neither is bumped by cluster naming, which is what makes it classify as an in-place edit.
  const [worldId, setWorldId] = useState(0)
  const [expansionId, setExpansionId] = useState(0)
  // The clicked expander and the nodes its expansion revealed. The hierarchy cannot express this
  // link (at the leaf rung no cluster is on screen to be anyone's parent), and it is the one the
  // eye expects: the new nodes come out of the "+7" the user just clicked.
  const [expansionAnchor, setExpansionAnchor] = useState<BirthAnchor | null>(null)

  // Written synchronously by the query box's onChange/Reset handlers, because the
  // 3-second debounce timer reads it at fire time — an effect-based mirror would land
  // too late. See useLatest for why that helper must not be retrofitted here.
  const customQueryRef = useRef<string>('')
  const graphRequestInFlightRef = useRef<string | null>(null)
  // The expansion equivalent, and the reason it exists: the graph view now stays MOUNTED and
  // interactive while an expansion is in flight (App no longer unmounts it on `loading`), so a
  // second click on another expander would fire a second expand_node against the same visible node
  // set and the two responses would race. Mirrors graphRequestInFlightRef; a ref, not state,
  // because the guard has to hold from the click that starts the request, not from the re-render.
  const expandInFlightRef = useRef(false)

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
          setWorldId(id => id + 1)            // a genuinely new picture: nothing on screen survives it
          setExpansionAnchor(null)
          setLastExpandedNodeIds(new Set())
          setClusterPath([])
          setFocusedNodeId(null)
          finishGraphFetch()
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
          setWorldId(id => id + 1)            // a genuinely new picture: nothing on screen survives it
          setExpansionAnchor(null)
          setLastExpandedNodeIds(new Set())
          setClusterPath([])
          setFocusedNodeId(null)
          finishGraphFetch()
        })
        .catch(err => {
          console.error('Graph fetch failed', err)
          setError(String(err))
          finishGraphFetch()
        })
    }
  }, [selectedId, databases.length, currentLlmClusterConfig, resetClusterNameRequests, setError])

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
        setWorldId(id => id + 1)              // a neighbourhood is a new world, not an edit of this one
        setExpansionAnchor(null)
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
    if (expandInFlightRef.current) return
    const expandedNodeId = node.expandNodeId

    expandInFlightRef.current = true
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
        setExpansionId(id => id + 1)
        // The nodes this expansion revealed are born out of the expander that was clicked — which
        // is `nodeId` (the expander's own id), not `expandedNodeId` (the node it hangs off).
        setExpansionAnchor({ id: nodeId, forIds: highlightedNodeIds })
        setLastExpandedNodeIds(highlightedNodeIds)
        // Only a drill has a path to rewrite. From the root ladder, leaving the path empty is what
        // makes an expansion a pure SUPERSET swap — the rung stays where it is, nothing dies but
        // the expander that was clicked, and the picture the user is looking at simply gains nodes.
        // (Rewriting it there would drill to the expanded node's cluster, killing the whole rest of
        // the graph as a side effect of clicking "+7".)
        setClusterPath(path => (path.length === 0 ? path : getClusterPathForNode(normalized, levels, expandedNodeId)))
        setFocusedNodeId(expandedNodeId)
        setLoading(false)
        expandInFlightRef.current = false
      })
      .catch(err => {
        setError(String(err))
        setLoading(false)
        expandInFlightRef.current = false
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
    worldId,
    expansionId,
    expansionAnchor,
    customQueryRef,
    fetchGraphData,
    fetchSchemaGraphData,
    exploreSearchResult,
    handleVisibleNodeClick,
  }
}
