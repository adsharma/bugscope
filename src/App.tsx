import { useState, useMemo, useCallback, useRef } from 'react'
import { FilePickerModal } from './components/FilePickerModal.tsx'
import { HeaderBar } from './components/HeaderBar.tsx'
import { QueryBox } from './components/QueryBox.tsx'
import { Sidebar } from './components/Sidebar.tsx'
import { GraphView } from './components/GraphView.tsx'
import { useClusterNavigation } from './hooks/useClusterNavigation.ts'
import { useDatabases } from './hooks/useDatabases.ts'
import { useGraphData } from './hooks/useGraphData.ts'
import { useLlmClusterNaming, useVisibleClusterNaming } from './hooks/useLlmClusterNaming.ts'
import { useNodeSearch } from './hooks/useNodeSearch.ts'
import { useViewSettings } from './hooks/useViewSettings.ts'
import { useZoomGranularity } from './hooks/useZoomGranularity.ts'
import type { GraphNode } from './types/graph.ts'
import {
  buildClusterBandGraph,
  buildClusterDrillGraph,
  buildClusterLevelGraph,
  getClusterLevel,
  isClusterNode,
  isExpanderNode,
} from './graph/clusters.ts'
import { WHEEL_NOTCH, zoomViewRungKey } from './lib/zoomLadder.ts'
import { getNodeDisplayName } from './graph/display.ts'
import { buildGenealogy } from './graph/genealogy.ts'
import { expandSchemaSelfLinks, normalizeGraphData } from './graph/normalize.ts'
import { createFirstEncounterPalette, EDGE_COLOR_PALETTE, NODE_COLOR_PALETTE } from './graph/palette.ts'
import './App.css'

// The schema view has no expansion highlight. Sharing one empty set keeps that prop's
// identity stable instead of handing the renderer a fresh `new Set()` every render.
const EMPTY_ID_SET: Set<string> = new Set()

function App() {
  const [filePickerOpen, setFilePickerOpen] = useState(false)
  const [customQuery, setCustomQuery] = useState<string>('')
  const colorMapRef = useRef(createFirstEncounterPalette(NODE_COLOR_PALETTE))
  const edgeColorMapRef = useRef(createFirstEncounterPalette(EDGE_COLOR_PALETTE))

  const {
    graphViewMode,
    setGraphViewMode,
    sidebarOpen,
    setSidebarOpen,
    darkMode,
    setDarkMode,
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
    worldId,
    expansionId,
    expansionAnchor,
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
  })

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
  const visibleClusterPathKey = useMemo(() => (
    visibleClusterPath.map(item => `${item.level}:${item.clusterId}`).join('/')
  ), [visibleClusterPath])
  // Zoom scrubbing feel, as ONE reactive value. `wheelNotch` is the single knob the rest derives
  // from: the captor's per-notch zoom ratio AND the cluster ladder's notch lattice (buildZoomLadder
  // { notch }) both read it, so scrubbing feel and the cluster rungs can never drift apart. The
  // reactive-pattern spike — everything else (duration, clamps, delta factors) stays pinned until
  // we lift it the same way.
  const [wheelNotch, setWheelNotch] = useState(WHEEL_NOTCH)

  // Zoom-as-granularity: the camera picks which view of the hierarchy is on screen — a whole
  // level at rest, or a BAND where two adjacent levels crossfade. Only at the ROOT — inside a
  // drill the path already names the level, and the two would fight over it.
  const { zoomView, onCameraRatio } = useZoomGranularity({
    clusterLevels,
    enabled: graphViewMode === 'data' && clusterViewEnabled && visibleClusterPath.length === 0,
    notch: wheelNotch,
  })
  const visibleGraphData = useMemo(() => {
    if (!clusterViewEnabled || clusterLevels.length === 0) return normalizedGraphData
    if (visibleClusterPath.length === 0) {
      // A band shows TWO whole adjacent levels in one union graph; the renderer's presence
      // channel is what fades one into the other as the camera scrubs the band.
      if (zoomView.kind === 'band') {
        return buildClusterBandGraph(normalizedGraphData, clusterLevels, zoomView.from, zoomView.to)
      }
      // A plateau shows one WHOLE level (every cluster at it, cross-parent edges included),
      // which is what makes zooming out of a drill impossible to confuse with zooming a level.
      if (zoomView.level !== null) {
        return buildClusterLevelGraph(normalizedGraphData, clusterLevels, zoomView.level)
      }
    }
    return buildClusterDrillGraph(normalizedGraphData, clusterLevels, visibleClusterPath)
  }, [clusterViewEnabled, clusterLevels, normalizedGraphData, visibleClusterPath, zoomView])
  // The band the renderer should be crossfading, or null on every plateau. Gated on exactly the
  // ladder's own suspension rules (data mode + cluster view + empty drill path) plus both levels
  // actually existing, so a stale band view — one commit of a drill click or a hierarchy swap —
  // can never ask the renderer to crossfade a graph that is not a band union.
  const bandSpec = useMemo(() => (
    graphViewMode === 'data'
    && clusterViewEnabled
    && visibleClusterPath.length === 0
    && zoomView.kind === 'band'
    && getClusterLevel(clusterLevels, zoomView.from) !== null
    && (zoomView.to < 0 || getClusterLevel(clusterLevels, zoomView.to) !== null)
      ? zoomView
      : null
  ), [graphViewMode, clusterViewEnabled, visibleClusterPath.length, zoomView, clusterLevels])
  // What is ACTUALLY on screen, which the ladder can move without touching the drill path. During
  // a band it is the COARSER side (the level whose discs are dissolving — the one consumers like
  // the header and the cluster namer should keep treating as current). Null at the leaf rung (no
  // level at all), which every consumer already treats as "not a cluster view".
  const displayedClusterLevel = useMemo(() => {
    if (visibleClusterPath.length === 0) {
      if (zoomView.kind === 'band') return getClusterLevel(clusterLevels, zoomView.from)
      if (zoomView.level !== null) return getClusterLevel(clusterLevels, zoomView.level)
    }
    return currentClusterLevel
  }, [clusterLevels, currentClusterLevel, visibleClusterPath.length, zoomView])
  const visibleSchemaGraphData = useMemo(() => (
    expandSchemaSelfLinks(normalizedSchemaGraphData)
  ), [normalizedSchemaGraphData])
  // The identity of the PICTURE, split into the four things that can move independently (see
  // lib/swapClass.ts, which turns a pair of these into a swap kind and the policy for it). The two
  // counters come from useGraphData because payload identity cannot tell a new graph from an
  // in-place rewrite of the same one; the path and the rung are the two navigations.
  //
  // `graphViewMode` is deliberately absent: the data and schema views are separate MOUNTS of
  // GraphView (the `key` below), so a mode switch is never a swap for it to classify.
  const pictureKey = useMemo(() => ({
    world: worldId,
    expansion: expansionId,
    path: visibleClusterPathKey,
    rung: zoomViewRungKey(zoomView),
  }), [worldId, expansionId, visibleClusterPathKey, zoomView])
  // Who came from whom, for the transition (graph/genealogy.ts). Built from the SOURCE graph, so it
  // answers for every rung, drill and expansion of it without being rebuilt per picture. The schema
  // view shares the prop and gets empty chains for its own ids, which is the right answer: a schema
  // graph has no hierarchy.
  const genealogy = useMemo(
    () => buildGenealogy(normalizedGraphData, clusterLevels),
    [normalizedGraphData, clusterLevels],
  )
  const displayedGraphData = graphViewMode === 'schema' ? visibleSchemaGraphData : visibleGraphData
  const displayedGraphSourceData = graphViewMode === 'schema' ? schemaGraphData : graphData
  const displayedLoading = graphViewMode === 'schema' ? schemaLoading : loading
  const displayedError = graphViewMode === 'schema' ? schemaError : error

  useVisibleClusterNaming({
    clusterLevels,
    clusterViewEnabled,
    currentClusterLevel: displayedClusterLevel,
    currentLlmClusterConfig,
    displayColumnsByLabel,
    normalizedGraphData,
    visibleClusterPath,
    visibleGraphData,
    requestedClusterNameKeysRef,
    setGraphData,
  })

  // Sigma's force layout. The kernel's link rest length (ForceParams.linkDistance, read by
  // applyLink in core/forces.ts) carries the schema/data split: schema tables want room for their
  // edge labels, data nodes want to pack tight. Every other parameter stays on the kernel
  // defaults. Memoized: a fresh object each render would reheat the simulation on every render.
  const layoutParams = useMemo(() => ({
    linkDistance: graphViewMode === 'schema' ? 150 : 40,
  }), [graphViewMode])

  // A MAP, NOT A PLAIN OBJECT (the hot-path diet, T5). This is a 15,000-to-50,000-key dictionary
  // built by assigning string keys one at a time, which is the textbook way to force a V8 object
  // out of its fast hidden-class path and into DICTIONARY MODE — every later `degrees[id]` read
  // then goes through a hash lookup on a megamorphic shape rather than a Map's own hash. `getNodeSize`
  // reads it, and `getNodeSize` is the plateau branch of the style authority: every node, every
  // rendered frame that is not fully memoized. The memo is per swap (warm, not hot) either way,
  // but the READS are hot, and `Map.get` is the cheap one.
  const nodeDegree = useMemo(() => {
    const degrees = new Map<string, number>()
    displayedGraphData.nodes.forEach(n => degrees.set(n.id, 0))
    displayedGraphData.links.forEach(link => {
      degrees.set(link.source, (degrees.get(link.source) ?? 0) + 1)
      degrees.set(link.target, (degrees.get(link.target) ?? 0) + 1)
    })
    return degrees
  }, [displayedGraphData])

  // The size normalizer for real nodes. Cluster nodes are excluded from the scan: their aggregate
  // degrees are a different animal (every member edge collapses onto them), and inside a band
  // union they would inflate the max and make every fine node's size pop when the band unmounts.
  // No cluster node ever CONSUMES maxDegree (their size comes from hiddenCount), so excluding
  // them changes nothing on any plateau.
  const maxDegree = useMemo(() => {
    let max = 1
    displayedGraphData.nodes.forEach(node => {
      if (isClusterNode(node)) return
      const degree = nodeDegree.get(node.id) ?? 0
      if (degree > max) max = degree
    })
    return max
  }, [displayedGraphData, nodeDegree])

  // How many labels a view may show at once. GraphView spends this budget on a per-frame
  // screen-space competition.
  const labelBudget = graphViewMode === 'schema' ? 12 : 5

  const getNodeColor = useCallback((node: GraphNode) => {
    const key = node.colorKey || (node.community === undefined ? node.label : `${node.label}:${node.community}`)
    return colorMapRef.current(key)
  }, [])

  const getEdgeColor = useCallback((label: string) => edgeColorMapRef.current(label), [])

  const getNodeSize = useCallback((node: GraphNode) => {
    if (node.expansionKind === 'cluster') {
      return Math.min(34, 5 + Math.sqrt(node.hiddenCount || 1) * 3)
    }
    const degree = nodeDegree.get(node.id) ?? 0
    return 4 + (degree / maxDegree) * 12
  }, [nodeDegree, maxDegree])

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
          currentClusterLevel={displayedClusterLevel}
          clusterBreadcrumbs={clusterBreadcrumbs}
          clusterPath={clusterPath}
          focusedNodeId={focusedNodeId}
          databases={databases}
          schemaLoading={schemaLoading}
          darkMode={darkMode}
          wheelNotch={wheelNotch}
          onWheelNotchChange={setWheelNotch}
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
          onToggleTheme={() => setDarkMode(!darkMode)}
        />

        <div className="graph-container">
          {/* Deliberately NOT gated on `displayedLoading`. Unmounting the view for the length of a
              fetch killed the renderer, lost the camera, and made every expansion a cold re-layout
              plus a re-fit — the picture the user clicked in vanished and came back rearranged.
              The header already says "Loading…", and the stale picture stays interactive; the
              expansion in-flight guard in useGraphData is what keeps that safe. */}
          {!displayedError && displayedGraphSourceData.nodes.length > 0 && (
            <GraphView
              key={`${graphViewMode}-sigma`}
              graphData={displayedGraphData}
              labelBudget={labelBudget}
              focusedNodeId={graphViewMode === 'schema' ? null : focusedNodeId}
              newlyExpandedNodeIds={graphViewMode === 'schema' ? EMPTY_ID_SET : lastExpandedNodeIds}
              darkMode={darkMode}
              alwaysShowEdgeLabels={graphViewMode === 'schema'}
              layoutParams={layoutParams}
              pictureKey={pictureKey}
              genealogy={genealogy}
              birthAnchor={graphViewMode === 'schema' ? null : expansionAnchor}
              bandSpec={bandSpec}
              onCameraRatio={onCameraRatio}
              wheelNotch={wheelNotch}
              getNodeDisplayName={getDisplayName}
              getNodeColor={getNodeColor}
              getNodeSize={getNodeSize}
              getEdgeColor={getEdgeColor}
              onNodeClick={handleVisibleNodeClick}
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
