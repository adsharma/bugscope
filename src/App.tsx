import { useState, useMemo, useCallback, useRef } from 'react'

/** How many top-PageRank real nodes stay visible at every ladder altitude. */
const PINNED_PAGERANK_NODES = 250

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
import { useLevers } from './hooks/useLevers.ts'
import type { ForceLeverValues } from './lib/leverSchema.ts'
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
import type { PictureKey } from './lib/swapClass.ts'
import { buildAntigravityGraph } from './lib/antigravity/graph.ts'
import {
  ANTIGRAVITY_LAYOUT_PARAMS,
  effectiveRing,
  toDisclosureLevers,
} from './lib/antigravity/mode.ts'
import type { AntigravityView } from './lib/antigravity/mode.ts'
import { getNodeDisplayName } from './graph/display.ts'
import { buildGenealogy } from './graph/genealogy.ts'
import { expandSchemaSelfLinks, normalizeGraphData } from './graph/normalize.ts'
import { createFirstEncounterPalette, EDGE_COLOR_PALETTE, NODE_COLOR_PALETTE } from './graph/palette.ts'
import { clusterNodeSize, realNodeSize } from './render/nodeSizing.ts'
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

  // ANTIGRAVITY MODE (docs: lib/antigravity/*). The wheel stops zooming and starts pushing: every
  // parent is a bistable well, and pushing one hard enough fans its children onto an orbital ring
  // around it. It REPLACES the zoom ladder rather than sitting beside it — two mechanisms driven by
  // the same wheel over the same picture would fight — so the two conjuncts below are the whole
  // suspension, and nothing in zoomLadder/bandFrame/useZoomGranularity/drillTransition knows the mode
  // exists.
  const [antigravityOn, setAntigravityOn] = useState(false)
  // VORONOI COMMUNITY UNDERLAY (docs/render-voronoi.md) — the Nature Sci Rep 2024
  // visualization: community-tinted Voronoi cells under the graph, generator nodes ringed.
  const [voronoiOn, setVoronoiOn] = useState(false)
  // WHO HAS COMMITTED, and how many times that set has moved.
  //
  // The two travel together because they are one event: a batch of hosts reached q = 1, which spawns a
  // generation (a new node set) AND has to be classifiable as a swap (lib/swapClass.ts — payload
  // identity cannot tell a spawn from an in-place edit, so a counter does it).
  //
  // MEMBERSHIP IS PERMANENT, and that is the design, not an oversight: re-collapsing a host is
  // expressed entirely through q (collideMul -> 0 -> radius 0 -> hidden, unpickable, claiming no
  // space), so a collapse costs NO swap and buildAntigravityGraph's monotone-growth contract — nothing
  // ever leaves the kernel, so no position ever teleports — holds without a pruner. What that defers
  // is BOUNDING the total: a long session that opens a hundred hosts keeps a hundred hosts' worth of
  // bodies. A budget/prune is real work and deliberately separate (see the module header).
  const [disclosure, setDisclosure] = useState<{ committed: Set<string>; epoch: number }>(
    () => ({ committed: new Set<string>(), epoch: 0 }),
  )
  const handleAntigravityCommitted = useCallback((ids: readonly string[]) => {
    setDisclosure(prev => {
      const committed = new Set(prev.committed)
      let added = false
      for (const id of ids) {
        if (committed.has(id)) continue
        committed.add(id)
        added = true
      }
      return added ? { committed, epoch: prev.epoch + 1 } : prev
    })
  }, [])

  // Zoom-as-granularity: the camera picks which view of the hierarchy is on screen — a whole
  // level at rest, or a BAND where two adjacent levels crossfade. Only at the ROOT — inside a
  // drill the path already names the level, and the two would fight over it.
  // Where the mode is legal: the data view, cluster view on (the coarsest level IS the seed picture),
  // and no drill path (the mode replaces navigation, and a path already names a level).
  //
  // TWO VALUES, ONE MODE. `antigravityOn` is the toggle's own state; THIS is the mode as it is
  // actually running, and it is the one every consumer gets — the header's lit state, the picture
  // key's regime, the view GraphView receives, and the toggle's own next decision (a drill exit
  // suspends the mode without touching the toggle state, and a click on a dark toggle must turn the
  // mode back ON rather than compute `false` and no-op).
  const antigravity = antigravityOn
    && graphViewMode === 'data'
    && clusterViewEnabled
    && clusterLevels.length > 0
    && visibleClusterPath.length === 0
  // THE FORCE PRESET FOR THIS CONTEXT, and the levers layered over it (hooks/useLevers.ts owns the
  // composition rule: the preset is what an untouched lever shows, a moved lever wins, a context
  // change resets the untouched ones).
  //
  // The kernel's own link rest length carries the schema/data split (schema tables want room for
  // their edge labels, data nodes pack tight). In ANTIGRAVITY mode three more ride along (mode.ts
  // ANTIGRAVITY_LAYOUT_PARAMS): collision ON — which is what makes collideMul mean anything at all,
  // since it is the unit every disk and ring radius is measured in — a softened charge, and a faster
  // alpha decay for the gesture's tail. All of them are in useForceLayout's TUNABLE_KEYS, so they
  // arrive through setParams without a kernel rebuild.
  const simPreset = useMemo<Partial<ForceLeverValues>>(() => (
    antigravity
      ? { linkDistance: 40, ...ANTIGRAVITY_LAYOUT_PARAMS }
      : { linkDistance: graphViewMode === 'schema' ? 150 : 40 }
  ), [graphViewMode, antigravity])
  const { levers, setLever, simParams } = useLevers(simPreset)
  const { zoomView, onCameraRatio } = useZoomGranularity({
    clusterLevels,
    enabled: graphViewMode === 'data' && clusterViewEnabled && visibleClusterPath.length === 0 && !antigravity,
    notch: wheelNotch,
  })
  // THE WHOLE IN-MODE PICTURE, in one memo: the graph, the rings the field is built from, the ranking
  // and packing they were built with. One build, so the graph on screen and the orbits the physics
  // arranges provably describe the same thing.
  //
  // The four levers this memo depends on are the STRUCTURAL channel (lib/leverSchema.ts): they change
  // what the picture IS — the seats a ring holds, how much subtree a footprint accounts for, the
  // packing slack and the ranking that decides who gets a seat — so a change here is a genuine graph
  // swap, not a live retune. `orbitDepth`'s default is 3 for a reason worth keeping in view: a
  // parent's footprint has to know how much subtree is behind it or every host would claim a leaf's
  // disk and the frontier would never make room for anything.
  const antigravityBuild = useMemo(() => (
    antigravity
      ? buildAntigravityGraph(normalizedGraphData, clusterLevels, {
        committed: disclosure.committed,
        capacity: { capacity: levers.orbitCapacity },
        depth: levers.orbitDepth,
        pad: levers.ringPad,
        rank: levers.orbitRank,
      })
      : null
  ), [
    antigravity, normalizedGraphData, clusterLevels, disclosure.committed,
    levers.orbitCapacity, levers.orbitDepth, levers.ringPad, levers.orbitRank,
  ])
  // THE PHYSICS HALF OF THE LEVERS, on its own memo — so its identity moves when the WELL moves and
  // not when a sim knob does. `Pick`-typed (mode.ts DisclosurePhysicsLevers), so a physics lever added
  // to the schema and forgotten here is a compile error rather than a slider that quietly does nothing.
  const antigravityPhysics = useMemo(() => toDisclosureLevers({
    wellDepth: levers.wellDepth,
    escapeBarrier: levers.escapeBarrier,
    escapeDamping: levers.escapeDamping,
    barrierFloor: levers.barrierFloor,
    deadband: levers.deadband,
    apparentEase: levers.apparentEase,
    roomVeto: levers.roomVeto,
    driveWindowFrames: levers.driveWindowFrames,
    escapeGain: levers.escapeGain,
    wheelDeltaClamp: levers.wheelDeltaClamp,
    kickGain: levers.kickGain,
    kickMax: levers.kickMax,
    kickDecay: levers.kickDecay,
  }), [
    levers.wellDepth, levers.escapeBarrier, levers.escapeDamping, levers.barrierFloor, levers.deadband,
    levers.apparentEase, levers.roomVeto, levers.driveWindowFrames, levers.escapeGain,
    levers.wheelDeltaClamp, levers.kickGain, levers.kickMax, levers.kickDecay,
  ])
  // What GraphView needs of the mode. THE RING FLOOR is computed here, once per build: ForceParams'
  // radial ring is a single global multiple, the orbits on screen disagree about what they need, and
  // the max is the only value at which none of them draws its seats inside its own host disk (see
  // mode.ts effectiveRing).
  const antigravityView = useMemo<AntigravityView | null>(() => (
    antigravityBuild
      ? {
        levers: antigravityPhysics,
        orbits: antigravityBuild.orbits,
        candidateIds: antigravityBuild.candidateIds,
        // The same set the graph above was built from, so the wells can be restored to agree with it
        // on a FRESH entry — the one transition with no previous Disclosure to carry q across
        // (mode.ts syncAntigravityState).
        committed: disclosure.committed,
        ring: effectiveRing(antigravityBuild.orbits, levers.ring),
        radialStrength: levers.radialStrength,
        // THE LEVER, NOT THE PRESET. `collideRadius` is the mode's UNIT — the sim arranges the picture
        // by `collideRadius · collideMul`, and this same number is what the size channel draws with and
        // what apparentOf/roomOf measure footprints against. Hard-coding the preset here meant the
        // slider moved the physics while the picture (and both barrier signals) stayed at 10, so the
        // drawn disks stopped being the disks the sim was arranging by. The lever already shows the
        // preset as its default when untouched (hooks/useLevers.ts), so this reads 10 in-mode until the
        // user moves it. At 0 collision is off and there are no exclusion disks to draw — the mode has
        // no geometry, honestly reported rather than quietly faked.
        collideRadius: levers.collideRadius,
        apparentRef: levers.apparentRef,
        wheelStageSlop: levers.wheelStageSlop,
        dragMode: levers.dragNodes ? 'node' : 'pan',
        autoFrame: levers.autoFrame,
        zoom: levers.zoom,
        onCommitted: handleAntigravityCommitted,
      }
      : null
  ),
  // EVERY FIELD THIS MEMO READS, one by one, and not the `levers` object. The object's identity changes
  // when ANY of the ~32 knobs moves, so depending on it meant that dragging `charge` — a pure sim knob
  // that flows to the kernel with no rebuild — produced a new view object, which re-creates the
  // `Disclosure` and re-projects the field (dropping any peek in flight). A sim knob must not reach the
  // physics path. `collideRadius` is the one deliberate crossing, for the reason stated above.
  [
    antigravityBuild, antigravityPhysics, disclosure.committed, handleAntigravityCommitted,
    levers.ring, levers.radialStrength, levers.collideRadius, levers.apparentRef,
    levers.wheelStageSlop, levers.dragNodes, levers.autoFrame, levers.zoom,
  ])
  const visibleGraphData = useMemo(() => {
    // ANTIGRAVITY FIRST, and unconditionally: in mode the picture is the frontier plus every body that
    // could be disclosed beneath it (dormant ones included — they cost a kernel slot and, at q = 0,
    // claim no space and repel nobody), which is a different graph from anything the ladder builds.
    if (antigravityBuild) return antigravityBuild.graph
    if (!clusterViewEnabled || clusterLevels.length === 0) return normalizedGraphData
    if (visibleClusterPath.length === 0) {
      // A band shows TWO whole adjacent levels in one union graph; the renderer's presence
      // channel is what fades one into the other as the camera scrubs the band.
      if (zoomView.kind === 'band') {
        return buildClusterBandGraph(normalizedGraphData, clusterLevels, zoomView.from, zoomView.to)
      }
      // A plateau shows one WHOLE level (every cluster at it, cross-parent edges included),
      // which is what makes zooming out of a drill impossible to confuse with zooming a level.
      // The top-PageRank real nodes ride along at every altitude, colour-coded by their
      // community (the Nature Sci Rep 2024 Voronoi visualization's node layer); inert without
      // PageRank data, so unranked databases keep the pure-disc picture.
      if (zoomView.level !== null) {
        return buildClusterLevelGraph(normalizedGraphData, clusterLevels, zoomView.level, {
          pinnedNodeCount: PINNED_PAGERANK_NODES,
        })
      }
    }
    return buildClusterDrillGraph(normalizedGraphData, clusterLevels, visibleClusterPath)
  }, [antigravityBuild, clusterViewEnabled, clusterLevels, normalizedGraphData, visibleClusterPath, zoomView])
  // The band the renderer should be crossfading, or null on every plateau. Gated on exactly the
  // ladder's own suspension rules (data mode + cluster view + empty drill path) plus both levels
  // actually existing, so a stale band view — one commit of a drill click or a hierarchy swap —
  // can never ask the renderer to crossfade a graph that is not a band union.
  const bandSpec = useMemo(() => (
    graphViewMode === 'data'
    && !antigravity
    && clusterViewEnabled
    && visibleClusterPath.length === 0
    && zoomView.kind === 'band'
    && getClusterLevel(clusterLevels, zoomView.from) !== null
    && (zoomView.to < 0 || getClusterLevel(clusterLevels, zoomView.to) !== null)
      ? zoomView
      : null
  ), [graphViewMode, antigravity, clusterViewEnabled, visibleClusterPath.length, zoomView, clusterLevels])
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
  // The identity of the PICTURE, split into the things that can move independently (see
  // lib/swapClass.ts, which turns a pair of these into a swap kind and the policy for it). The two
  // counters come from useGraphData because payload identity cannot tell a new graph from an
  // in-place rewrite of the same one; the path and the rung are the two navigations; the regime is
  // which MECHANISM is drawing (the ladder or antigravity), which no other field can express.
  //
  // `graphViewMode` is deliberately absent: the data and schema views are separate MOUNTS of
  // GraphView (the `key` below), so a mode switch is never a swap for it to classify.
  const pictureKey = useMemo<PictureKey>(() => ({
    world: worldId,
    expansion: expansionId,
    path: visibleClusterPathKey,
    rung: zoomViewRungKey(zoomView),
    // The GATED value, not `antigravityOn`: the regime is which mechanism is actually building the
    // graph this commit. It is also the one field that stays honest through a mode toggle — the rung
    // freezes while the ladder is suspended, so without this a mode transition would look like an
    // in-place edit of the picture it replaced (see lib/swapClass.ts PictureKey.regime).
    regime: antigravity ? 'antigravity' : 'ladder',
    disclosure: disclosure.epoch,
  }), [worldId, expansionId, visibleClusterPathKey, zoomView, antigravity, disclosure.epoch])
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

  // Sigma's force layout: this context's preset (see `simPreset`) with the FORCE levers the user has
  // moved merged over it. Everything else stays on the kernel defaults, which is load-bearing rather
  // than tidy — `diffTunableParams` resets any tunable key this object omits, and that is exactly how
  // the mode's temporary parameters stay temporary. Memoized on the two halves: a fresh object per
  // render is harmless (the hook diffs by value) but a fresh object per render is also free to avoid.
  const layoutParams = useMemo(() => (
    { ...simPreset, ...simParams }
  ), [simPreset, simParams])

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
  // screen-space competition. Both figures and the rest of the competition's tuning are levers
  // (lib/leverSchema.ts RENDER_LEVER_SCHEMA, 'render' channel) — untouched, they read exactly the
  // landed constants labelFlex.ts owns.
  const labelBudget = graphViewMode === 'schema' ? levers.labelBudgetSchema : levers.labelBudgetData
  const labelFlexLevers = useMemo(() => ({
    basisDivisor: levers.labelBasisDivisor,
    fadeLo: levers.labelFadeLo,
    fadeHi: levers.labelFadeHi,
    maxPx: levers.labelMaxPx,
    sticky: levers.labelSticky,
    cullMargin: levers.labelCullMargin,
  }), [
    levers.labelBasisDivisor, levers.labelFadeLo, levers.labelFadeHi,
    levers.labelMaxPx, levers.labelSticky, levers.labelCullMargin,
  ])
  // The hover/highlight ring's own geometry (lib/leverSchema.ts HIGHLIGHT_LEVER_SCHEMA, 'render'
  // channel) — untouched, it reads exactly the constants graph/draw.ts owns.
  const highlightGeometry = useMemo(() => ({
    glowRadius: levers.highlightGlowRadius,
    ringOffset: levers.highlightRingOffset,
    ringWidth: levers.highlightRingWidth,
  }), [levers.highlightGlowRadius, levers.highlightRingOffset, levers.highlightRingWidth])
  // The plateau node-size formula (lib/leverSchema.ts NODE_SIZE_LEVER_SCHEMA, 'render' channel) —
  // untouched, it reads exactly the constants render/nodeSizing.ts owns.
  const nodeSizeLevers = useMemo(() => ({
    nodeSizeMin: levers.nodeSizeMin,
    nodeSizeRange: levers.nodeSizeRange,
    clusterSizeBase: levers.clusterSizeBase,
    clusterSizeScale: levers.clusterSizeScale,
    clusterSizeCap: levers.clusterSizeCap,
  }), [
    levers.nodeSizeMin, levers.nodeSizeRange,
    levers.clusterSizeBase, levers.clusterSizeScale, levers.clusterSizeCap,
  ])

  const getNodeColor = useCallback((node: GraphNode) => {
    const key = node.colorKey || (node.community === undefined ? node.label : `${node.label}:${node.community}`)
    return colorMapRef.current(key)
  }, [])

  const getEdgeColor = useCallback((label: string) => edgeColorMapRef.current(label), [])

  const getNodeSize = useCallback((node: GraphNode) => {
    if (node.expansionKind === 'cluster') {
      return clusterNodeSize(node.hiddenCount, nodeSizeLevers)
    }
    const degree = nodeDegree.get(node.id) ?? 0
    return realNodeSize(degree, maxDegree, nodeSizeLevers)
  }, [nodeDegree, maxDegree, nodeSizeLevers])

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
          // Cluster ids (`__cluster__:{L}:{c}`) are per-world, so a committed set from the previous
          // database would name real hosts in this one and the picture would open pre-disclosed.
          setDisclosure({ committed: new Set<string>(), epoch: 0 })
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
        levers={levers}
        setLever={setLever}
        antigravity={antigravity}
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
          antigravity={antigravity}
          voronoiEnabled={voronoiOn}
          onToggleVoronoi={() => setVoronoiOn(value => !value)}
          onToggleAntigravity={() => {
            // THE DECISION IS MADE ON THE GATED VALUE, not on `antigravityOn`, because the gated value
            // is what the user can see: the header renders it, and the two disagree whenever the mode
            // has been suspended by its own footing rules. The one way that happens is a DRILL EXIT —
            // clicking a disclosed host in-mode is a cluster click, which sets a drill path, which is
            // an intentional mode exit (the mode replaces navigation, so a path and a disclosure
            // cannot both own the picture). Off `antigravityOn` the next click computed `false` on a
            // mode already dark and did nothing at all, so it took two clicks to get back in.
            //
            // The mode needs its own footing: the data view, cluster view on, no drill path (see the
            // `antigravity` gate). Turning it ON puts the app there rather than silently doing nothing —
            // and that is also what clears the path a drill exit left behind.
            const next = !antigravity
            setAntigravityOn(next)
            if (next) {
              setGraphViewMode('data')
              setClusterViewEnabled(true)
              setClusterPath([])
            }
          }}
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
              labelFlexLevers={labelFlexLevers}
              highlightGeometry={highlightGeometry}
              focusedNodeId={graphViewMode === 'schema' ? null : focusedNodeId}
              newlyExpandedNodeIds={graphViewMode === 'schema' ? EMPTY_ID_SET : lastExpandedNodeIds}
              darkMode={darkMode}
              alwaysShowEdgeLabels={graphViewMode === 'schema'}
              layoutParams={layoutParams}
              pictureKey={pictureKey}
              genealogy={genealogy}
              birthAnchor={graphViewMode === 'schema' ? null : expansionAnchor}
              bandSpec={bandSpec}
              antigravity={graphViewMode === 'schema' ? null : antigravityView}
              voronoiEnabled={graphViewMode === 'data' && voronoiOn}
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
