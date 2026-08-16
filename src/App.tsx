import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import ForceGraph2D from 'react-force-graph-2d'
import type { GraphData as ForceGraphData } from 'react-force-graph-2d'
import { FilePickerModal } from './components/FilePickerModal.tsx'
import { HeaderBar } from './components/HeaderBar.tsx'
import { QueryBox } from './components/QueryBox.tsx'
import { Sidebar } from './components/Sidebar.tsx'
import { SigmaGraphView } from './components/SigmaGraphView.tsx'
import { useClusterNavigation } from './hooks/useClusterNavigation.ts'
import { useDatabases } from './hooks/useDatabases.ts'
import { useGraphData } from './hooks/useGraphData.ts'
import { useLlmClusterNaming, useVisibleClusterNaming } from './hooks/useLlmClusterNaming.ts'
import { useNodeSearch } from './hooks/useNodeSearch.ts'
import { useViewSettings } from './hooks/useViewSettings.ts'
import type { GraphNode } from './types/graph.ts'
import { buildClusterDrillGraph, isClusterNode, isExpanderNode } from './graph/clusters.ts'
import { getNodeDisplayName } from './graph/display.ts'
import { drawForceSchemaLinkLabel } from './graph/draw.ts'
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

// The schema view has no expansion highlight. Sharing one empty set keeps that prop's
// identity stable instead of handing the renderer a fresh `new Set()` every render.
const EMPTY_ID_SET: Set<string> = new Set()

function App() {
  const [filePickerOpen, setFilePickerOpen] = useState(false)
  const [customQuery, setCustomQuery] = useState<string>('')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const graphRef = useRef<any>(null)
  const graphContainerRef = useRef<HTMLDivElement | null>(null)
  const [graphSize, setGraphSize] = useState({ width: 1, height: 1 })
  const colorMapRef = useRef(createFirstEncounterPalette(NODE_COLOR_PALETTE))
  const edgeColorMapRef = useRef(createFirstEncounterPalette(EDGE_COLOR_PALETTE))

  const {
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
  } = useViewSettings()
  const { databases, selectedId, setSelectedId, error, setError, fetchDatabases } = useDatabases()
  const {
    nodeSearch,
    setNodeSearch,
    searchResults,
    setSearchResults,
    searching,
    searchError,
    setSearchError,
    runNodeSearch,
  } = useNodeSearch(selectedId)
  const {
    llmSettingsOpen,
    setLlmSettingsOpen,
    llmClusterConfig,
    updateLlmClusterConfig,
    currentLlmClusterConfig,
    resetClusterNameRequests,
    requestedClusterNameKeysRef,
  } = useLlmClusterNaming(displayColumnsByLabel)
  const {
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
  } = useGraphData({
    databases,
    selectedId,
    graphViewMode,
    currentLlmClusterConfig,
    resetClusterNameRequests,
    setError,
    setSearchError,
    graphRef,
  })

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
  const {
    clusterLevels,
    currentClusterLevel,
    clusterBreadcrumbs,
    visibleClusterPath,
  } = useClusterNavigation(normalizedGraphData, clusterPath, setClusterPath)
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

  useVisibleClusterNaming({
    clusterLevels,
    clusterViewEnabled,
    currentClusterLevel,
    currentLlmClusterConfig,
    displayColumnsByLabel,
    normalizedGraphData,
    visibleClusterPath,
    visibleGraphData,
    requestedClusterNameKeysRef,
    setGraphData,
  })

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

  // Sigma's force layout. The kernel's link rest length (ForceParams.linkDistance, read by
  // applyLink in core/forces.ts) is the same intent as the d3-force `link.distance()` the force
  // renderer is tuned with just above, so the schema/data split carries over unchanged. Every
  // other parameter stays on the kernel defaults. Memoized: a fresh object each render would
  // reheat the simulation on every render.
  const layoutParams = useMemo(() => ({
    linkDistance: graphViewMode === 'schema' ? 150 : 40,
  }), [graphViewMode])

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

  // How many labels a view may show at once. The force renderer spends this budget on the
  // top-N-by-degree set below; the sigma renderer spends the same number on a per-frame
  // screen-space competition instead (see SigmaGraphView), which is why the number — and only the
  // number — is shared between them.
  const labelBudget = graphViewMode === 'schema' ? 12 : 5

  // The force renderer's label set: top-N by degree, plus whatever was just expanded, plus the
  // focused node. World-space and camera-blind by construction — it is computed from the graph, not
  // from the view. The sigma path no longer consumes it.
  const topLabelNodeIds = useMemo(() => {
    return new Set(
      [
        ...lastExpandedNodeIds,
        ...[...displayedGraphData.nodes]
        .sort((a, b) => (nodeDegree[b.id] || 0) - (nodeDegree[a.id] || 0))
        .filter(node => !isExpanderNode(node))
        .slice(0, labelBudget)
        .map(node => node.id),
        ...(focusedNodeId ? [focusedNodeId] : []),
      ]
    )
  }, [lastExpandedNodeIds, displayedGraphData.nodes, nodeDegree, focusedNodeId, labelBudget])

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

      <Sidebar
        sidebarOpen={sidebarOpen}
        databases={databases}
        selectedId={selectedId}
        onSelectDatabase={id => {
          setSelectedId(id)
          setGraphViewMode('data')
          setSchemaError(null)
          setNodeSearch('')
          setSearchResults([])
          setSearchError(null)
          setFocusedNodeId(null)
        }}
        onAddDatabase={() => setFilePickerOpen(true)}
        displayColumnOptions={displayColumnOptions}
        displayColumnsByLabel={displayColumnsByLabel}
        setDisplayColumnsByLabel={setDisplayColumnsByLabel}
        nodeSearch={nodeSearch}
        setNodeSearch={setNodeSearch}
        runNodeSearch={runNodeSearch}
        searching={searching}
        searchError={searchError}
        searchResults={searchResults}
        exploreSearchResult={exploreSearchResult}
        getDisplayName={getDisplayName}
        llmSettingsOpen={llmSettingsOpen}
        setLlmSettingsOpen={setLlmSettingsOpen}
        llmClusterConfig={llmClusterConfig}
        updateLlmClusterConfig={updateLlmClusterConfig}
        onApplyClusterNaming={() => {
          const config = currentLlmClusterConfig()
          console.info('Cluster naming apply clicked', {
            llmClusterNaming: Boolean(config),
            model: config?.model,
            endpoint: config?.endpoint,
          })
          fetchGraphData()
        }}
        applyDisabled={loading || databases.length === 0}
      />

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <HeaderBar
          displayedLoading={displayedLoading}
          displayedError={displayedError}
          graphViewMode={graphViewMode}
          graphData={graphData}
          schemaGraphData={schemaGraphData}
          visibleGraphData={visibleGraphData}
          clusterViewEnabled={clusterViewEnabled}
          clusterLevels={clusterLevels}
          currentClusterLevel={currentClusterLevel}
          clusterBreadcrumbs={clusterBreadcrumbs}
          clusterPath={clusterPath}
          focusedNodeId={focusedNodeId}
          databases={databases}
          schemaLoading={schemaLoading}
          renderer={renderer}
          darkMode={darkMode}
          onShowClusters={() => {
            setGraphViewMode('data')
            setClusterViewEnabled(true)
            setClusterPath([])
          }}
          onBreadcrumbClick={index => {
            setGraphViewMode('data')
            setClusterViewEnabled(true)
            setClusterPath(clusterPath.slice(0, index + 1))
          }}
          onToggleClusterView={() => {
            setGraphViewMode('data')
            setClusterViewEnabled(value => !value)
          }}
          onShowSchema={() => {
            setGraphViewMode('schema')
            fetchSchemaGraphData()
          }}
          onSelectRenderer={setRenderer}
          onToggleTheme={() => setDarkMode(!darkMode)}
        />

        <div className="graph-container" ref={graphContainerRef}>
          {!displayedLoading && !displayedError && displayedGraphSourceData.nodes.length > 0 && renderer === 'sigma' && (
            <SigmaGraphView
              key={`${graphViewMode}-sigma`}
              graphData={displayedGraphData}
              labelBudget={labelBudget}
              focusedNodeId={graphViewMode === 'schema' ? null : focusedNodeId}
              newlyExpandedNodeIds={graphViewMode === 'schema' ? EMPTY_ID_SET : lastExpandedNodeIds}
              darkMode={darkMode}
              alwaysShowEdgeLabels={graphViewMode === 'schema'}
              layoutParams={layoutParams}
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

        <QueryBox
          value={customQuery}
          onChange={val => {
            setCustomQuery(val)
            customQueryRef.current = val
          }}
          onRun={fetchGraphData}
          onReset={() => {
            setCustomQuery('')
            customQueryRef.current = ''
          }}
        />

        {filePickerOpen && (
          <FilePickerModal
            onAdded={() => {
              fetchDatabases()
              setFilePickerOpen(false)
            }}
            onClose={() => setFilePickerOpen(false)}
          />
        )}
      </div>
    </div>
  )
}

export default App
