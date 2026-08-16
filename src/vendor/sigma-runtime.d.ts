/**
 * Vendor boundary for the forked sigma.js (adsharma/sigma.js @ icebug-arrow-graph),
 * built into `.deps/sigma.js/packages/sigma` and linked as the `sigma` package.
 *
 * The fork ships usable declaration files (`dist/declarations/**`, reachable from
 * `dist/sigma.cjs.d.mts` and `icebug/dist/sigma-icebug.cjs.d.mts`), so this file no
 * longer hand-mirrors the API: it re-exports the fork's own types. `sigma-runtime.js`
 * stays the single runtime import site; everything here is type-only except the two
 * values that file actually re-exports.
 *
 * ---------------------------------------------------------------------------
 * FORK API SURVEY (Phase 3 discovery; paths relative to .deps/sigma.js/packages/sigma)
 * ---------------------------------------------------------------------------
 * Settings (src/settings.ts)
 *   Full stock sigma v3 `Settings` (renderLabels, renderEdgeLabels, enableEdgeEvents,
 *   default node/edge color and type, label and edgeLabel font/size/weight/color,
 *   stagePadding, defaultDraw{NodeLabel,NodeHover,EdgeLabel}, mouse and touch tuning,
 *   zoomToSizeRatioFunction, itemSizesReference,
 *   autoRescale, autoCenter, labelDensity/GridCellSize/RenderedSizeThreshold, nodeReducer,
 *   edgeReducer, zIndex, min/maxCameraRatio, enableCamera{Zooming,Panning,Rotation},
 *   cameraPanBoundaries, allowInvalidContainer, {node,nodeHover,edge}ProgramClasses).
 *   Post-construction mutation IS supported: `getSetting`, `getSettings`, `setSetting`,
 *   `updateSetting`, `setSettings` (src/sigma.ts:1912-1972). Each re-validates, calls
 *   handleSettingsUpdate (re-pushes camera min/max ratio + captor settings) and
 *   scheduleRefresh().
 *
 * Reducers (src/settings.ts:85-86, applied in src/sigma.ts addNode:1354 / addEdge:1421)
 *   `nodeReducer(node, data) => Partial<NodeDisplayData>` and
 *   `edgeReducer(edge, data) => Partial<EdgeDisplayData>`. The reducer receives a shallow
 *   copy of the graph attributes and its return REPLACES them (not merged), then
 *   applyNodeDefaults runs. A reducer CAN override x/y exactly like stock sigma: the
 *   returned x/y are what gets normalized (sigma.ts:1388) and drawn. Extra non-standard
 *   keys survive into nodeDataCache and reach the draw callbacks. Caveat: the graph
 *   EXTENT/normalization is computed from the GRAPH's x/y (utils/graph.ts graphExtent),
 *   not from reducer output, so reducer-supplied positions do not move the bounding box.
 *
 * refresh() (src/sigma.ts:2073)
 *   refresh(opts?: { partialGraph?: { nodes?: string[]; edges?: string[] };
 *                    schedule?: boolean; skipIndexation?: boolean })
 *   No opts => full re-index (clear caches, re-add every node/edge, re-run reducers) +
 *   process() + synchronous render. partialGraph limits the work to listed items;
 *   skipIndexation:true repaints in place (only valid when x/y/zIndex/size/type are
 *   unchanged); schedule:true defers the render to the next animation frame.
 *   Also: scheduleRender(), scheduleRefresh(opts).
 *
 * Events (src/types.ts:158-185)
 *   For each MouseInteraction in {click, doubleClick, rightClick, wheel, down, up, leave,
 *   enter}: `${i}Node`, `${i}Edge` (edges need enableEdgeEvents), `${i}Stage`. So
 *   downNode / upNode / downStage / upStage all exist. Plus enterNode/leaveNode/
 *   enterEdge/leaveEdge/enterStage/leaveStage, `moveBody` (fired from the captor's
 *   mousemovebody, i.e. the drag-capable move stream), and lifecycle events
 *   beforeClear/afterClear/beforeProcess/afterProcess/beforeRender/afterRender/resize/kill.
 *   Payloads carry { event: MouseCoords, preventSigmaDefault() } plus node/edge.
 *   Raw captor streams are reachable via getMouseCaptor()/getTouchCaptor()
 *   (MouseCaptorEvents: click, rightClick, doubleClick, mouseup, mousedown, mousemove,
 *   mousemovebody, mouseleave, mouseenter, wheel — src/core/captors/mouse.ts:37).
 *   => Node dragging is implementable: downNode -> moveBody (+ viewportToGraph) -> upStage.
 *
 * Camera (src/core/camera.ts, src/sigma.ts:1759-1773)
 *   getCamera(): Camera; setCamera(camera). Camera has x/y/angle/ratio fields,
 *   getState(), setState(partial), updateState(fn), hasState, getPreviousState,
 *   animate(state, opts?, cb?), animatedZoom/animatedUnzoom/animatedReset, isAnimated,
 *   enable/disable, copy(), static from(state), min/maxRatio, enabled{Zooming,Panning,
 *   Rotation}, and a `clean` hook. Camera state is owned by the Sigma instance and is
 *   NOT touched by setGraph/refresh — it only resets when a new Sigma is constructed
 *   (constructor does `new Camera()`), which is why the renderer must outlive prop churn.
 *
 * Graph handling (src/sigma.ts:1789-1821)
 *   getGraph() / setGraph(newGraph) — setGraph unbinds handlers from the old graph, binds
 *   them to the new one and calls refresh(); it leaves the camera alone (it only nulls a
 *   stale hoveredNode/hoveredEdge). refresh() always re-reads the graph through
 *   forEachNode/forEachEdge, so in-place attribute mutation becomes visible on refresh.
 *   Indexing: node/edge display data live in plain records keyed by graph key
 *   (nodeDataCache/edgeDataCache), plus per-item program slots (nodeProgramIndex /
 *   edgeProgramIndex) and a numeric picking id (itemIDsIndex) assigned during process().
 *   Sigma also subscribes to graph events: nodeAdded/nodeDropped/nodeAttributesUpdated/
 *   eachNodeAttributesUpdated (+ edge equivalents)/edgesCleared/cleared (sigma.ts:664).
 *
 * Coordinate conversion (src/sigma.ts:2221-2316)
 *   graphToViewport(point, override?) / viewportToGraph(point, override?), plus the framed
 *   variants framedGraphToViewport / viewportToFramedGraph, viewRectangle(),
 *   getGraphToViewportRatio(), getViewportZoomedState(), getDimensions(),
 *   getGraphDimensions(), getBBox(), getCustomBBox(), setCustomBBox().
 *
 * Auto-rescale / normalization (src/sigma.ts process():726-869, utils/normalization.ts)
 *   Graph space is mapped into a [0,1]x[0,1] box by a normalization function built from
 *   the graph's node extent: `normalizationFunction = createNormalizationFunction(
 *   customBBox || nodeExtent)`. It is (re)computed inside process(), i.e. on EVERY full
 *   refresh and on every refresh that does not pass skipIndexation, not just at
 *   construction — so moving nodes rescales the whole view frame by frame. To pin it:
 *   call setCustomBBox({x:[minX,maxX], y:[minY,maxY]}) (also pins getGraphDimensions), or
 *   set `autoRescale: false` (then the extent is forced to viewport-sized, i.e. 1 graph
 *   unit = 1 pixel, and stagePadding is ignored — see getStagePadding()).
 *
 * IcebugSigmaGraph (src/icebug.ts)
 *   Constructor takes either {directed, nodes, csr:{indptr, indices, edgeIds}, edgeAttributes,
 *   edgeKeys} or an edge list {directed, nodes, edges} (converted to CSR internally).
 *   - Node attribute OBJECTS ARE RETAINED BY REFERENCE: `nodeAttributes = nodes.map(n =>
 *     n.attributes)` (icebug.ts:139). Mutating the object you passed in mutates what
 *     getNodeAttributes/forEachNode return; a following sigma.refresh() picks it up.
 *     (The Arrow `nodeTable`/`edgeTable` are one-shot snapshots built in the constructor
 *     and do NOT track later mutation — sigma never reads them.)
 *   - setNodeAttribute(node, name, value) exists: it REPLACES the attribute object with a
 *     spread copy (so it breaks reference identity with the object you passed in) and emits
 *     `nodeAttributesUpdated`, which makes sigma re-process that node and schedule a
 *     render. There is no bulk position writer, and no setEdgeAttribute.
 *   - Nodes/edges CANNOT be added or removed after construction (no addNode/dropNode/
 *     addEdge/dropEdge/clear); structure changes mean building a new graph + setGraph().
 *   - Iteration order: forEachNode/nodes() follow the constructor's `nodes` array order
 *     (insertion). forEachEdge/edges() follow CSR order — grouped by source node, in
 *     indptr/indices order — which is NOT the order of the `edgeAttributes`/`edgeKeys`
 *     arrays unless the CSR happens to be built that way.
 *   - Implements the SigmaGraph interface (src/graph.ts) and extends EventEmitter, so
 *     graph.emit('eachNodeAttributesUpdated', { hints: { attributes: ['x','y'] } }) is a
 *     valid way to tell sigma "everything moved".
 *
 * Feeding live positions (what the above adds up to)
 *   Mutate the node-attribute objects handed to the constructor in place — they are the
 *   very objects the graph keeps — then call sigma.refresh() (or scheduleRefresh()) once
 *   per frame. Do NOT loop over setNodeAttribute (object copy + one scheduled re-process
 *   per call), and note that `animateNodes` from sigma/utils does exactly that. Reducer-
 *   supplied x/y also works but leaves the bounding box on the stale graph coordinates.
 *   Pin the frame with setCustomBBox(...) if the view should not rescale as nodes move.
 *
 * Environment gotcha
 *   Importing the ROOT entry ('sigma', and therefore 'sigma/settings') evaluates
 *   WebGL2RenderingContext at module scope, so it throws outside a DOM — node-side tests
 *   can import 'sigma/icebug' but not 'sigma'.
 */

export { default as Sigma } from 'sigma'
export { IcebugSigmaGraph } from 'sigma/icebug'

export type { Attributes, SigmaGraph } from 'sigma'
export type { Camera, MouseCaptor, TouchCaptor } from 'sigma'
export type { Settings } from 'sigma/settings'
export type {
  IcebugSigmaGraphCSROptions,
  IcebugSigmaGraphEdgeListOptions,
  IcebugSigmaGraphOptions,
} from 'sigma/icebug'
export type {
  CameraState,
  CoordinateConversionOverride,
  Coordinates,
  Dimensions,
  EdgeDisplayData,
  Extent,
  MouseCoords,
  MouseInteraction,
  NodeDisplayData,
  PartialButFor,
  SigmaEdgeEventPayload,
  SigmaEventPayload,
  SigmaEvents,
  SigmaEventType,
  SigmaNodeEventPayload,
  SigmaStageEventPayload,
  WheelCoords,
} from 'sigma/types'
export type { CameraEvents, MouseCaptorEvents, TouchCaptorEvents } from 'sigma/types'
export type { AnimateOptions } from 'sigma/utils'
