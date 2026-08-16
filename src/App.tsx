import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import ForceGraph2D from 'react-force-graph-2d'
import type { GraphData as ForceGraphData } from 'react-force-graph-2d'
import { IcebugSigmaGraph, Sigma } from './vendor/sigma-runtime.js'
import type {
  ClusterPathItem,
  Database,
  GraphData,
  GraphNode,
  GraphViewMode,
  LlmClusterNameRequest,
  LlmClusterNameResult,
  LlmClusterNamingConfig,
  NormalizedGraphData,
} from './types/graph.ts'
import { buildLlmClusterConfig, invokeCommand } from './services/ipc.ts'
import {
  buildClusterDrillGraph,
  buildCommunityClusterLevels,
  getClusterLevel,
  getClusterPathForNode,
  getCoarsestClusterLevel,
  isClusterNode,
  isExpanderNode,
  nodeMatchesClusterPath,
  parseClusterNodeId,
  realNodeIds,
} from './graph/clusters.ts'
import { graphCsrArrays } from './graph/csr.ts'
import { AUTO_DISPLAY_COLUMN, getNodeClusterLabel, getNodeDisplayName, sampleLabels } from './graph/display.ts'
import { drawForceSchemaLinkLabel, drawSigmaEdgeLabel, drawSigmaLabel, drawSigmaNode } from './graph/draw.ts'
import { createInitialLayout } from './graph/initialLayout.ts'
import { expandSchemaSelfLinks, normalizeGraphData } from './graph/normalize.ts'
import { createFirstEncounterPalette, EDGE_COLOR_PALETTE, NODE_COLOR_PALETTE } from './graph/palette.ts'
import './App.css'

interface ForceGraphLink {
  label: string
}

type ForceGraphNodeObject = GraphNode & {
  x?: number
  y?: number
}

type ForceGraphLinkObject = ForceGraphLink & {
  source?: string | number | ForceGraphNodeObject
  target?: string | number | ForceGraphNodeObject
}

// What lives in the graph itself: structure and position. Node styling is applied per
// refresh by the nodeReducer instead, so label/color/size/highlight changes no longer
// rebuild the graph (and therefore no longer rebuild the renderer).
interface SigmaNodeAttributes extends Record<string, unknown> {
  x: number
  y: number
  nodeType: string
}

// What the nodeReducer hands back to sigma on every refresh.
interface SigmaNodeDisplayAttributes extends SigmaNodeAttributes {
  size: number
  color: string
  label: string
  hoverLabel: string
  isNewlyExpanded: boolean
}

interface SigmaEdgeAttributes extends Record<string, unknown> {
  size: number
  color: string
  label: string
  forceLabel: boolean
}

interface SigmaGraphViewProps {
  graphData: NormalizedGraphData
  labelNodeIds: Set<string>
  newlyExpandedNodeIds: Set<string>
  darkMode: boolean
  alwaysShowEdgeLabels: boolean
  getNodeDisplayName: (node: GraphNode) => string
  getNodeColor: (node: GraphNode) => string
  getNodeSize: (node: GraphNode) => number
  getEdgeColor: (label: string) => string
  onNodeClick: (nodeId: string) => void
}

// Canvas chrome colors. The theme-independent ones are constants; the two that follow
// the theme are resolved at draw time from the latest props, so a theme flip never has
// to rebuild the renderer.
const SIGMA_LABEL_TEXT_COLOR = '#111827'
const SIGMA_EXPANDED_TEXT_COLOR = '#111827'
const SIGMA_EXPANDED_BACKGROUND_COLOR = 'rgba(254, 243, 199, 0.96)'
const SIGMA_HOVER_TEXT_COLOR = '#111827'
const SIGMA_HOVER_BACKGROUND_COLOR = 'rgba(255, 255, 255, 0.98)'
const SIGMA_EDGE_LABEL_TEXT_COLOR = '#111827'

function sigmaLabelBackgroundColor(darkMode: boolean) {
  return darkMode ? 'rgba(248, 250, 252, 0.94)' : 'rgba(255, 255, 255, 0.9)'
}

function sigmaEdgeLabelBackgroundColor(darkMode: boolean) {
  return darkMode ? 'rgba(248, 250, 252, 0.92)' : 'rgba(255, 255, 255, 0.92)'
}

// DEV-only: one line per `new Sigma(...)`, so the browser checklist can prove the
// renderer is constructed exactly once per mount.
let sigmaConstructionCount = 0

function SigmaGraphView({ graphData, labelNodeIds, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, getNodeDisplayName, getNodeColor, getNodeSize, getEdgeColor, onNodeClick }: SigmaGraphViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const rendererRef = useRef<Sigma<SigmaNodeAttributes, SigmaEdgeAttributes> | null>(null)
  const hoveredEdgeRef = useRef<string | null>(null)

  // Only structural inputs rebuild the graph. `getEdgeColor` is listed because edge
  // styling is still baked into the graph, but the parent memoizes it with no
  // dependencies, so it never actually triggers a rebuild. Edges keep baked attributes
  // on purpose: an edgeReducer would visit edges in CSR order (grouped by source node),
  // which would change the order the edge palette hands out colors in.
  const { graph, nodesById } = useMemo(() => {
    const { positions } = createInitialLayout(graphData)
    const nodesById = new Map<string, GraphNode>()
    const nodes = graphData.nodes.map(node => {
      const position = positions[node.id] || { x: 0, y: 0 }
      nodesById.set(node.id, node)
      return {
        key: node.id,
        attributes: {
          x: position.x,
          y: position.y,
          nodeType: node.label,
        },
      }
    })

    const edgeCounts = new Map<string, number>()
    const edgeAttributes: SigmaEdgeAttributes[] = graphData.links.map(link => {
      const edgeLabel = link.label === 'more' ? '' : link.label || ''
      return {
        size: 1.8,
        color: getEdgeColor(link.label || 'edge'),
        label: edgeLabel,
        forceLabel: Boolean(edgeLabel),
      }
    })
    const edgeKeys: string[] = graphData.links.map((link, index) => {
      const pairKey = `${link.source}->${link.target}`
      const pairIndex = edgeCounts.get(pairKey) || 0
      edgeCounts.set(pairKey, pairIndex + 1)
      return `${pairKey}#${pairIndex}-${index}`
    })
    const csr = graphCsrArrays(graphData)

    const graph = new IcebugSigmaGraph<SigmaNodeAttributes, SigmaEdgeAttributes>({
      directed: true,
      nodes,
      csr: {
        indptr: csr.indptr,
        indices: csr.indices,
        edgeIds: csr.edgeIds,
      },
      edgeAttributes,
      edgeKeys,
    })

    return { graph, nodesById }
  }, [graphData, getEdgeColor])

  // Every input the renderer reads after construction lives here, so the reducers, the
  // draw callbacks and the event handlers can be registered once and still see current
  // values. (Generalizes the hoveredEdgeRef pattern this component already used.)
  const latestPropsRef = useRef({
    graph,
    nodesById,
    labelNodeIds,
    newlyExpandedNodeIds,
    darkMode,
    alwaysShowEdgeLabels,
    getNodeDisplayName,
    getNodeColor,
    getNodeSize,
    onNodeClick,
  })

  useEffect(() => {
    latestPropsRef.current = {
      graph,
      nodesById,
      labelNodeIds,
      newlyExpandedNodeIds,
      darkMode,
      alwaysShowEdgeLabels,
      getNodeDisplayName,
      getNodeColor,
      getNodeSize,
      onNodeClick,
    }
  }, [graph, nodesById, labelNodeIds, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, getNodeDisplayName, getNodeColor, getNodeSize, onNodeClick])

  // The renderer is built once per mount and killed on unmount. Nothing else recreates
  // it, so the camera survives styling changes, theme flips and cluster drills.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    if (import.meta.env.DEV) {
      sigmaConstructionCount += 1
      console.debug('[SigmaGraphView] new Sigma()', { constructions: sigmaConstructionCount })
    }

    const renderer = new Sigma(latestPropsRef.current.graph, container, {
      allowInvalidContainer: true,
      defaultEdgeType: 'arrow',
      enableEdgeEvents: true,
      labelColor: { color: SIGMA_LABEL_TEXT_COLOR },
      renderEdgeLabels: true,
      edgeLabelColor: { color: SIGMA_EDGE_LABEL_TEXT_COLOR },
      edgeLabelSize: 11,
      edgeLabelWeight: '600',
      labelRenderedSizeThreshold: 0,
      minCameraRatio: 0.03,
      maxCameraRatio: 12,
      nodeReducer: (node, data) => {
        const latest = latestPropsRef.current
        const graphNode = latest.nodesById.get(node)
        const displayName = graphNode ? latest.getNodeDisplayName(graphNode) : ''
        const display: SigmaNodeDisplayAttributes = {
          x: data.x,
          y: data.y,
          nodeType: data.nodeType,
          size: graphNode ? latest.getNodeSize(graphNode) : 1,
          color: !graphNode
            ? '#999'
            : isExpanderNode(graphNode)
              ? '#f59e0b'
              : latest.getNodeColor(graphNode),
          label: graphNode && (isExpanderNode(graphNode) || latest.labelNodeIds.has(node)) ? displayName : '',
          hoverLabel: displayName,
          isNewlyExpanded: latest.newlyExpandedNodeIds.has(node),
        }
        return display
      },
      defaultDrawEdgeLabel: (context, edgeData, sourceData, targetData) => {
        const latest = latestPropsRef.current
        drawSigmaEdgeLabel(
          context,
          { ...edgeData, label: edgeData.label ?? undefined },
          sourceData,
          targetData,
          hoveredEdgeRef.current,
          latest.alwaysShowEdgeLabels,
          SIGMA_EDGE_LABEL_TEXT_COLOR,
          sigmaEdgeLabelBackgroundColor(latest.darkMode),
        )
      },
      defaultDrawNodeLabel: (context, data) => {
        const isNewlyExpanded = Boolean(data.isNewlyExpanded)
        drawSigmaLabel(
          context,
          { ...data, label: data.label ?? undefined },
          isNewlyExpanded ? SIGMA_EXPANDED_TEXT_COLOR : SIGMA_LABEL_TEXT_COLOR,
          isNewlyExpanded
            ? SIGMA_EXPANDED_BACKGROUND_COLOR
            : sigmaLabelBackgroundColor(latestPropsRef.current.darkMode),
          isNewlyExpanded,
        )
      },
      defaultDrawNodeHover: (context, data) => {
        const labelData = {
          ...data,
          label: typeof data.hoverLabel === 'string' ? data.hoverLabel : data.label ?? undefined,
        }

        drawSigmaNode(context, labelData, Boolean(data.isNewlyExpanded))

        drawSigmaLabel(context, labelData, SIGMA_HOVER_TEXT_COLOR, SIGMA_HOVER_BACKGROUND_COLOR, true)
      },
    })
    rendererRef.current = renderer

    renderer.on('clickNode', ({ node }) => {
      latestPropsRef.current.onNodeClick(node)
    })
    renderer.on('enterEdge', ({ edge }) => {
      hoveredEdgeRef.current = edge
      renderer.refresh()
    })
    renderer.on('leaveEdge', () => {
      hoveredEdgeRef.current = null
      renderer.refresh()
    })

    return () => {
      renderer.kill()
      rendererRef.current = null
    }
  }, [])

  // Style changes re-run the reducers on the live renderer; a new graph is swapped in
  // through setGraph. Both keep the camera state the user left behind.
  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer) return

    if (renderer.getGraph() !== graph) {
      hoveredEdgeRef.current = null
      renderer.setGraph(graph)
      return
    }

    renderer.refresh()
  }, [graph, labelNodeIds, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, getNodeDisplayName, getNodeColor, getNodeSize])

  return <div ref={containerRef} className="sigma-canvas" />
}

function App() {
  const [databases, setDatabases] = useState<Database[]>([])
  const [selectedId, setSelectedId] = useState(0)
  const [graphData, setGraphData] = useState<GraphData>({ nodes: [], links: [] })
  const [schemaGraphData, setSchemaGraphData] = useState<GraphData>({ nodes: [], links: [] })
  const [schemaGraphDatabaseId, setSchemaGraphDatabaseId] = useState<number | null>(null)
  const [graphViewMode, setGraphViewMode] = useState<GraphViewMode>('data')
  const [loading, setLoading] = useState(false)
  const [schemaLoading, setSchemaLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [schemaError, setSchemaError] = useState<string | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [darkMode, setDarkMode] = useState(true)
  const [filePickerOpen, setFilePickerOpen] = useState(false)
  const [currentDir, setCurrentDir] = useState<string>('')
  const [dirs, setDirs] = useState<{ name: string; path: string; type: string }[]>([])
  const [files, setFiles] = useState<{ name: string; path: string; type: string }[]>([])
  const [parentDir, setParentDir] = useState<string>('')
  const [manualPath, setManualPath] = useState<string>('')
  const [pickerError, setPickerError] = useState<string | null>(null)
  const [customQuery, setCustomQuery] = useState<string>('')
  const [isCustomQuery, setIsCustomQuery] = useState(false)
  const [queryActivated, setQueryActivated] = useState(false)
  const [renderer, setRenderer] = useState<'sigma' | 'force'>('sigma')
  const [clusterPath, setClusterPath] = useState<ClusterPathItem[]>([])
  const [clusterViewEnabled, setClusterViewEnabled] = useState(true)
  const [nodeSearch, setNodeSearch] = useState('')
  const [searchResults, setSearchResults] = useState<GraphNode[]>([])
  const [displayColumnsByLabel, setDisplayColumnsByLabel] = useState<Record<string, string>>({})
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null)
  const [lastExpandedNodeIds, setLastExpandedNodeIds] = useState<Set<string>>(() => new Set())
  const [llmSettingsOpen, setLlmSettingsOpen] = useState(false)
  const [llmClusterConfig, setLlmClusterConfig] = useState<LlmClusterNamingConfig>({
    accessToken: '',
    endpoint: 'https://openrouter.ai',
    model: 'deepseek-v4-flash',
    sampleSize: 15,
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const graphRef = useRef<any>(null)
  const graphContainerRef = useRef<HTMLDivElement | null>(null)
  const [graphSize, setGraphSize] = useState({ width: 1, height: 1 })
  const customQueryRef = useRef<string>('')
  const llmClusterConfigRef = useRef<LlmClusterNamingConfig>(llmClusterConfig)
  const graphRequestInFlightRef = useRef<string | null>(null)
  const requestedClusterNameKeysRef = useRef<Set<string>>(new Set())
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const updateLlmClusterConfig = (patch: Partial<LlmClusterNamingConfig>) => {
    setLlmClusterConfig(current => {
      const next = { ...current, ...patch }
      llmClusterConfigRef.current = next
      return next
    })
  }

  const currentLlmClusterConfig = useCallback(() => buildLlmClusterConfig(llmClusterConfigRef.current), [])

  const resetClusterNameRequests = useCallback(() => {
    requestedClusterNameKeysRef.current.clear()
  }, [])

  const fetchDatabases = () => {
    Promise.all([
      invokeCommand<Database[]>('get_databases'),
      invokeCommand<number | null>('get_initial_database_id'),
    ])
      .then(([items, initialId]) => {
        setDatabases(items)
        if (typeof initialId === 'number') {
          setSelectedId(initialId)
        }
      })
      .catch(err => setError(String(err)))
  }

  const fetchDirectories = (dir: string) => {
    setPickerError(null)
    invokeCommand<{ current: string; parent: string; directories: { name: string; path: string; type: string }[]; files: { name: string; path: string; type: string }[] }>('get_directories', { path: dir || null })
      .then(data => {
        setCurrentDir(data.current || dir || '')
        setParentDir(data.parent || '')
        setDirs(data.directories || [])
        setFiles(data.files || [])
      })
      .catch(err => {
        setPickerError(String(err))
        setCurrentDir(dir || 'Failed to load')
        setDirs([])
        setFiles([])
      })
  }

  useEffect(() => {
    fetchDatabases()
  }, [])

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', darkMode ? 'dark' : 'light')
  }, [darkMode])

  useEffect(() => {
    const container = graphContainerRef.current
    if (!container) return

    const updateGraphSize = () => {
      const rect = container.getBoundingClientRect()
      const width = Math.max(1, Math.floor(rect.width))
      const height = Math.max(1, Math.floor(rect.height))
      setGraphSize(current => (
        current.width === width && current.height === height
          ? current
          : { width, height }
      ))
    }

    updateGraphSize()
    const observer = new ResizeObserver(updateGraphSize)
    observer.observe(container)
    window.addEventListener('resize', updateGraphSize)

    return () => {
      observer.disconnect()
      window.removeEventListener('resize', updateGraphSize)
    }
  }, [])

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
  }, [selectedId, databases.length, currentLlmClusterConfig, resetClusterNameRequests])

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

  const openFilePicker = () => {
    setManualPath('')
    setPickerError(null)
    fetchDirectories('')
    setFilePickerOpen(true)
  }

  const navigateToDir = (dir: string) => {
    fetchDirectories(dir)
  }

  const addDatabase = async (filePath: string) => {
    try {
      await invokeCommand('add_database', { filePath })
      fetchDatabases()
      setFilePickerOpen(false)
      setPickerError(null)
      setManualPath('')
    } catch (err) {
      setPickerError(String(err))
    }
  }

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
  }, [selectedId, currentLlmClusterConfig, resetClusterNameRequests])

  const colorMapRef = useRef(createFirstEncounterPalette(NODE_COLOR_PALETTE))
  const edgeColorMapRef = useRef(createFirstEncounterPalette(EDGE_COLOR_PALETTE))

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
  }, [graphData, selectedId, currentLlmClusterConfig, resetClusterNameRequests])

  const normalizedGraphData = useMemo(() => normalizeGraphData(graphData), [graphData])
  const normalizedSchemaGraphData = useMemo(() => normalizeGraphData(schemaGraphData), [schemaGraphData])
  const displayColumnOptions = useMemo(() => {
    const columnsByLabel = new Map<string, Set<string>>()
    graphData.nodes.forEach(node => {
      if (isExpanderNode(node) || isClusterNode(node)) return
      const propertyNames = Object.keys(node.properties || {})
      if (propertyNames.length === 0) return
      const columns = columnsByLabel.get(node.label) || new Set<string>()
      propertyNames.forEach(name => columns.add(name))
      columnsByLabel.set(node.label, columns)
    })

    return [...columnsByLabel.entries()]
      .map(([label, columns]) => ({
        label,
        columns: [...columns].sort((a, b) => a.localeCompare(b)),
      }))
      .sort((a, b) => a.label.localeCompare(b.label))
  }, [graphData.nodes])
  const getDisplayName = useCallback((node: GraphNode) => (
    getNodeDisplayName(node, displayColumnsByLabel)
  ), [displayColumnsByLabel])
  const clusterLevels = useMemo(() => buildCommunityClusterLevels(normalizedGraphData), [normalizedGraphData])
  const coarsestClusterLevel = useMemo(() => getCoarsestClusterLevel(clusterLevels), [clusterLevels])
  const currentClusterLevel = useMemo(() => {
    const parent = clusterPath[clusterPath.length - 1]
    const currentLevelNumber = parent ? parent.level - 1 : coarsestClusterLevel?.level
    return currentLevelNumber === undefined ? null : getClusterLevel(clusterLevels, currentLevelNumber)
  }, [clusterLevels, clusterPath, coarsestClusterLevel])
  const clusterBreadcrumbs = useMemo(() => clusterPath.map(pathItem => {
    const level = getClusterLevel(clusterLevels, pathItem.level)
    const cluster = level?.clusters.find(item => item.clusterId === pathItem.clusterId)
    return {
      ...pathItem,
      label: cluster?.label || `Cluster ${pathItem.clusterId}`,
      size: cluster?.size,
    }
  }), [clusterLevels, clusterPath])
  const visibleClusterPath = useMemo(() => (
    clusterPath.filter(pathItem => getClusterLevel(clusterLevels, pathItem.level))
  ), [clusterLevels, clusterPath])
  const visibleGraphData = useMemo(() => (
    clusterViewEnabled && clusterLevels.length > 0
      ? buildClusterDrillGraph(normalizedGraphData, clusterLevels, visibleClusterPath)
      : normalizedGraphData
  ), [clusterViewEnabled, clusterLevels, normalizedGraphData, visibleClusterPath])
  const visibleSchemaGraphData = useMemo(() => (
    expandSchemaSelfLinks(normalizedSchemaGraphData)
  ), [normalizedSchemaGraphData])
  const displayedGraphData = graphViewMode === 'schema' ? visibleSchemaGraphData : visibleGraphData
  const displayedGraphSourceData = graphViewMode === 'schema' ? schemaGraphData : graphData
  const displayedLoading = graphViewMode === 'schema' ? schemaLoading : loading
  const displayedError = graphViewMode === 'schema' ? schemaError : error

  useEffect(() => {
    resetClusterNameRequests()
  }, [displayColumnsByLabel, resetClusterNameRequests])

  useEffect(() => {
    const llmConfig = currentLlmClusterConfig()
    if (!llmConfig || !clusterViewEnabled || !currentClusterLevel) return

    const visibleClusterIds = visibleGraphData.nodes
      .filter(isClusterNode)
      .map(node => node.community)
      .filter((clusterId): clusterId is number => clusterId !== undefined)
    if (visibleClusterIds.length === 0) return

    const requests: LlmClusterNameRequest[] = []
    const currentPathKey = visibleClusterPath.map(item => `${item.level}:${item.clusterId}`).join('/')

    visibleClusterIds.forEach(clusterId => {
      const key = `${currentClusterLevel.level}:${clusterId}:${currentPathKey}`
      if (requestedClusterNameKeysRef.current.has(key)) return

      const labels = normalizedGraphData.nodes
        .filter((node, index) => (
          !isExpanderNode(node)
          && currentClusterLevel.membership[index] === clusterId
          && nodeMatchesClusterPath(clusterLevels, index, visibleClusterPath)
        ))
        .map(node => getNodeClusterLabel(node, displayColumnsByLabel))
      const sampledLabels = sampleLabels(labels, llmConfig.sampleSize)
      if (sampledLabels.length === 0) return

      requests.push({
        key,
        clusterId,
        labels: sampledLabels,
      })
    })

    if (requests.length === 0) return
    const cappedRequests = requests.slice(0, 24)
    requests.forEach(request => {
      requestedClusterNameKeysRef.current.add(request.key)
    })
    console.info('Visible cluster naming started', {
      requested: requests.length,
      sent: cappedRequests.length,
      level: currentClusterLevel.level,
      path: currentPathKey || 'root',
      model: llmConfig.model,
      endpoint: llmConfig.endpoint,
    })

    invokeCommand<LlmClusterNameResult[]>('name_visible_clusters', {
      llmConfig,
      clusters: cappedRequests,
    })
      .then(results => {
        const namesByKey = new Map(
          results
            .filter(result => result.name)
            .map(result => [result.key, result.name as string]),
        )
        console.info('Visible cluster naming finished', {
          requested: cappedRequests.length,
          named: namesByKey.size,
          errors: results.filter(result => result.error).length,
        })
        if (namesByKey.size === 0) return

        setGraphData(current => ({
          ...current,
          clusterLevels: current.clusterLevels?.map(level => (
            level.level !== currentClusterLevel.level
              ? level
              : {
                  ...level,
                  clusters: level.clusters.map(cluster => {
                    const key = `${level.level}:${cluster.clusterId}:${currentPathKey}`
                    const name = namesByKey.get(key)
                    return name ? { ...cluster, label: name } : cluster
                  }),
                }
          )),
        }))
      })
      .catch(err => {
        console.error('Visible cluster naming failed', err)
      })
  }, [
    clusterLevels,
    clusterViewEnabled,
    currentClusterLevel,
    currentLlmClusterConfig,
    displayColumnsByLabel,
    normalizedGraphData,
    visibleClusterPath,
    visibleGraphData.nodes,
  ])

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (clusterLevels.length === 0) {
      setClusterPath([])
      return
    }
    if (visibleClusterPath.length !== clusterPath.length) {
      setClusterPath(visibleClusterPath)
    }
  }, [clusterLevels.length, clusterPath, visibleClusterPath])
  /* eslint-enable react-hooks/set-state-in-effect */

  const forceGraphData = useMemo<ForceGraphData<GraphNode, ForceGraphLink>>(() => ({
    nodes: displayedGraphData.nodes.map(node => ({ ...node })),
    links: displayedGraphData.links.map(link => ({ ...link })),
  }), [displayedGraphData])

  useEffect(() => {
    if (renderer !== 'force' || !graphRef.current) return
    const linkForce = graphRef.current.d3Force('link') as {
      distance?: (distance: number | ((link: ForceGraphLinkObject) => number)) => unknown
    } | undefined
    linkForce?.distance?.(graphViewMode === 'schema' ? 150 : 40)
    graphRef.current.d3ReheatSimulation?.()
  }, [renderer, graphViewMode, forceGraphData])

  const nodeDegree = useMemo(() => {
    const degrees: Record<string, number> = {}
    displayedGraphData.nodes.forEach(n => degrees[n.id] = 0)
    displayedGraphData.links.forEach(link => {
      degrees[link.source] = (degrees[link.source] || 0) + 1
      degrees[link.target] = (degrees[link.target] || 0) + 1
    })
    return degrees
  }, [displayedGraphData])

  const maxDegree = useMemo(() => Math.max(1, ...Object.values(nodeDegree)), [nodeDegree])

  const topLabelNodeIds = useMemo(() => {
    return new Set(
      [
        ...lastExpandedNodeIds,
        ...[...displayedGraphData.nodes]
        .sort((a, b) => (nodeDegree[b.id] || 0) - (nodeDegree[a.id] || 0))
        .filter(node => !isExpanderNode(node))
        .slice(0, graphViewMode === 'schema' ? 12 : 5)
        .map(node => node.id),
        ...(focusedNodeId ? [focusedNodeId] : []),
      ]
    )
  }, [lastExpandedNodeIds, displayedGraphData.nodes, nodeDegree, focusedNodeId, graphViewMode])

  const getNodeColor = useCallback((node: GraphNode) => {
    const key = node.colorKey || (node.community === undefined ? node.label : `${node.label}:${node.community}`)
    return colorMapRef.current(key)
  }, [])

  const getEdgeColor = useCallback((label: string) => edgeColorMapRef.current(label), [])

  const getNodeSize = useCallback((node: GraphNode) => {
    if (node.expansionKind === 'cluster') {
      return Math.min(34, 5 + Math.sqrt(node.hiddenCount || 1) * 3)
    }
    const degree = nodeDegree[node.id] || 0
    return 4 + (degree / maxDegree) * 12
  }, [nodeDegree, maxDegree])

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

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const paintNode = useCallback((node: any, ctx: CanvasRenderingContext2D) => {
    const size = getNodeSize(node)
    const color = isExpanderNode(node) ? '#f59e0b' : getNodeColor(node)
    const highlighted = lastExpandedNodeIds.has(node.id)

    if (highlighted) {
      ctx.fillStyle = 'rgba(245, 158, 11, 0.22)'
      ctx.beginPath()
      ctx.arc(node.x, node.y, size + 7, 0, 2 * Math.PI)
      ctx.fill()
    }

    ctx.fillStyle = color
    ctx.beginPath()
    ctx.arc(node.x, node.y, size, 0, 2 * Math.PI)
    ctx.fill()

    ctx.strokeStyle = highlighted ? '#f59e0b' : darkMode ? '#222' : '#ddd'
    ctx.lineWidth = highlighted ? 3 : 1
    ctx.stroke()

    const displayName = getDisplayName(node)
    if ((isExpanderNode(node) || topLabelNodeIds.has(node.id)) && displayName) {
      const fontSize = 3
      ctx.font = `${fontSize}px Sans-Serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = highlighted ? '#f59e0b' : '#fff'

      const maxWidth = size * 1.6
      let label = displayName
      const measured = ctx.measureText(label)
      if (measured.width > maxWidth) {
        while (label.length > 1 && ctx.measureText(label + '\u2026').width > maxWidth) {
          label = label.slice(0, -1)
        }
        label = label + '\u2026'
      }
      ctx.fillText(label, node.x, node.y)
    }
  }, [getNodeSize, getNodeColor, getDisplayName, darkMode, topLabelNodeIds, lastExpandedNodeIds])

  return (
    <div className="app-container">
      <button
        className="toggle-btn"
        onClick={() => setSidebarOpen(!sidebarOpen)}
      >
        {sidebarOpen ? '◀' : '▶'} Menu
      </button>

      <div className={`sidebar ${sidebarOpen ? '' : 'collapsed'}`}>
        <div className="sidebar-header">
          <h2 className="sidebar-title">Graphs</h2>
          <button className="add-db-btn" onClick={openFilePicker}>+ Add</button>
        </div>
          <div className="sidebar-content">
          {databases.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)', padding: '16px' }}>No databases found</p>
          ) : (
            <ul className="file-list">
              {databases.map(db => (
                <li
                  key={db.id}
                  className={`file-item ${selectedId === db.id ? 'active' : ''}`}
                  onClick={() => {
                    setSelectedId(db.id)
                    setGraphViewMode('data')
                    setSchemaError(null)
                    setNodeSearch('')
                    setSearchResults([])
                    setSearchError(null)
                    setFocusedNodeId(null)
                  }}
                  title={db.relativePath}
                >
                  {db.name}
                </li>
              ))}
            </ul>
          )}
          {displayColumnOptions.length > 0 && (
            <div className="display-column-settings">
              <div className="panel-title">Node Labels</div>
              <div className="display-column-list">
                {displayColumnOptions.map(({ label, columns }) => {
                  const selectedColumn = displayColumnsByLabel[label]
                  const selectedValue = selectedColumn && columns.includes(selectedColumn)
                    ? selectedColumn
                    : AUTO_DISPLAY_COLUMN

                  return (
                    <label className="display-column-row" key={label}>
                      <span title={label}>{label}</span>
                      <select
                        value={selectedValue}
                        onChange={event => {
                          const value = event.target.value
                          setDisplayColumnsByLabel(current => ({
                            ...current,
                            [label]: value,
                          }))
                        }}
                      >
                        <option value={AUTO_DISPLAY_COLUMN}>Auto</option>
                        {columns.map(column => (
                          <option key={column} value={column}>{column}</option>
                        ))}
                      </select>
                    </label>
                  )
                })}
              </div>
            </div>
          )}
          <div className="node-search">
            <div className="panel-title">Find Node</div>
            <div className="node-search-row">
              <input
                value={nodeSearch}
                placeholder="Search name, label, or id"
                onChange={event => setNodeSearch(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    runNodeSearch()
                  }
                }}
              />
              <button onClick={runNodeSearch} disabled={searching || !nodeSearch.trim()}>
                {searching ? '...' : 'Go'}
              </button>
            </div>
            {searchError && <div className="search-error">{searchError}</div>}
            {searchResults.length > 0 && (
              <div className="search-results">
                {searchResults.map(result => (
                  <button
                    key={result.id}
                    className="search-result"
                    onClick={() => exploreSearchResult(result)}
                    title={`${result.label}: ${getDisplayName(result)}`}
                  >
                    <span>{getDisplayName(result)}</span>
                    <small>{result.label} · {result.id}</small>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="llm-cluster-settings">
            <button
              className="llm-cluster-summary"
              onClick={() => setLlmSettingsOpen(open => !open)}
            >
              <span>Cluster Names</span>
              <small>{llmClusterConfig.accessToken.trim() ? 'LLM on' : 'Local'}</small>
            </button>
            {llmSettingsOpen && (
              <div className="llm-cluster-fields">
                <input
                  type="password"
                  value={llmClusterConfig.accessToken}
                  placeholder="LLM access token"
                  autoComplete="off"
                  onChange={event => updateLlmClusterConfig({ accessToken: event.target.value })}
                />
                <input
                  value={llmClusterConfig.model || ''}
                  placeholder="Model"
                  onChange={event => updateLlmClusterConfig({ model: event.target.value })}
                />
                <input
                  value={llmClusterConfig.endpoint || ''}
                  placeholder="OpenAI-compatible endpoint"
                  onChange={event => updateLlmClusterConfig({ endpoint: event.target.value })}
                />
              </div>
            )}
            <div className="llm-cluster-actions">
              <span>{llmClusterConfig.accessToken.trim() ? 'Visible only' : 'Using local names'}</span>
              <button
                onClick={() => {
                  const config = currentLlmClusterConfig()
                  console.info('Cluster naming apply clicked', {
                    llmClusterNaming: Boolean(config),
                    model: config?.model,
                    endpoint: config?.endpoint,
                  })
                  fetchGraphData()
                }}
                disabled={loading || databases.length === 0}
              >
                Apply
              </button>
            </div>
          </div>
        </div>
      </div>

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <div className="header">
          <div className="header-left">
            <span className="graph-stats">
              {displayedLoading
                ? 'Loading...'
                : graphViewMode === 'schema'
                  ? `${schemaGraphData.nodes.length} schema tables, ${schemaGraphData.links.length} relationships`
                : clusterViewEnabled && clusterLevels.length > 0
                  ? currentClusterLevel
                    ? `${visibleGraphData.nodes.length} clusters at level ${currentClusterLevel.level}, ${visibleGraphData.links.length} aggregate edges`
                    : `${visibleGraphData.nodes.length} nodes in cluster, ${visibleGraphData.links.length} edges`
                  : `${graphData.nodes.length} nodes, ${graphData.links.length} edges`}
            </span>
            {graphViewMode === 'data' && focusedNodeId && <span className="focus-chip">Focused node {focusedNodeId}</span>}
            {displayedError && <span className="error-message">{displayedError}</span>}
          </div>

          <div className="header-right">
            {(clusterLevels.length > 0 || databases.length > 0) && (
              <div className="cluster-controls" aria-label="Clusters">
                {clusterLevels.length > 0 && (
                  <>
                    <button
                      className={graphViewMode === 'data' && clusterViewEnabled && clusterPath.length === 0 ? 'active' : ''}
                      onClick={() => {
                        setGraphViewMode('data')
                        setClusterViewEnabled(true)
                        setClusterPath([])
                      }}
                    >
                      Clusters
                    </button>
                    {clusterBreadcrumbs.map((item, index) => (
                      <button
                        key={`${item.level}:${item.clusterId}`}
                        className="breadcrumb-btn"
                        onClick={() => {
                          setGraphViewMode('data')
                          setClusterViewEnabled(true)
                          setClusterPath(clusterPath.slice(0, index + 1))
                        }}
                        title={item.size === undefined ? item.label : `${item.label}, ${item.size} nodes`}
                      >
                        {item.label}
                      </button>
                    ))}
                    <button
                      className={graphViewMode === 'data' && !clusterViewEnabled ? 'active' : ''}
                      onClick={() => {
                        setGraphViewMode('data')
                        setClusterViewEnabled(value => !value)
                      }}
                    >
                      {clusterViewEnabled ? 'All Nodes' : 'Cluster View'}
                    </button>
                  </>
                )}
                <button
                  className={graphViewMode === 'schema' ? 'active' : ''}
                  onClick={() => {
                    setGraphViewMode('schema')
                    fetchSchemaGraphData()
                  }}
                  disabled={schemaLoading || databases.length === 0}
                >
                  Schema
                </button>
              </div>
            )}
            <div className="renderer-toggle" aria-label="Renderer">
              <button
                className={renderer === 'sigma' ? 'active' : ''}
                onClick={() => setRenderer('sigma')}
              >
                Sigma
              </button>
              <button
                className={renderer === 'force' ? 'active' : ''}
                onClick={() => setRenderer('force')}
              >
                Force
              </button>
            </div>
            <button
              className="theme-toggle"
              onClick={() => setDarkMode(!darkMode)}
            >
              {darkMode ? '☀️ Light' : '🌙 Dark'}
            </button>
          </div>
        </div>

        <div className="graph-container" ref={graphContainerRef}>
          {!displayedLoading && !displayedError && displayedGraphSourceData.nodes.length > 0 && renderer === 'sigma' && (
            <SigmaGraphView
              key={`${graphViewMode}-sigma`}
              graphData={displayedGraphData}
              labelNodeIds={topLabelNodeIds}
              newlyExpandedNodeIds={graphViewMode === 'schema' ? new Set() : lastExpandedNodeIds}
              darkMode={darkMode}
              alwaysShowEdgeLabels={graphViewMode === 'schema'}
              getNodeDisplayName={getDisplayName}
              getNodeColor={getNodeColor}
              getNodeSize={getNodeSize}
              getEdgeColor={getEdgeColor}
              onNodeClick={handleVisibleNodeClick}
            />
          )}
          {!displayedLoading && !displayedError && displayedGraphSourceData.nodes.length > 0 && renderer === 'force' && (
            <ForceGraph2D
              key={`${graphViewMode}-force`}
              ref={graphRef}
              width={graphSize.width}
              height={graphSize.height}
              graphData={forceGraphData}
              nodeCanvasObject={paintNode}
              onNodeClick={(node) => handleVisibleNodeClick(String(node.id))}
              nodeVal={(node) => { const s = getNodeSize(node); return s * s; }}
              nodeRelSize={1}
              nodeLabel={(node) => `${node.label}: ${getDisplayName(node)}`}
              linkLabel={(link) => link.label}
              linkColor={(link) => getEdgeColor(link.label)}
              linkCanvasObjectMode={() => graphViewMode === 'schema' ? 'after' : 'replace'}
              linkCanvasObject={(link, context, globalScale) => {
                if (graphViewMode !== 'schema') return
                drawForceSchemaLinkLabel(
                  link,
                  context,
                  globalScale,
                  '#111827',
                  darkMode ? 'rgba(248, 250, 252, 0.92)' : 'rgba(255, 255, 255, 0.92)',
                )
              }}
              linkWidth={2.5}
              linkDirectionalArrowLength={6}
              linkDirectionalArrowRelPos={1}
              linkDirectionalArrowColor={(link) => getEdgeColor(link.label)}
              linkDirectionalParticles={2}
              linkDirectionalParticleWidth={2}
              cooldownTicks={100}
              d3AlphaDecay={0.02}
              d3VelocityDecay={0.3}
              enableNodeDrag
            />
          )}
        </div>

        <div className="query-box">
          <textarea
            value={customQuery}
            placeholder="Enter Cypher query (e.g., MATCH (n) RETURN n LIMIT 100)"
            onChange={e => {
              const val = e.target.value
              setCustomQuery(val)
              customQueryRef.current = val
              setIsCustomQuery(val.trim().length > 0)
              // After first activation, debounce auto-execution
              if (queryActivated && val.trim()) {
                if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current)
                debounceTimerRef.current = setTimeout(() => {
                  fetchGraphData()
                }, 3000)
              }
            }}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && customQuery.trim()) {
                e.preventDefault()
                if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current)
                setQueryActivated(true)
                fetchGraphData()
              }
            }}
            className="query-input"
            rows={5}
          />
          <div className="query-actions">
            <button
              className="query-btn"
              onClick={() => {
                if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current)
                setQueryActivated(true)
                fetchGraphData()
              }}
              disabled={!customQuery.trim()}
            >
              Run
            </button>
            {isCustomQuery && (
              <button
                className="query-btn secondary"
                onClick={() => {
                  if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current)
                  setCustomQuery('')
                  customQueryRef.current = ''
                  setIsCustomQuery(false)
                  setQueryActivated(false)
                }}
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {filePickerOpen && (
          <div className="modal-overlay" onClick={() => setFilePickerOpen(false)}>
            <div className="file-picker-modal" onClick={e => e.stopPropagation()}>
              <div className="modal-header">
                <h3>Add Database</h3>
                <button className="close-btn" onClick={() => setFilePickerOpen(false)}>×</button>
              </div>
              <div className="modal-path">
                <button onClick={() => navigateToDir(parentDir)} disabled={!parentDir || parentDir === currentDir}>↑ Up</button>
                <span className="current-path">{currentDir || 'Loading...'}</span>
              </div>
              {pickerError ? (
                <div style={{ padding: '16px', color: '#ff6b6b', backgroundColor: 'rgba(255, 107, 107, 0.15)', borderBottom: '1px solid var(--border-color)', textAlign: 'center' }}>
                  <strong>Error:</strong> {pickerError}
                </div>
              ) : (
                <div className="dir-list">
                  {(dirs || []).map(dir => (
                    <div key={dir.path} className="dir-item" onClick={() => navigateToDir(dir.path)}>
                      📁 {dir.name}
                    </div>
                  ))}
                  {(files || []).map(file => (
                    <div key={file.path} className="file-item" onClick={() => addDatabase(file.path)}>
                      🗄️ {file.name}
                    </div>
                  ))}
                  {(!dirs || dirs.length === 0) && (!files || files.length === 0) && <p style={{ color: 'var(--text-secondary)', padding: '8px' }}>No items</p>}
                </div>
              )}
              <div className="modal-footer">
                <input
                  type="text"
                  value={manualPath}
                  placeholder="Enter full path to .lbdb file..."
                  onChange={e => setManualPath(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && manualPath.trim()) {
                      addDatabase(manualPath.trim())
                    }
                  }}
                  style={{ borderColor: pickerError ? '#ff6b6b' : undefined }}
                />
                {pickerError && manualPath && (
                  <div style={{ marginTop: '8px', color: '#ff6b6b', fontSize: '13px' }}>
                    {pickerError}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default App
