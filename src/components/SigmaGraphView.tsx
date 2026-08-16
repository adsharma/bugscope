import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react'
import { IcebugSigmaGraph, Sigma } from '../vendor/sigma-runtime.js'
import type { AnimateOptions, CameraState, Extent, MouseCoords } from '../vendor/sigma-runtime.js'
import type { GraphNode, NormalizedGraphData, NormalizedGraphLink } from '../types/graph.ts'
import { isExpanderNode, parseClusterNodeId } from '../graph/clusters.ts'
import { graphCsrArrays } from '../graph/csr.ts'
import { drawSigmaEdgeLabel, drawSigmaLabel, drawSigmaNode } from '../graph/draw.ts'
import { resolveBirths, resolveDeaths } from '../graph/genealogy.ts'
import type { BirthAnchor, Genealogy } from '../graph/genealogy.ts'
import { useForceLayout } from '../hooks/useForceLayout.ts'
import type { SeedPlan } from '../hooks/useForceLayout.ts'
import {
  applyBandEdgeFrame,
  applyBandFrame,
  bandClickTarget,
  bandEdgeSides,
  bandWeightOf,
  buildBandPlan,
  fillBandCoarseTargets,
} from '../lib/bandFrame.ts'
import type { BandChannels, BandEdgeSide, BandGeometry, BandPlan } from '../lib/bandFrame.ts'
import type { BBox, MutablePosition } from '../lib/forceSeam.ts'
import { bboxCovers, positionsBBox, toBandForceInput, toForceGraphInput, writePositions } from '../lib/forceSeam.ts'
import { classifySwap, swapPolicy } from '../lib/swapClass.ts'
import type { PictureKey } from '../lib/swapClass.ts'
import { BIRTH_RING_FRACTION, buildWarmSeed } from '../lib/warmSeed.ts'
import { altitudeFromCameraRatio, bandProgress } from '../lib/zoomLadder.ts'
import { buildIndex } from '../lib/sage/force/core/graph.ts'
import { beginBboxEase, bboxesEqual, stepBboxEase } from '../lib/bboxEase.ts'
import { CAMERA_ANIMATE_DEFAULTS, createCameraTween, resolveCameraEasing } from '../lib/cameraTween.ts'
import type { BBoxEase } from '../lib/bboxEase.ts'
import { pickEdgeAt, pickNodeAt } from '../lib/cpuPicking.ts'
import type { PickEdgeSpec } from '../lib/cpuPicking.ts'
import { createDragMapping, sameCameraState } from '../lib/dragMapping.ts'
import type { CameraStateLike, DimensionsLike, DragMapping, Point } from '../lib/dragMapping.ts'
import { createFrameInbox } from '../lib/frameInbox.ts'
import {
  DRAG_ALPHA_TARGET,
  IDLE_DRAG,
  canDrag,
  clearMoved,
  isCameraPan,
  markMoved,
  pressDown,
  pressUp,
} from '../lib/dragState.ts'
import type { DragState } from '../lib/dragState.ts'
import {
  TRANSITION_HIDE_BELOW,
  applyColorFrame,
  applyEdgeFrame,
  applyTweenFrame,
  bboxSpan,
  buildColorFades,
  fillTweenTargets,
  isTransitionDone,
  seedTargets,
  stepEdgeMix,
  transitionOpts,
  unionLinks,
  unionNodes,
} from '../lib/drillTransition.ts'
import type { ColorFade, EdgeLifecycle, EnteringNode, OutgoingNode } from '../lib/drillTransition.ts'
import type { ReconcileOpts } from '../lib/sage/field/lod/keyedTween.ts'
import { fillFlexPositions, labelFlexParams, sameIdSet } from '../lib/labelFlex.ts'
import { raf } from '../lib/rafLoop.ts'
import { FlexSet } from '../lib/sage/field/altitude/flex.ts'
import { KeyedTweenLayer } from '../lib/sage/field/lod/keyedTween.ts'
import type { TweenTarget } from '../lib/sage/field/lod/keyedTween.ts'
import type { ForceParams } from '../lib/sage/force/core/types.ts'
import { viewportAffine } from '../render/viewTransform.ts'
import { FIT_DURATION_MS, SIGMA_SETTINGS, STAGE_PADDING } from '../render/settings.ts'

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
  // A node too small to be worth drawing. NOT the same as size 0: sigma's applyNodeDefaults
  // rewrites a falsy size to 2 (sigma.ts:75), so "size 0" reaches the GPU as a 2px dot — which is
  // exactly what every dead ghost used to leave behind for the rest of a transition. The node
  // program skips a hidden item outright, and the edge program skips any edge with a hidden
  // endpoint, which is what takes a dead ghost's edges with it.
  hidden: boolean
  // Sigma runs its OWN label competition on top of ours: process() buckets every node into a
  // labelGrid and renderLabels() draws only what `getLabelsToDisplay(cameraRatio, labelDensity)`
  // returns, plus whatever carries forceLabel (sigma.ts:1013-1014). Leaving that on would mean two
  // budgets fighting — flex would pick five labels and sigma's grid would silently drop two of
  // them, and which two would change with the camera. Marking exactly the labels flex admitted as
  // forced bypasses the grid, so the budget on screen is the budget flex computed.
  forceLabel: boolean
}

interface SigmaEdgeAttributes extends Record<string, unknown> {
  size: number
  color: string
  label: string
  forceLabel: boolean
}

interface SigmaGraphViewProps {
  graphData: NormalizedGraphData
  /** How many labels the screen-space competition may admit (excluding forced admissions). */
  labelBudget: number
  /** Always labelled, whatever the competition says — the node the user just navigated to. */
  focusedNodeId: string | null
  newlyExpandedNodeIds: Set<string>
  darkMode: boolean
  alwaysShowEdgeLabels: boolean
  layoutParams?: Partial<ForceParams>
  /**
   * Identity of the PICTURE this graph is (lib/swapClass.ts). Two consecutive keys are what decide
   * what KIND of swap the graph change is — a new world, a drill, a rung morph, an in-place edit —
   * and therefore how much of the picture on screen the incoming one inherits: whether the kernel
   * is warm-started, how much energy it gets, whether the pinned frame survives, and whether the
   * camera re-fits. Every one of those answers is wrong for at least one of the four kinds, which
   * is why the classification exists rather than a single "is this new?" boolean.
   */
  pictureKey: PictureKey
  /**
   * Who came from whom in the SOURCE graph (graph/genealogy.ts): the parent a newborn is seeded at
   * and the successor a ghost travels into, both by identity rather than by proximity.
   */
  genealogy: Genealogy
  /** The clicked expander and the nodes it revealed — a birth link the hierarchy cannot express. */
  birthAnchor?: BirthAnchor | null
  /**
   * The band `graphData` is a two-level union of, or null on every plateau. Non-null means the
   * camera altitude is between two ladder levels: the kernel simulates only the FINE stratum, and
   * a per-frame presence value p (a pure function of the camera ratio over this geometry) drives
   * every visual channel of the crossfade.
   */
  bandSpec?: BandGeometry | null
  /** Every camera move, with whether it is mid-animation (a settling zoom, our own fit). */
  onCameraRatio?: (ratio: number, animating: boolean) => void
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
// Expanders are the one node kind whose colour is not the palette's to decide, and '#999' is what a
// node the current lookup cannot resolve falls back to.
const EXPANDER_NODE_COLOR = '#f59e0b'
const UNKNOWN_NODE_COLOR = '#999'

// The colour a node is drawn in when nothing is fading it. Shared by the reducer and by the
// transition's colour channel, which needs the same answer for a node in the OUTGOING picture.
function nodeDisplayColor(node: GraphNode, getNodeColor: (node: GraphNode) => string): string {
  return isExpanderNode(node) ? EXPANDER_NODE_COLOR : getNodeColor(node)
}

// Deterministic layout: the same graph always lands in the same arrangement (Halton init +
// seeded PCG inside the kernel — no Math.random anywhere in the sim).
const FORCE_SEED = 42

// The kernel's own link rest length (useForceLayout's DEFAULT_PARAMS), for the caller that does not
// override it. Only the birth-ring radius reads this — it is a fraction of the natural node spacing,
// so it has to know what that spacing is.
const DEFAULT_LINK_DISTANCE = 30

// Sigma recomputes its graph -> [0,1]² normalization from the node extent on EVERY full refresh
// (sigma.ts process():736-747), so an unpinned frame would rescale every single frame and make
// a live layout breathe. setCustomBBox pins it for the whole settling run.
//
// The pin starts at the kernel's initial extent blown up by INITIAL_BBOX_PADDING. That alone is
// not enough: the layout EXPANDS as it relaxes (measured ~4.4x on a 200-node / 400-edge graph),
// and anything outside a pinned box is simply drawn outside the frame. So the pin is grow-only —
// once the real extent no longer fits, it is re-pinned to GROWTH_BBOX_PADDING times the current
// extent. The headroom makes each re-pin buy ~50% more room, so a full run re-pins a handful of
// times rather than every frame: the view zooms out a few times instead of breathing. The single
// shrink is the final snap to the true extent when the layout settles.
const INITIAL_BBOX_PADDING = 2
const GROWTH_BBOX_PADDING = 1.5
const SETTLED_BBOX_PADDING = 1

// Zoom-to-fit, matching the force renderer's post-fetch `zoomToFit(400)`.
//
// WHERE THE FIT ACTUALLY COMES FROM. Camera.animatedReset (core/camera.ts) animates to
// {x: 0.5, y: 0.5, ratio: 1, angle: 0} — nothing about the graph, just the camera's home. That
// home IS the framed fit, because of what the custom bbox does to the two maps between world and
// screen: createNormalizationFunction(customBBox) sends the bbox centre to (0.5, 0.5) and divides
// by max(bboxWidth, bboxHeight), so the bbox lands centred inside [0,1]²; matrixFromCamera then
// scales the [0,1]² box to fill min(width, height) − 2·stagePadding at ratio 1, with
// getCorrectionRatio compensating the viewport aspect. So "camera home + custom bbox equal to the
// node extent" is exactly "the graph, centred, filling the stage".
//
// But an UNTOUCHED camera is already at that home, so on the normal path animatedReset animates
// nothing and emits nothing (camera.ts:157). The motion the eye reads as a fit is entirely the
// bbox landing on the node extent — which is why the bbox is now eased (lib/bboxEase.ts) instead
// of swapped, and why this reset is fired alongside that ease rather than instead of it: it is a
// no-op at home and a real animation for a camera the user (or a drill) moved away from home.
//
// The 400ms duration is pinned in src/render/settings.ts (FIT_DURATION_MS) — the Part 2 table's
// "fit uses explicit 400ms" override of the 150ms camera animate default.

// What an edge fades to and from: the canvas behind it (--bg-primary, src/index.css). An edge mixed
// all the way to this is indistinguishable from the background, which is what "not drawn yet" and
// "gone" both have to look like.
function stageColor(darkMode: boolean) {
  return darkMode ? '#1a1a1a' : '#ffffff'
}

function sigmaLabelBackgroundColor(darkMode: boolean) {
  return darkMode ? 'rgba(248, 250, 252, 0.94)' : 'rgba(255, 255, 255, 0.9)'
}

function sigmaEdgeLabelBackgroundColor(darkMode: boolean) {
  return darkMode ? 'rgba(248, 250, 252, 0.92)' : 'rgba(255, 255, 255, 0.92)'
}

// DEV-only: one line per `new Sigma(...)`, so the browser checklist can prove the
// renderer is constructed exactly once per mount.
let sigmaConstructionCount = 0

interface SigmaGraphBundle {
  graph: IcebugSigmaGraph<SigmaNodeAttributes, SigmaEdgeAttributes>
  nodesById: Map<string, GraphNode>
  attrsById: Map<string, SigmaNodeAttributes>
  /** The edge attribute objects, in LINK order. IcebugSigmaGraph keeps these very objects (it
   *  indexes them back through the CSR's edgeIds), which is what lets a transition frame fade an
   *  edge by mutating one. */
  edgeAttrs: SigmaEdgeAttributes[]
}

// One IcebugSigmaGraph plus the two lookups the render path needs. Shared by the per-graphData
// memo and by the transition's union graph, which is the whole reason it is a function: the union
// MUST reuse the incoming graph's attribute objects (`reuseAttrs`) so that both graphs move
// together and the swap at the end of the transition is a no-op visually.
function buildSigmaGraphBundle(
  data: NormalizedGraphData,
  getEdgeColor: (label: string) => string,
  reuseAttrs?: Map<string, SigmaNodeAttributes>,
): SigmaGraphBundle {
  const nodesById = new Map<string, GraphNode>()
  // The live mutation targets. IcebugSigmaGraph keeps these very objects
  // (`nodeAttributes = nodes.map(n => n.attributes)`), so mutating one here is what the
  // next refresh reads.
  const attrsById = new Map<string, SigmaNodeAttributes>()
  const nodes = data.nodes.map(node => {
    nodesById.set(node.id, node)
    // x/y start at the origin only as a placeholder: the seed effect writes the kernel's
    // deterministic initial layout into these objects before the renderer is constructed (on
    // mount) or swapped onto this graph (on a graph change), so nothing ever paints the
    // collapsed state. A reused object already holds the position it is being drawn at.
    const attributes: SigmaNodeAttributes = reuseAttrs?.get(node.id) ?? { x: 0, y: 0, nodeType: node.label }
    attrsById.set(node.id, attributes)
    return { key: node.id, attributes }
  })

  const edgeCounts = new Map<string, number>()
  const edgeAttributes: SigmaEdgeAttributes[] = data.links.map(link => {
    const edgeLabel = link.label === 'more' ? '' : link.label || ''
    return {
      size: 1.8,
      color: getEdgeColor(link.label || 'edge'),
      label: edgeLabel,
      forceLabel: Boolean(edgeLabel),
    }
  })
  const edgeKeys: string[] = data.links.map((link, index) => {
    const pairKey = `${link.source}->${link.target}`
    const pairIndex = edgeCounts.get(pairKey) || 0
    edgeCounts.set(pairKey, pairIndex + 1)
    return `${pairKey}#${pairIndex}-${index}`
  })
  const csr = graphCsrArrays(data)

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

  return { graph, nodesById, attrsById, edgeAttrs: edgeAttributes }
}

// The graph identity the RENDERER is currently showing, plus everything a later swap needs to know
// about the picture it is replacing. Held in a ref rather than derived, because the transition has
// to read the outgoing surface DURING the commit that already produced the incoming one.
interface RenderedBundle {
  graph: IcebugSigmaGraph<SigmaNodeAttributes, SigmaEdgeAttributes>
  nodesById: Map<string, GraphNode>
  attrsById: Map<string, SigmaNodeAttributes>
  getNodeSize: (node: GraphNode) => number
  /** The links of the picture this bundle is drawing — the outgoing half of the next union. */
  links: readonly NormalizedGraphLink[]
}

// A drill in flight. `graph` is on the renderer; `finalGraph` is what replaces it at the end.
interface ActiveTransition {
  graph: IcebugSigmaGraph<SigmaNodeAttributes, SigmaEdgeAttributes>
  nodesById: Map<string, GraphNode>
  attrsById: Map<string, SigmaNodeAttributes>
  /** Per-node display size for this frame — the reducer prefers it over getNodeSize. */
  sizeById: Map<string, number>
  /** Per-node display colour for the nodes whose colour is in flight (births and ghosts only). */
  colorById: Map<string, string>
  colorFades: ColorFade[]
  /** Union nodes that the incoming graph does NOT contain: the ghosts travelling out. */
  exitingIds: string[]
  /** The union's own links, so an interrupted transition can carry the ghost edges into the next. */
  links: NormalizedGraphLink[]
  /** The union's live edge attribute objects, and the two things a frame needs to write them: which
   *  picture each edge belongs to, and the colour it had before any fading started. */
  edgeAttrs: SigmaEdgeAttributes[]
  edgeKinds: EdgeLifecycle[]
  edgeBaseColors: string[]
  /** Shared 0 -> 1 fade progress for BOTH colour channels: every fade in a swap starts on the same
   *  frame, so one number describes all of them. */
  mix: number
  /** Reused TweenTarget objects, refilled from the kernel every frame (the layout is settling). */
  targets: TweenTarget[]
  /** Interleaved displayed positions for the union, for the grow-only bbox pin. */
  scratch: Float32Array
  /** Reconcile knobs, built ONCE at transition start — they carry this swap's `successorOf`, which
   *  is a fact about THESE two node sets and must not be re-derived from a later picture. */
  opts: ReconcileOpts
  frames: number
  finalGraph: IcebugSigmaGraph<SigmaNodeAttributes, SigmaEdgeAttributes>
  finalIds: string[]
  finalAttrsById: Map<string, SigmaNodeAttributes>
}

// A band in flight: the camera altitude is between two ladder levels and every channel of the
// picture is a function of the presence value p. Unlike ActiveTransition there is NO CLOCK in
// here — `targetP` is written by the camera handler (a pure function of the ratio over
// `geometry`), the frame loop applies it, and the same p always paints the same picture, which is
// what makes the crossfade scrubbable and a mid-band stop a genuine hold. All the writable
// surfaces (attribute objects, edge attributes, channel maps, the flex basisMul) belong to the
// INCOMING picture's own bundle, so when a transition happens to be staging ghosts on top the two
// layers touch disjoint state and the final setGraph lands on a band-consistent graph.
interface ActiveBand {
  geometry: BandGeometry
  plan: BandPlan
  channels: BandChannels
  /** The band graph's live attribute objects — applyBandFrame writes positions through these. */
  attrsById: Map<string, SigmaNodeAttributes>
  /** Band id -> index into the flex surface (and `basisMul`). Band nodes occupy the surface's
   *  leading indices in both the plain and the union case, so one map serves both. */
  surfaceIndexOf: (id: string) => number
  /** Per-surface-index label-candidacy weights, refilled by every band frame. Sized for the flex
   *  surface, so a transition's ghost tail keeps its zero-initialized slots (no candidacy). */
  basisMul: Float32Array
  /** Interleaved displayed positions of the band graph, for the grow-only bbox pin. */
  scratch: Float32Array
  /** The band graph's own edge attribute objects plus everything a frame writes them from. */
  edgeAttrs: SigmaEdgeAttributes[]
  edgeSides: BandEdgeSide[]
  edgeBaseColors: string[]
  edgeBaseLabels: string[]
  /** The presence last APPLIED (-1 until the first frame) and the one the camera asked for. */
  p: number
  targetP: number
  lastColorQ: number
}

// What the camera `updated` handler posts to its inbox: the ratio, plus whether the camera was
// mid-animation WHEN THE READING WAS TAKEN. The flag has to travel with the reading — the frame
// consumes it up to a frame later, by which time `camera.isAnimated()` may already answer
// differently, and the publisher's resting-only band demotion must judge the reading it was
// actually handed (the final `updated` of any camera animation arrives with isAnimated() false,
// which is the one reading allowed to demote).
interface CameraReading {
  ratio: number
  animating: boolean
}

// The EFFECTIVE DRAWN SIZE of a displayed node — the one authority both the nodeReducer and the
// CPU picking path resolve through, extracted so they can never disagree. Ownership order is the
// reducer's: the transition's tween channel while a drill runs (departures shrink away, arrivals
// grow in), then the band's p-scaled channel, then the plateau answer. `graphNode` is the caller's
// already-resolved lookup (the union's during a transition, the plain graph's otherwise) — passed
// in rather than re-derived because the reducer needs the same lookup for name and colour too.
// A value <= TRANSITION_HIDE_BELOW is drawn hidden (and is unhittable — sigma's node program
// zeroes a hidden node's slots, so it never reached the picking buffer either).
function effectiveNodeSize(
  id: string,
  graphNode: GraphNode | undefined,
  transition: ActiveTransition | null,
  band: ActiveBand | null,
  getNodeSize: (node: GraphNode) => number,
): number {
  const tweenSize = transition ? transition.sizeById.get(id) : undefined
  return tweenSize
    ?? band?.channels.sizeById.get(id)
    ?? (graphNode ? getNodeSize(graphNode) : 1)
}

// What the flex competition runs over: the CURRENTLY DISPLAYED node set in dense index order.
interface FlexSurface {
  ids: string[]
  attrsById: Map<string, SigmaNodeAttributes>
  pos: Float32Array
  /** Present only during a transition: 1 for a real node, 0 for a ghost. flex skips any index
   *  whose own allocation rolls under 0.5px, so a 0 multiplier takes ghosts out of candidacy
   *  entirely — a node on its way out must not spend a label slot. */
  basisMul: Float32Array | undefined
}

export function SigmaGraphView({ graphData, labelBudget, focusedNodeId, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, layoutParams, pictureKey, genealogy, birthAnchor, bandSpec, onCameraRatio, getNodeDisplayName, getNodeColor, getNodeSize, getEdgeColor, onNodeClick }: SigmaGraphViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const rendererRef = useRef<Sigma<SigmaNodeAttributes, SigmaEdgeAttributes> | null>(null)
  const hoveredEdgeRef = useRef<string | null>(null)
  // The HIGHLIGHT REDIRECT's record (see the instance patch in the construction effect): sigma's
  // hover paths asked for a highlights repaint. The frame consumes it once per tick, and parking
  // treats a set flag exactly like a non-empty inbox (the veto at the park decision).
  const highlightsDirtyRef = useRef(false)
  // A caller of the (redirected) scheduleRender is OWED a full render — that is the redirect's
  // contract — and the frame's next repaint() is what pays the debt. Tracked so the cheap
  // highlights-only path can never swallow a render someone was promised (e.g. a window resize
  // or a setSetting landing on the same tick as a hover).
  const renderOwedRef = useRef(false)
  // The bbox that is pinned RIGHT NOW. Held here because it is computed before the renderer
  // exists on mount (the seed effect runs ahead of the construction effect).
  const customBBoxRef = useRef<{ x: Extent; y: Extent } | null>(null)
  // Where the pinned frame is HEADING: the box the ease is aiming at, which is also the box the
  // grow-only coverage test is taken against (testing against the eased intermediate would re-aim
  // on every frame of every ease).
  const bboxTargetRef = useRef<BBox | null>(null)
  const bboxEaseRef = useRef<BBoxEase | null>(null)

  // The drag. `moved` is what swallows the click that trails a drag: sigma's own suppression
  // counts `draggedEvents`, but it increments AFTER the `sigmaDefaultPrevented` early-return
  // (captors/mouse.ts handleMove) — so a drag we intercept never registers there and the trailing
  // click would still fire `clickNode`. See lib/dragState.ts for the rest of the machine.
  const dragRef = useRef<DragState>(IDLE_DRAG)
  // The FROZEN pointer -> world map for the drag in flight (lib/dragMapping.ts). Rebuilt only when
  // the camera really moves; the bbox half never changes for the length of a drag.
  const dragMappingRef = useRef<
    { bbox: BBox; camera: CameraStateLike; dimensions: DimensionsLike; map: DragMapping } | null
  >(null)

  // THE INBOXES (lib/frameInbox.ts): the seam between input dispatch and the frame. The camera
  // `updated` handler and the drag's `moveBody` handler fire at pointer-event rates INSIDE
  // wheel/mousemove dispatch; everything downstream of their readings (band presence, the zoom
  // publisher and whatever React work it triggers, the pointer->world mapping, the kernel pin) is
  // frame work, so the handlers only record the latest reading here and wake the loop. The frame
  // consumes each inbox at most once per tick. (useRef's initializer re-runs per render and the
  // extras are discarded — a tiny throwaway closure, accepted for the ref's stability.)
  const cameraInboxRef = useRef(createFrameInbox<CameraReading>())
  const dragInboxRef = useRef(createFrameInbox<Point>())
  // The frame's half of the drag: pointer -> world through the frozen mapping, then the kernel
  // pin. Lives in a ref because the mapping machinery (dragMappingFor) is a closure over the
  // renderer, built by the construction effect; null while no renderer exists.
  const applyDragMoveRef = useRef<((pointer: Point) => void) | null>(null)

  // THE PICKING CACHE (see the instance patch in the construction effect). The fork resolved
  // "what is under the pointer?" by reading one pixel back from a GPU picking framebuffer on
  // EVERY wheel tick and EVERY mousemove — a synchronous readPixels, i.e. a full pipeline stall
  // (measured 1.05ms of visible flame-chart time, understating the stall). Replaced by CPU
  // hit-testing (lib/cpuPicking.ts) over the same data the reducer draws from, answered through
  // a once-per-frame cache:
  //   - pointerRef: the latest captor pointer position, an O(1) write per mousemove.
  //   - pickCacheRef: {gen, px, py, node, edge} — the answer for one position, stamped with the
  //     frame generation it was computed under. Fresh = this generation or the previous one
  //     (the codebase-wide ≤1-frame record-and-wake contract); a query off-position or stale
  //     recomputes on demand (a linear CPU scan, microseconds) and re-fills the cache.
  //   - pickGenRef: bumped once at the top of every frame(). While parked it is frozen — which
  //     keeps the cache valid indefinitely, exactly as long as the picture cannot change.
  //   - pickPostedRef: the one-pending guard for the `raf.before` precompute hook. The hook
  //     NEVER re-posts itself — posts come only from the pointer-move handler (while the loop
  //     runs) and from the frame's camera-reading branch — so a stationary pointer can never
  //     hold the loop awake.
  const pointerRef = useRef<Point | null>(null)
  const pickCacheRef = useRef<{
    gen: number
    px: number
    py: number
    node: string | null
    edge: string | null
  } | null>(null)
  const pickGenRef = useRef(0)
  const pickPostedRef = useRef(false)
  // The construction effect's poster (a closure over the renderer); the frame reaches it here.
  const postPickBeforeRef = useRef<(() => void) | null>(null)

  // THE one rAF slot this view owns. rafLoop keys callbacks by id and REPLACES on re-add, so
  // registering repeatedly is idempotent and a settled view costs nothing (the loop cancels its
  // own frame once the last callback leaves).
  const rafKey = useId()
  // Is the frame loop registered? wakeLoop's whole gate: a wake while the loop runs is a no-op.
  const loopRunningRef = useRef(false)

  const transitionRef = useRef<ActiveTransition | null>(null)
  // The band in flight (see ActiveBand). Rebuilt by the swap effect for every picture that has a
  // bandSpec, nulled for every picture that does not; the camera handler and the frame loop are
  // its only other writers (targetP / the applied channels).
  const bandRef = useRef<ActiveBand | null>(null)
  const prevBundleRef = useRef<RenderedBundle | null>(null)
  const flexSurfaceRef = useRef<FlexSurface | null>(null)
  const labelIdsRef = useRef<Set<string>>(new Set())
  // Set by the swap policy (armFit), consumed by that graph's FIRST settle. A drag or a param
  // reheat re-settles without re-arming it, so the camera is never yanked out from under the user.
  const fitPendingRef = useRef(false)
  // The key the CURRENT picture was committed with, and the answer the transition effect left for
  // the seed effect: "this swap preserves the frame you already have". Refs rather than derived
  // state because both are written and read inside effects of the same commit.
  const prevPictureKeyRef = useRef<PictureKey | null>(null)
  const preserveFrameRef = useRef(false)
  // Where the NEXT kernel starts (hooks/useForceLayout.ts). Written by the transition LAYOUT effect
  // below and read by useForceLayout's build PASSIVE effect — in that order, in the same commit,
  // which is the whole reason the seam is a ref and not a prop.
  const seedPlanRef = useRef<SeedPlan | null>(null)

  // Lazily constructed so a render never allocates one it throws away.
  const tweenLayerRef = useRef<KeyedTweenLayer | null>(null)
  const getTweenLayer = useCallback(() => {
    if (!tweenLayerRef.current) tweenLayerRef.current = new KeyedTweenLayer()
    return tweenLayerRef.current
  }, [])
  const flexRef = useRef<FlexSet | null>(null)
  const getFlexSet = useCallback(() => {
    if (!flexRef.current) flexRef.current = new FlexSet()
    return flexRef.current
  }, [])

  // The kernel's view of the graph. Same memo key as the sigma graph below, so the kernel and
  // the attribute objects are always rebuilt on the same commit. During a band the kernel gets
  // the FINE stratum only (lib/forceSeam.ts toBandForceInput): the coarse discs are never
  // simulated — they are drawn at their members' mean — so simulating them would only have each
  // disc repel its own children. `bandSpec` and `graphData` move in lockstep from App.
  const layoutGraphInput = useMemo(() => (
    bandSpec
      ? toBandForceInput(graphData, id => parseClusterNodeId(id)?.level === bandSpec.from)
      : toForceGraphInput(graphData)
  ), [graphData, bandSpec])
  const layout = useForceLayout({ graphInput: layoutGraphInput, params: layoutParams, seed: FORCE_SEED, seedPlanRef })

  // Only structural inputs rebuild the graph. `getEdgeColor` is listed because edge
  // styling is still baked into the graph, but the parent memoizes it with no
  // dependencies, so it never actually triggers a rebuild. Edges keep baked attributes
  // on purpose: an edgeReducer would visit edges in CSR order (grouped by source node),
  // which would change the order the edge palette hands out colors in.
  const { graph, nodesById, attrsById, edgeAttrs } = useMemo(
    () => buildSigmaGraphBundle(graphData, getEdgeColor),
    [graphData, getEdgeColor],
  )

  // Every input the renderer reads after construction lives here, so the reducers, the
  // draw callbacks and the event handlers can be registered once and still see current
  // values. (Generalizes the hoveredEdgeRef pattern this component already used.)
  const latestPropsRef = useRef({
    graph,
    nodesById,
    attrsById,
    layout,
    labelBudget,
    focusedNodeId,
    newlyExpandedNodeIds,
    darkMode,
    alwaysShowEdgeLabels,
    getNodeDisplayName,
    getNodeColor,
    getNodeSize,
    onNodeClick,
    onCameraRatio,
  })

  useEffect(() => {
    latestPropsRef.current = {
      graph,
      nodesById,
      attrsById,
      layout,
      labelBudget,
      focusedNodeId,
      newlyExpandedNodeIds,
      darkMode,
      alwaysShowEdgeLabels,
      getNodeDisplayName,
      getNodeColor,
      getNodeSize,
      onNodeClick,
      onCameraRatio,
    }
  }, [graph, nodesById, attrsById, layout, labelBudget, focusedNodeId, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, getNodeDisplayName, getNodeColor, getNodeSize, onNodeClick, onCameraRatio])

  // Pin (or re-pin) the normalization frame. Before the renderer exists this only records the
  // box; the construction effect applies whatever is recorded.
  //
  // NOTE what setCustomBBox does NOT do (sigma.ts:2341): it calls scheduleRender() — redirected
  // to wakeLoop by the instance patch in the construction effect — not needToProcess. So between
  // this call and the next `refresh()`, getGraphDimensions() answers with the NEW box while
  // normalizationFunction still holds the OLD one — sigma's own coordinate conversions are
  // internally inconsistent in that window. Everything that reads a projection (the label pass,
  // the drag mapping) is therefore ordered to run outside it.
  const applyBBox = useCallback((bbox: { x: Extent; y: Extent }) => {
    customBBoxRef.current = bbox
    rendererRef.current?.setCustomBBox(bbox)
  }, [])

  // Hard reset of the frame: no ease, no target history. For the seed effect, where a brand new
  // graph's initial box has nothing to travel from (and easing from the previous graph's frame
  // would be an animation between two unrelated pictures).
  const seedBBox = useCallback((bbox: BBox) => {
    bboxEaseRef.current = null
    bboxTargetRef.current = bbox
    applyBBox(bbox)
  }, [applyBBox])

  // Aim the frame at a new box. This is the ONLY caller of applyBBox during a run: a re-pin is an
  // animation, not a swap (see lib/bboxEase.ts for the measured jumps this replaces).
  const aimBBox = useCallback((target: BBox) => {
    const current = customBBoxRef.current
    if (!current) { seedBBox(target); return }
    if (bboxesEqual(bboxTargetRef.current ?? current, target)) return
    bboxTargetRef.current = target
    bboxEaseRef.current = beginBboxEase(current, target)
  }, [seedBBox])

  // Land an ease immediately. Used when a drag starts mid-ease: the drag freezes the frame and
  // snapshots it, so the frame has to be somewhere final before the snapshot is taken.
  const finishBBoxEase = useCallback(() => {
    const ease = bboxEaseRef.current
    if (!ease) return
    bboxEaseRef.current = null
    applyBBox(ease.to)
  }, [applyBBox])

  // ONE whole-graph repaint. `refresh()` with no options over
  // `graph.emit('eachNodeAttributesUpdated', ...)`: sigma's handler for that event
  // (sigma.ts:572-581) runs `forEachNode(updateNode)` and THEN calls
  // `refresh({ partialGraph: { nodes: graph.nodes() } })`, whose own loop runs `updateNode` on
  // every node a second time — the node reducer would be invoked twice per node per frame.
  // Plain `refresh()` touches each node once. It re-adds edges too, but that is not avoidable
  // work: `process()` (which any x/y change forces) already re-runs every node AND edge
  // program fill from scratch. `skipIndexation: true` is invalid here by definition — x/y move.
  const repaint = useCallback(() => {
    rendererRef.current?.refresh()
  }, [])

  // The lightweight highlights pass — exactly what sigma's own scheduled hover frame ran
  // (sigma.ts:1241-1248): renderHighlightedNodes() then renderEdgeLabels(). Both are PRIVATE on
  // the class, which at runtime means plain methods the type system merely hides — the cast is
  // access, not mutation. Called by the frame's cheap path when the highlight flag is the only
  // dirty work of a tick: the full refresh (reducers + program fills over every node and edge)
  // would redraw an identical picture under an updated hover overlay.
  const renderHighlightsOnly = useCallback(() => {
    const renderer = rendererRef.current as unknown as {
      renderHighlightedNodes(): void
      renderEdgeLabels(): void
    } | null
    if (!renderer) return
    renderer.renderHighlightedNodes()
    renderer.renderEdgeLabels()
  }, [])

  const parkLoop = useCallback(() => {
    loopRunningRef.current = false
    raf.remove(rafKey)
  }, [rafKey])

  // Apply the band's target presence RIGHT NOW: positions (coarse centroids + fine marriage),
  // both size/colour/weight channels, and the edge frame, all as pure functions of targetP. The
  // frame loop's per-frame call, the seed effect's pre-paint call and the swap effect's
  // settle-the-outgoing-band call are all this one function, which is what keeps them exactly
  // consistent.
  const applyBandNow = useCallback((band: ActiveBand, positions: Float32Array) => {
    band.p = band.targetP
    band.lastColorQ = applyBandFrame({
      plan: band.plan,
      positions,
      p: band.p,
      attrsById: band.attrsById,
      channels: band.channels,
      basisMul: band.basisMul,
      surfaceIndexOf: band.surfaceIndexOf,
      lastColorQ: band.lastColorQ,
    })
    applyBandEdgeFrame(
      band.edgeAttrs,
      band.edgeSides,
      band.edgeBaseColors,
      band.edgeBaseLabels,
      stageColor(latestPropsRef.current.darkMode),
      band.p,
    )
  }, [])

  // The bbox of what is actually ON SCREEN. Outside a transition that is the kernel's own
  // interleaved buffer; during one it is the union's displayed positions, ghosts included — a
  // ghost travelling out still has to stay inside the pinned frame or it is drawn off-stage.
  // During a band the honest read is likewise the DRAWN positions, not the kernel's: at low p the
  // children sit on the marriage lerp near their centroids, and framing the kernel's relaxed
  // extent would frame a picture that is not on screen.
  const displayedBBox = useCallback((positions: Float32Array | null, padding: number): BBox | null => {
    const transition = transitionRef.current
    if (transition) {
      const scratch = transition.scratch
      let i = 0
      // Map iteration is insertion order, which is the union node order `scratch` was sized for.
      for (const attrs of transition.attrsById.values()) {
        if (i + 1 >= scratch.length) break
        scratch[i] = attrs.x
        scratch[i + 1] = attrs.y
        i += 2
      }
      return positionsBBox(i === scratch.length ? scratch : scratch.subarray(0, i), padding)
    }
    const band = bandRef.current
    if (band) {
      const scratch = band.scratch
      let i = 0
      for (const attrs of band.attrsById.values()) {
        if (i + 1 >= scratch.length) break
        scratch[i] = attrs.x
        scratch[i + 1] = attrs.y
        i += 2
      }
      return positionsBBox(i === scratch.length ? scratch : scratch.subarray(0, i), padding)
    }
    return positions ? positionsBBox(positions, padding) : null
  }, [])

  // Which nodes carry a label this frame: the in-view nodes nearest the viewport centre, capped at
  // the budget, with last frame's winners discounted so a pan does not strobe the set. Returns
  // whether the set actually changed — the parked pass repaints only when it did.
  const runLabelPass = useCallback((): boolean => {
    const renderer = rendererRef.current
    const surface = flexSurfaceRef.current
    if (!renderer || !surface) return false
    const { width, height } = renderer.getDimensions()
    if (!(width > 0) || !(height > 0)) return false

    // E1: the closed-form world→viewport affine from the owned coordinate authority
    // (src/render/viewTransform.ts), over ONE live frame — the pinned bbox, the LIVE camera
    // state and the live dimensions. The old 3-probe path forced sigma's graphToViewport to
    // rebuild its camera matrix from the live state but kept whatever normalisation process()
    // last built; the closed form pairs the same bbox for both halves, so the probe path's
    // frame-stale window is gone (docs/sigma-ectomy-plan.md Part 4 E1 risk note).
    const box = customBBoxRef.current
    if (!box) return false
    const cameraState = renderer.getCamera().getState()
    const affine = viewportAffine({
      bbox: box,
      camera: cameraState,
      dimensions: { width, height },
      padding: STAGE_PADDING,
    })
    if (!affine) return false

    fillFlexPositions(surface.ids, surface.attrsById, affine.ySign, surface.pos)
    const flex = getFlexSet()
    flex.step({
      pos: surface.pos,
      n: surface.ids.length,
      k: affine.k,
      tx: affine.tx,
      ty: affine.ty,
      width,
      height,
      params: labelFlexParams(bboxSpan(customBBoxRef.current), latestPropsRef.current.labelBudget),
      basisMul: surface.basisMul,
    })

    // `active` is the superset flex keeps eased (side >= 0.5 OR live); the LIVE subset is the
    // budget's actual winners. Labels are binary — there is no size channel to ease a losing one
    // out with — so the crisp live set is the honest read, and stickiness (not a fade tail) is
    // what stops it flickering.
    const next = new Set<string>()
    for (const index of flex.active) {
      if (flex.isLive(index)) next.add(surface.ids[index])
    }
    const changed = !sameIdSet(next, labelIdsRef.current)
    labelIdsRef.current = next
    return changed
  }, [getFlexSet])

  // Re-aim the competition at a new displayed node set. resize() drops every eased side and the
  // sticky set, which is correct: dense indices have just changed meaning.
  const setFlexSurface = useCallback((
    ids: string[],
    surfaceAttrs: Map<string, SigmaNodeAttributes>,
    basisMul: Float32Array | undefined,
  ) => {
    flexSurfaceRef.current = { ids, attrsById: surfaceAttrs, pos: new Float32Array(ids.length * 2), basisMul }
    getFlexSet().resize(ids.length)
    labelIdsRef.current = new Set()
    // The picking cache answered for the OLD surface's picture; a cached id may not even exist
    // in the graph about to land on the renderer. Every surface re-aim invalidates it.
    pickCacheRef.current = null
  }, [getFlexSet])

  // Fit = the camera's own home, because the pinned bbox is the graph's extent by then. See
  // FIT_DURATION_MS above for why animatedReset is a fit and not just a reset.
  const fitViewToGraph = useCallback(() => {
    const renderer = rendererRef.current
    if (!renderer) return
    void renderer.getCamera().animatedReset({ duration: FIT_DURATION_MS })
  }, [])

  // Drop the ghosts and put the real graph on the renderer. Nothing jumps, for two reasons: the
  // union shares the incoming graph's ATTRIBUTE OBJECTS, so the coordinates on screen are already
  // the incoming graph's coordinates, and the incoming graph's own edge attributes were never the
  // ones the transition faded (the union built its own throwaway set). What leaves with the union
  // is exactly what should: the ghosts, and the two scalar channels that were overriding the
  // reducer's ordinary answers.
  const finishTransition = useCallback(() => {
    const transition = transitionRef.current
    if (!transition) return
    transitionRef.current = null
    getTweenLayer().clear()
    // A live band keeps owning label candidacy: the final surface's leading indices are exactly
    // the band nodes (incoming order), so the band's basisMul re-arms as-is — a longer array than
    // the surface is fine for flex, which reads the first n entries.
    setFlexSurface(transition.finalIds, transition.finalAttrsById, bandRef.current?.basisMul)
    const renderer = rendererRef.current
    if (renderer && renderer.getGraph() !== transition.finalGraph) renderer.setGraph(transition.finalGraph)
  }, [getTweenLayer, setFlexSurface])

  // One transition frame. Returns whether a transition is STILL running afterwards — false both
  // when there was none and when this step was the last one.
  const stepTransition = useCallback((positions: Float32Array): boolean => {
    const transition = transitionRef.current
    if (!transition) return false
    const latest = latestPropsRef.current
    // Targets are re-read from the kernel EVERY frame: the incoming layout is still settling, so a
    // snapshot taken at the start of the drill would aim the ghosts at coordinates their successors
    // have already left. The RECONCILE KNOBS are the opposite — frozen at transition start (see
    // ActiveTransition.opts).
    //
    // When the incoming picture is a BAND (a band -> band jump staged ghosts on top of it), two
    // things change about the targets. Sizes come from the band's live channel, not getNodeSize:
    // the tween must chase the p-scaled sizes — base·p / base·(1−p) — or every band node would
    // ease toward its full plateau radius for the length of the transition. And the target list
    // must ALSO name the coarse discs: the kernel's ids cover only the fine stratum during a
    // band, and a live node the targets fail to name would read as exiting and be shrunk away.
    const band = bandRef.current
    const sizeOf = band
      ? (graphNode: GraphNode) => band.channels.sizeById.get(graphNode.id) ?? latest.getNodeSize(graphNode)
      : latest.getNodeSize
    let targetCount = fillTweenTargets(
      transition.targets, latest.layout.ids, positions, latest.nodesById, sizeOf,
    )
    if (band) {
      targetCount = fillBandCoarseTargets(transition.targets, targetCount, band.plan, band.channels)
    }
    transition.targets.length = targetCount
    const result = applyTweenFrame(
      getTweenLayer(),
      transition.targets,
      transition.opts,
      transition.attrsById,
      transition.sizeById,
      transition.exitingIds,
    )
    // The two colour channels. One shared progress value for the whole transition, and the stage
    // colour is re-read from the live props every frame so a theme flip mid-swap fades to the
    // right colour.
    transition.mix = stepEdgeMix(transition.mix)
    applyEdgeFrame(
      transition.edgeAttrs,
      transition.edgeKinds,
      transition.edgeBaseColors,
      stageColor(latest.darkMode),
      transition.mix,
    )
    applyColorFrame(transition.colorFades, transition.colorById, transition.mix)
    transition.frames += 1
    if (isTransitionDone(result, transition.frames)) {
      finishTransition()
      return false
    }
    return true
  }, [getTweenLayer, finishTransition])

  // THE FRAME — the app's single per-frame work site. SHAPE IS LOAD-BEARING:
  //
  //   0. bump the picking generation  (any pick cached two frames back is stale)
  //   1. consume inboxes  (camera -> band targetP + the zoom publisher; drag -> mapping + pin)
  //   2. layout.tick()
  //   3. positions -> attrs  (writePositions | applyBandFrame + applyBandEdgeFrame)
  //   4. stepTransition  (ghosts + scalar channels)
  //   5. bbox aim/ease  (+ the pending fit, fired alongside the final ease)
  //   6. repaint()  — the ONE renderer.refresh() of the frame; synchronous, and it cancels no
  //      deferred sigma render because the scheduler redirect means nothing else ever schedules one
  //   7. runLabelPass()  — post-repaint state; may trigger the single parking repaint
  //   8. park when atRest && no transition && no bbox ease && bandClean && inboxes empty
  //
  // Step 1 first: the pin and the band presence are inputs to the tick and the position write.
  // The transition writes AFTER the position write and on top of it, never instead of it: the
  // kernel owns position, and the transition owns only what is not in the kernel (the ghosts)
  // plus the scalar channels. `advanced` is computed up front because the park test has to see
  // whether the KERNEL moved, independently of whether the TRANSITION or the BBOX EASE is still
  // moving pixels.
  //
  // WHY THE LABEL PASS RUNS AFTER THE REPAINT. E1 changed the projection source: the label
  // pass now consumes the closed-form affine from src/render/viewTransform.ts over ONE live
  // frame (the pinned bbox + live camera), so sigma's torn-transform window no longer touches
  // the competition at all. The ordering constraint that remains is the opposite half of the
  // same story: the affine must read the bbox and dimensions AFTER this frame's repaint-side
  // writes (the bbox ease lands here), or it projects last frame's picture — the same sticky
  // wrong-set failure the probe path had. After the repaint both halves agree. The cost is that
  // a running frame paints last frame's set, which is invisible while everything is moving; the
  // parking frame pays for one extra repaint instead, and only when the set changed — the
  // single sanctioned second repaint, kept because a parked view's labels must be PAINTED, not
  // left for a next frame that will never come.
  const frame = useCallback((dt: number) => {
    const latest = latestPropsRef.current
    // `dt` is the loop's measured delta between its own ticks. Clamped: a backgrounded tab can
    // hand back a gap of seconds, which would jump the ease. Zero (the loop's first tick of a
    // running span — a parked gap is never handed out as a delta) gets the nominal frame.
    const dtMs = dt > 0 ? Math.min(64, dt) : 16
    // The picking generation: everything this frame is about to do (tick, band, transition,
    // repaint) can move the picture, so any pick cached two generations back is stale. Bumped
    // unconditionally — a run of frames with an unchanged picture merely re-computes a queried
    // pick once, while a frozen (parked) generation is what lets a parked picture's cache serve
    // forever. (The `raf.before` precompute runs BEFORE this bump, so its cache entry reads as
    // one generation old for the queries that arrive between this frame and the next — inside
    // the freshness window by construction.)
    pickGenRef.current += 1
    // Consume the highlight flag up front; a re-set during this frame (sigma emits synchronously
    // from inside a render) is caught by the park veto below, like a late inbox post.
    const highlightsDirty = highlightsDirtyRef.current
    highlightsDirtyRef.current = false

    // --- 1. the inboxes: everything the input handlers deferred to this tick ---
    // CAMERA. The targetP write comes FIRST, before the publisher call: when the reading is the
    // final resting one of a demoting zoom, the swap effect the publisher triggers settles the
    // outgoing band to exactly this target before harvesting it. targetP is a pure function of
    // the ratio over the band geometry — that is what makes a wheel notch's own 250ms zoom BE the
    // morph and a reversed wheel reverse it (no clock anywhere in ActiveBand). The publisher
    // (App's useZoomGranularity) is called AT MOST ONCE PER FRAME, with the reading's own
    // `animating` flag (see CameraReading); any React state it sets is batched from this rAF
    // callback and committed after the frame returns.
    const cameraReading = cameraInboxRef.current.take()
    if (cameraReading) {
      const cameraBand = bandRef.current
      if (cameraBand) {
        cameraBand.targetP = bandProgress(
          cameraBand.geometry.enter,
          cameraBand.geometry.top,
          altitudeFromCameraRatio(cameraReading.ratio),
        )
      }
      latest.onCameraRatio?.(cameraReading.ratio, cameraReading.animating)
      // A camera move changes what sits under a STATIONARY pointer (sizes and positions on
      // screen both shift), so re-arm the pick precompute for the next tick — the frame-dirty
      // post. Guarded one-pending, and the hook never re-posts itself: when the readings stop,
      // the posts stop, and the loop parks. (The last post can outlive the park by one store
      // tick — the before queue holds the store open to flush it — which is one CPU scan, once.)
      if (pointerRef.current) postPickBeforeRef.current?.()
    }
    // DRAG. One mapping + pin per frame from the LATEST pointer, instead of one per mousemove —
    // the pin is idempotent on position, so kernel semantics are unchanged. (endDrag flushes this
    // same inbox at event time, so a release never loses its final move or the moved flag.)
    const dragReading = dragInboxRef.current.take()
    if (dragReading) applyDragMoveRef.current?.(dragReading)

    const advanced = latest.layout.tick()
    const positions = latest.layout.readPositions()

    // --- position, then the transition on top of it ---
    // THE KERNEL OWNS POSITION, always — survivors and newborns alike, transition or not. It can,
    // because it was warm-started from the picture that was on screen: there is no discontinuity
    // for a tween to hide any more. What is left for the transition layer is what the kernel has no
    // opinion about: the GHOSTS (nodes in neither the graph nor the kernel, travelling into their
    // successor) and the scalar channels (size, colour). Both write on top of this, never instead
    // of it.
    //
    // During a BAND the band frame replaces the plain position write outright: it derives every
    // drawn position from the same kernel buffer (fine nodes on the marriage lerp, coarse discs at
    // their members' mean) and publishes the p-scaled channels alongside. Skipped when nothing
    // moved — neither the kernel nor targetP — so a parked mid-band hold costs the same nothing a
    // parked plateau does.
    const band = bandRef.current
    let transitionActive = false
    if (positions) {
      if (band) {
        if (band.targetP !== band.p || advanced || !latest.layout.isSettled()) {
          applyBandNow(band, positions)
        }
      } else {
        writePositions(positions, latest.layout.ids, latest.attrsById)
      }
      if (transitionRef.current) transitionActive = stepTransition(positions)
    }

    const atRest = !advanced && latest.layout.isSettled() && !transitionActive

    // --- the pinned frame ---
    // FROZEN FOR THE LENGTH OF A DRAG. The drag inverts pointer -> world through this box, so a box
    // that moved while the pointer was down would move the world point under a stationary pointer —
    // which, with the grow-only re-pin below feeding on the pin it just placed, is a runaway (10x
    // span in ~95 frames, measured). The dragged node may leave the frame meanwhile; the ordinary
    // grow/settle logic takes it back the moment the drag ends.
    if (!dragRef.current.nodeId) {
      const extent = displayedBBox(positions, SETTLED_BBOX_PADDING)
      if (extent) {
        if (atRest) {
          // The layout's true extent, which is what stock sigma would have computed itself. This is
          // the fit: the ease below is what makes it visible.
          aimBBox(extent)
        } else {
          // Grow-only: only re-pin when what is drawn has actually outgrown the frame we are
          // heading for (not the intermediate the ease is passing through).
          const aim = bboxTargetRef.current ?? customBBoxRef.current
          if (!aim || !bboxCovers(aim, extent)) {
            const grown = displayedBBox(positions, GROWTH_BBOX_PADDING)
            if (grown) aimBBox(grown)
          }
        }
      }
      const ease = bboxEaseRef.current
      if (ease) {
        const next = stepBboxEase(ease, dtMs)
        bboxEaseRef.current = next.done ? null : next
        applyBBox(next.current)
      }
    }

    // The camera half of the fit, fired ALONGSIDE the final bbox ease rather than after it: at the
    // camera's home it is a no-op (that home is the fit — see FIT_DURATION_MS), and when the camera
    // is NOT at home the two animations should be the same gesture, not a sequence.
    let firedFit = false
    if (atRest && fitPendingRef.current) {
      fitPendingRef.current = false
      firedFit = true
      fitViewToGraph()
    }

    // A live transition — or an unfinished bbox ease, or a band presence the loop has not applied
    // yet — holds the loop open even once the kernel has cooled: pixels are still moving (or about
    // to), and parking here would freeze them mid-flight. `bandClean` is normally guaranteed by
    // the apply above; it exists for the sliver where targetP moved after this frame's position
    // pass.
    const bandClean = !band || band.targetP === band.p
    const settled = atRest && !bboxEaseRef.current && bandClean

    // THE RENDER DECISION. Normally the frame's one repaint(). The exception — the HIGHLIGHTS-
    // ONLY CHEAP PATH — fires when the highlight flag was this tick's ONLY dirty work: no camera
    // or drag reading consumed, kernel at rest with no transition, no live bbox ease, band
    // presence applied, no fit fired, and no redirected scheduleRender caller owed a render
    // (`renderOwed` is read HERE, after the bbox section, because applyBBox itself goes through
    // setCustomBBox -> the redirect — a re-pinned frame owes the full repaint that follows).
    // Then the full refresh would redraw an identical picture, and sigma's own lightweight hover
    // pass repaints just the overlay: hovering a parked graph costs a flag and one cheap pass,
    // not a reducer sweep. The full repaint also covers a set flag for free — render() ends by
    // rendering highlighted nodes (sigma.ts:1335-1336) — which is why the flag needs no
    // repaint of its own on the normal path.
    const renderOwed = renderOwedRef.current
    const highlightsOnly = highlightsDirty && settled && !renderOwed
      && !cameraReading && !dragReading && !firedFit
    if (highlightsOnly) {
      renderHighlightsOnly()
    } else {
      renderOwedRef.current = false
      repaint()
    }
    // Runs on the cheap path too: it is what keeps a coincident wake honest (a style-effect or
    // resize wake landing on the same tick as a hover still gets its label re-rank, and a
    // changed set forces the full repaint below at the park).
    const labelsChanged = runLabelPass()
    // NON-EMPTY INBOXES veto the park, checked HERE — at the decision, after the repaint — not up
    // with `settled`: sigma can emit events synchronously from inside the render above, and a
    // reading posted there finds loopRunningRef still true, so its wakeLoop() was a no-op. The
    // next frame consumes it instead of a park stranding it. The highlight flag and a pending
    // owed render veto identically.
    if (settled && cameraInboxRef.current.isEmpty() && dragInboxRef.current.isEmpty()
      && !highlightsDirtyRef.current && !renderOwedRef.current) {
      // Parked: alpha is below alphaMin and the frame has landed, so nothing will move again until
      // a reheat — or, mid-band, until the camera writes a new targetP and wakes the loop. Drop
      // the rAF registration (zero work while idle; a HELD half-expanded band is exactly as idle
      // as a plateau). The label pass above is the first one this graph has run against its final
      // frame, so it is also the one whose result has to be painted rather than left for a next
      // frame that will never come.
      parkLoop()
      if (labelsChanged) repaint()
    }
  }, [repaint, renderHighlightsOnly, parkLoop, applyBBox, aimBBox, applyBandNow, displayedBBox, runLabelPass, stepTransition, fitViewToGraph])

  const startLoop = useCallback(() => {
    loopRunningRef.current = true
    raf.add(frame, { id: rafKey })
  }, [frame, rafKey])

  // THE ONLY WAKE MECHANISM. Everything that wants pixels to change goes through here; the frame
  // does the work and parks itself when nothing is left. A wake while the loop is running is a
  // no-op. (The dt the frame receives is the LOOP's own measurement, and stays honest across a
  // park either way: a fully stopped loop restarts with no previous timestamp — dt 0, treated as
  // nominal — and a loop kept alive by another registration hands the true delta.)
  //
  // Every wake source, enumerated:
  //   - the SCHEDULER REDIRECT (construction effect): every internal sigma scheduleRender /
  //     scheduleRefresh caller — sigma's own camera `updated` handler (sigma.ts ~:359), window
  //     resize (~:405), setSetting/setSettings (~:1939/:1970), setCustomBBox (:2343), and any
  //     refresh({ schedule: true })
  //   - the CAMERA INBOX post (our `updated` handler: pan, zoom, every camera-tween tick — the
  //     tween itself rides the same loop as a `${rafKey}:camtween` registration)
  //   - the HIGHLIGHT REDIRECT (construction effect): sigma's hover paths' own
  //     scheduleHighlightedNodesRender, now a dirty flag + wake (cheap pass or full repaint)
  //   - the renderer's `resize` event (labels re-rank against the new viewport)
  //   - HOVER (enterEdge/leaveEdge — the frame's repaint draws the highlight, ≤1 frame late)
  //   - the DRAG INBOX post (moveBody), and endDrag's cool-down after a released drag
  //   - the SEED effect (mount and every graph swap) and the layoutParams reheat effect
  //   - the STYLE effect (label competition re-run after a prop repaint)
  //
  // NOT a wake source: the picking machinery. The pointer-move recorder is a bare ref write, and
  // the pick precompute rides `raf.before` only while the loop is ALREADY running (or a camera
  // reading was just consumed) — a stationary pointer, or one moving over a parked picture,
  // wakes nothing (parked queries answer on demand from the CPU scan).
  const wakeLoop = useCallback(() => {
    if (!loopRunningRef.current) startLoop()
  }, [startLoop])

  // `wakeLoop` is stable today, but the drag handlers and the camera subscription are registered
  // once for the renderer's whole life; reaching through a ref keeps them correct even if a future
  // edit destabilizes the callback.
  const wakeLoopRef = useRef(wakeLoop)
  useEffect(() => { wakeLoopRef.current = wakeLoop }, [wakeLoop])
  const finishBBoxEaseRef = useRef(finishBBoxEase)
  useEffect(() => { finishBBoxEaseRef.current = finishBBoxEase }, [finishBBoxEase])

  // Park synchronously on a graph swap. A layout effect runs before the browser can paint or
  // run another rAF frame, which is what stops a frame from pairing the newly built kernel
  // (dense order for the NEW graph) with the previous graph's attribute objects. The seed
  // effect below re-registers once both sides are consistent again. Also the unmount teardown.
  useLayoutEffect(() => {
    parkLoop()
    return parkLoop
  }, [graph, parkLoop])

  // EVERY GRAPH SWAP PASSES THROUGH HERE, and this is where it is decided what the incoming picture
  // inherits from the outgoing one. Four things happen, in this order:
  //
  //   1. SETTLE THE OUTGOING BAND, if there is one with an unapplied targetP — so everything below
  //      harvests the picture at the presence the camera actually asked for (a clean edge unmount
  //      harvests the vanished stratum at size exactly 0, which is what keeps it ghost-free).
  //   2. CLASSIFY (lib/swapClass.ts). A new world, a drill, a rung morph or an in-place edit —
  //      four kinds, one policy table, because the right answer for the kernel, the frame and the
  //      camera is different for each and no single "is this new?" boolean can express that.
  //   3. SEED (lib/warmSeed.ts, via the SeedPlan ref). Written HERE, from a layout effect, and
  //      consumed by useForceLayout's build effect later in the same commit — so the kernel for the
  //      incoming graph is built already holding the picture on screen. Everything downstream is
  //      downstream of that: no teleport, no adoption, no eased survivor positions.
  //   4. REBUILD THE BAND AND STAGE THE GHOSTS. bandRef is replaced for the incoming picture (a
  //      plan + channels when bandSpec names one, null otherwise). Then, because IcebugSigmaGraph
  //      cannot gain or lose nodes, any swap that leaves ghosts behind is staged through a UNION
  //      graph — incoming nodes plus the ones on their way out — which stays on the renderer until
  //      the last ghost has shrunk away. The vendored KeyedTweenLayer owns those ghosts and their
  //      size/colour channels for that long; the band owns its own p-driven channels either way.
  //
  // Deliberately separate from the park effect above, and deliberately WITHOUT a cleanup: it has to
  // list every value it reads (all of which move in lockstep with `graph` today), and a re-run that
  // finds the graph unchanged must be a complete no-op. Folding it into the park effect would mean
  // any future drift between those values and `graph` parks the loop without anything restarting it.
  useLayoutEffect(() => {
    const prev = prevBundleRef.current
    const prevKey = prevPictureKeyRef.current
    // BOTH refs are written before the early return: StrictMode re-invokes this effect on the same
    // commit, and a key recorded only on the branch that does work would be one commit stale for
    // the swap after it.
    prevBundleRef.current = { graph, nodesById, attrsById, getNodeSize, links: graphData.links }
    prevPictureKeyRef.current = pictureKey
    // `prev.graph === graph` means nothing structural happened and there is nothing to transition
    // between.
    if (prev && prev.graph === graph) return

    const layer = getTweenLayer()
    const incomingIds = graphData.nodes.map(node => node.id)
    // The kernel's own dense order for the incoming picture — the whole graph normally, the fine
    // stratum during a band. This is the id set the warm seed and the birth-energy fraction are
    // measured over: only kernel BODIES matter to either.
    const kernelIds = buildIndex(layoutGraphInput).ids

    // Everything about the incoming picture's band, or null on a plateau. Built here — the same
    // layout effect that owns the rest of the swap — so the seed effect and the first frame
    // already see it. `targetP` starts at the live camera's own presence when a renderer exists
    // (a mount mid-notch starts mid-crossfade, exactly where the animation is); on the mount's
    // very first picture it starts on whichever side the previous rung named.
    const buildBand = (surfaceLength: number): ActiveBand | null => {
      if (!bandSpec) return null
      const plan = buildBandPlan({
        union: graphData,
        coarseLevel: bandSpec.from,
        fineIds: kernelIds,
        ancestorsOf: genealogy.ancestorsOf,
        getNodeSize,
        colorOf: graphNode => nodeDisplayColor(graphNode, getNodeColor),
      })
      const surfaceIndex = new Map(incomingIds.map((id, index) => [id, index] as const))
      const renderer = rendererRef.current
      const targetP = renderer
        ? bandProgress(bandSpec.enter, bandSpec.top, altitudeFromCameraRatio(renderer.getCamera().getState().ratio))
        : (prevKey?.rung === `L${bandSpec.to}` ? 1 : 0)
      return {
        geometry: { from: bandSpec.from, to: bandSpec.to, enter: bandSpec.enter, top: bandSpec.top },
        plan,
        channels: { sizeById: new Map(), colorById: new Map(), weightById: new Map() },
        attrsById,
        surfaceIndexOf: id => surfaceIndex.get(id) ?? -1,
        basisMul: new Float32Array(surfaceLength),
        scratch: new Float32Array(incomingIds.length * 2),
        edgeAttrs,
        edgeSides: bandEdgeSides(graphData.links, id => parseClusterNodeId(id)?.level === bandSpec.from),
        edgeBaseColors: edgeAttrs.map(attr => attr.color),
        edgeBaseLabels: edgeAttrs.map(attr => attr.label),
        p: -1,
        targetP,
        lastColorQ: -1,
      }
    }

    // The first picture of this mount: nothing to inherit from, so the kernel keeps its own cold
    // Halton start and the frame is seeded outright.
    if (!prev) {
      preserveFrameRef.current = false
      fitPendingRef.current = true
      layer.clear()
      bandRef.current = buildBand(incomingIds.length)
      setFlexSurface(incomingIds, attrsById, bandRef.current?.basisMul)
      return
    }

    // The OUTGOING band, before anything harvests the picture. A pending targetP the frame loop
    // never got to apply (the camera event that demoted the band wrote it in the same breath) is
    // settled NOW, against the outgoing kernel — so a clean edge unmount harvests the vanished
    // stratum at size EXACTLY 0 (skipped below, no ghosts) and the survivors at their true
    // plateau positions, and a forced mid-band unmount harvests every half-dissolved disc at the
    // size it is actually drawn.
    const prevBand = bandRef.current
    if (prevBand && prevBand.targetP !== prevBand.p) {
      const outgoingPositions = layout.readPositions()
      if (outgoingPositions) applyBandNow(prevBand, outgoingPositions)
    }

    // The picture on screen RIGHT NOW — the union surface when a drill is already in flight, the
    // previous graph's surface otherwise. That is what makes an interruption safe: the second
    // drill re-seeds from wherever the ghosts and survivors currently are rather than from some
    // resting layout, so no state accumulates across drills. A live band's per-node sizes fill
    // the same role the transition's do: they ARE the drawn sizes.
    const active = transitionRef.current
    const sourceNodes = active ? active.nodesById : prev.nodesById
    const sourceAttrs = active ? active.attrsById : prev.attrsById
    const sourceSizes = active ? active.sizeById : prevBand ? prevBand.channels.sizeById : null
    const outgoing: OutgoingNode[] = []
    const drawnById = new Map<string, MutablePosition>()
    for (const [id, node] of sourceNodes) {
      const attrs = sourceAttrs.get(id)
      if (!attrs) continue
      const size = sourceSizes?.get(id)
      if (size === 0) continue                    // a ghost that already faded out; do not revive it
      outgoing.push({ node, x: attrs.x, y: attrs.y, size: size ?? prev.getNodeSize(node) })
      drawnById.set(id, { x: attrs.x, y: attrs.y })
    }

    // --- what kind of swap is this, and what does the incoming picture inherit? ---------------
    const kind = classifySwap(prevKey, pictureKey)
    const entering = incomingIds.filter(id => !drawnById.has(id))
    const outgoingIds = new Set(drawnById.keys())
    const births = resolveBirths(entering, outgoingIds, genealogy, birthAnchor)
    // The birth fraction is measured over KERNEL BODIES, not over the incoming node list: a band
    // mounted from its fine plateau adds coarse discs to the PICTURE but not a single body to the
    // kernel, and the morph policy must read that as pure-survivor (alpha 0.1) rather than stir a
    // settled layout the user is merely scrubbing over.
    let kernelBirths = 0
    for (const id of kernelIds) {
      if (!drawnById.has(id)) kernelBirths += 1
    }
    const policy = swapPolicy(kind, kernelIds.length > 0 ? kernelBirths / kernelIds.length : 0)

    preserveFrameRef.current = policy.preserveFrame
    if (policy.armFit) fitPendingRef.current = true

    // THE WARM START (step 3 above): survivors at the exact coordinates they are being drawn at,
    // newborns on a small ring around their TRUE parent (or exactly on it, for an only child of a
    // non-body — lib/warmSeed.ts), and `alpha` as this swap's energy — enough to relax the seams,
    // not enough to reshuffle the part of the picture the user is looking at. Seeded over the
    // KERNEL ids: coarse band nodes are never bodies, so seeding them would be dead weight. A
    // `fresh` swap gets an empty plan and keeps the kernel's own cold start.
    seedPlanRef.current = {
      input: layoutGraphInput,
      positions: policy.warmSeed
        ? buildWarmSeed({
          ids: kernelIds,
          drawnById,
          parentById: births,
          ring: BIRTH_RING_FRACTION * (layoutParams?.linkDistance ?? DEFAULT_LINK_DISTANCE),
        })
        : new Map(),
      alpha: policy.alpha,
    }

    const { nodes: unionNodeList, exitingIds } = unionNodes(graphData.nodes, outgoing)
    transitionRef.current = null

    // The incoming picture's band replaces the outgoing one's outright — same lifecycle as the
    // transition ref. Its basisMul is sized for whichever flex surface the branch below installs
    // (the plain incoming set on a hard swap, the ghost-carrying union otherwise); band nodes
    // occupy the leading indices of both, and a ghost tail keeps its zeros (no label candidacy).
    const hardSwap = kind === 'fresh' || exitingIds.length === 0
    const nextBand = buildBand(hardSwap ? incomingIds.length : unionNodeList.length)
    bandRef.current = nextBand

    if (import.meta.env.DEV) {
      console.debug('[SigmaGraphView] swap', {
        kind, births: births.size, exits: exitingIds.length, alpha: policy.alpha,
      })
      if (nextBand) {
        console.debug('[SigmaGraphView] band', {
          mounted: true, from: nextBand.geometry.from, to: nextBand.geometry.to, p: nextBand.targetP,
        })
      } else if (prevBand) {
        console.debug('[SigmaGraphView] band', {
          unmounted: true, from: prevBand.geometry.from, to: prevBand.geometry.to, p: prevBand.p,
        })
      }
    }

    // Nothing to animate. Either nothing is leaving — which is every CLEAN band mount and unmount:
    // mounting, the whole outgoing plateau is in the union; unmounting at an edge, the vanished
    // stratum was harvested at size exactly 0 and skipped — or this is a fresh world, where every
    // ghost would be travelling out of a picture that has nothing to do with the incoming one.
    // Hard swap; only a FORCED mid-band unmount (a drill click, the cluster-view toggle) falls
    // through to the ghost machinery below.
    if (hardSwap) {
      layer.clear()
      setFlexSurface(incomingIds, attrsById, nextBand?.basisMul)
      return
    }

    // The union's edges: the incoming set plus whatever the outgoing picture had and the incoming
    // one does not. Both sides were built with this same `getEdgeColor` already, so assembling the
    // union assigns no NEW palette key and cannot shift any existing edge colour.
    const { links: unionLinkList, kinds: edgeKinds } = unionLinks(
      graphData.links,
      active ? active.links : prev.links,
    )
    const union = buildSigmaGraphBundle(
      { nodes: unionNodeList, links: unionLinkList },
      getEdgeColor,
      attrsById,
    )
    // Ghosts got fresh attribute objects; plant them where they are being drawn.
    for (const item of outgoing) {
      if (attrsById.has(item.node.id)) continue
      const ghost = union.attrsById.get(item.node.id)
      if (!ghost) continue
      ghost.x = item.x
      ghost.y = item.y
    }

    // Where each ghost is going: the node that actually succeeds it, by identity. `null` — a
    // splitting parent, whose children are being born out of it — means fade in place, which the
    // old spatial merge could not express and got wrong every time (it slid the parent sideways
    // into whichever child happened to be nearest).
    const deaths = resolveDeaths(exitingIds, new Set(incomingIds), genealogy)

    // The seed: one reconcile against the outgoing set at its own current position and size, plus
    // the entering set at radius 0 (the grow-in). Every sprite is born on its own target, so the
    // ease is a no-op and nothing moves — but from the next frame on those sprites are the ones
    // travelling out and the ones growing in.
    const enteringSeeds: EnteringNode[] = entering.map(id => {
      const seeded = seedPlanRef.current?.positions.get(id)
      return { id, x: seeded?.x ?? 0, y: seeded?.y ?? 0 }
    })
    const opts = transitionOpts(key => deaths.get(key) ?? null)
    layer.clear()
    layer.reconcile(seedTargets(outgoing, enteringSeeds), opts)

    // The size channel's starting point. Ghosts and survivors at the size they are drawn at;
    // newborns at 0, because the reducer prefers this map over getNodeSize and the very first paint
    // of the union must not show them at full radius. (This used to be produced by running a whole
    // transition frame from inside the seed effect — a hack that only existed because that frame
    // also owned position.)
    const sizeById = new Map<string, number>()
    for (const item of outgoing) sizeById.set(item.node.id, item.size)
    for (const id of entering) sizeById.set(id, 0)

    // The edge channel's starting point, for the same reason: the union graph is about to be put on
    // the renderer, and an entering edge must be AT the stage colour on that first paint rather
    // than at full strength between two endpoints that have not arrived yet.
    const edgeBaseColors = union.edgeAttrs.map(attr => attr.color)
    applyEdgeFrame(union.edgeAttrs, edgeKinds, edgeBaseColors, stageColor(darkMode), 0)

    // …and the node-colour channel's. The union holds every node of both pictures, so one lookup
    // answers for a newborn, its parent, a ghost and its successor alike.
    const colorFades = buildColorFades(births, deaths, id => {
      const node = union.nodesById.get(id)
      return node ? nodeDisplayColor(node, getNodeColor) : undefined
    })
    const colorById = new Map<string, string>()
    applyColorFrame(colorFades, colorById, 0)

    transitionRef.current = {
      graph: union.graph,
      nodesById: union.nodesById,
      attrsById: union.attrsById,
      sizeById,
      colorById,
      colorFades,
      exitingIds,
      links: unionLinkList,
      edgeAttrs: union.edgeAttrs,
      edgeKinds,
      edgeBaseColors,
      mix: 0,
      targets: [],
      scratch: new Float32Array(unionNodeList.length * 2),
      opts,
      frames: 0,
      finalGraph: graph,
      finalIds: incomingIds,
      finalAttrsById: attrsById,
    }

    // Label candidacy over the union surface: a live band's basisMul (weights per frame, ghost
    // tail zeroed) when one is mounting, else the plain real-1 / ghost-0 mask.
    let basisMul = nextBand?.basisMul
    if (!basisMul) {
      basisMul = new Float32Array(unionNodeList.length)
      for (let i = 0; i < unionNodeList.length; i++) basisMul[i] = attrsById.has(unionNodeList[i].id) ? 1 : 0
    }
    setFlexSurface(unionNodeList.map(node => node.id), union.attrsById, basisMul)
  }, [graph, graphData, nodesById, attrsById, edgeAttrs, pictureKey, genealogy, birthAnchor, bandSpec, layout, layoutGraphInput, layoutParams, darkMode, getNodeSize, getNodeColor, getEdgeColor, getTweenLayer, setFlexSurface, applyBandNow])

  // Seed + pin + start, on mount and on every graph change. Declared AFTER useForceLayout, so
  // the kernel for this graph is already built and `layout.ids` already matches it; declared
  // BEFORE the construction effect, so the very first paint shows the kernel's initial layout
  // rather than every node stacked at the origin. It also runs the first label pass, so the paint
  // the style effect is about to trigger already carries the right label set.
  useEffect(() => {
    const positions = layout.readPositions()
    if (!positions) return
    // The kernel owns every position, transition or not — and because it was WARM-SEEDED from the
    // picture on screen (see the transition effect), this first write puts survivors back on the
    // exact coordinates they were being drawn at and newborns on the ring around their parent.
    // There is nothing to hide and nothing to ease: the union's very first paint is already
    // continuous with the last frame of the outgoing picture.
    //
    // A live band applies its whole first frame here instead — positions AND channels — so the
    // renderer about to receive this graph never paints a coarse disc at the (0, 0) placeholder
    // or a stratum at full presence it should not have.
    const band = bandRef.current
    if (band) applyBandNow(band, positions)
    else writePositions(positions, layout.ids, attrsById)
    // A FRESH picture gets its frame outright, ease state and all: there is nothing to animate FROM
    // (the previous graph's frame belongs to a different world), and an ease left over from the
    // outgoing graph must not keep running against the incoming one's box.
    //
    // Every other swap preserves it, and consumes the flag the transition effect left here.
    // seedBBox is a hard, un-eased re-pin, which after a warm start would be a scale jump for no
    // reason — the incoming picture already occupies the outgoing one's coordinates. The grow-only
    // rule and the settle ease carry the frame to the new extent continuously instead.
    const preserveFrame = preserveFrameRef.current
    preserveFrameRef.current = false
    if (!preserveFrame) {
      const box = displayedBBox(positions, INITIAL_BBOX_PADDING)
      if (box) seedBBox(box)
    }
    runLabelPass()
    wakeLoop()
  }, [attrsById, layout, seedBBox, wakeLoop, displayedBBox, runLabelPass, applyBandNow])

  // A layoutParams change is folded into the kernel by useForceLayout's own param effect
  // (which runs first) and reheats alpha there. All that is left is to wake the loop so a
  // settled layout visibly re-settles.
  useEffect(() => {
    if (layoutParams) wakeLoop()
  }, [layoutParams, wakeLoop])

  // The renderer is built once per mount and killed on unmount. Nothing else recreates
  // it, so the camera survives styling changes, theme flips and cluster drills.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    // The inbox refs are mount-stable (their objects never change); captured once so the cleanup
    // reads the same objects the handlers posted to (react-hooks/exhaustive-deps).
    const cameraInbox = cameraInboxRef.current
    const dragInbox = dragInboxRef.current

    if (import.meta.env.DEV) {
      sigmaConstructionCount += 1
      console.debug('[SigmaGraphView] new Sigma()', { constructions: sigmaConstructionCount })
    }

    const renderer = new Sigma(latestPropsRef.current.graph, container, {
      // E1: every static setting feeds from src/render/settings.ts (SIGMA_SETTINGS — the
      // feel-change seam). Only the two label colours and the three React-closing callbacks
      // stay inline here.
      ...SIGMA_SETTINGS,
      labelColor: { color: SIGMA_LABEL_TEXT_COLOR },
      edgeLabelColor: { color: SIGMA_EDGE_LABEL_TEXT_COLOR },
      nodeReducer: (node, data) => {
        const latest = latestPropsRef.current
        const transition = transitionRef.current
        const band = bandRef.current
        // During a transition the union graph is on the renderer, so the lookup has to be the
        // union's (it is a superset of the incoming graph's).
        const graphNode = transition ? transition.nodesById.get(node) : latest.nodesById.get(node)
        const displayName = graphNode ? latest.getNodeDisplayName(graphNode) : ''
        // SIZE: the shared resolution (effectiveNodeSize above — also the CPU picking path's
        // authority). The hidden threshold is what takes a stratum at presence ~0 off the
        // GPU entirely — sigma would otherwise draw size 0 as a 2px dot.
        const size = effectiveNodeSize(node, graphNode, transition, band, latest.getNodeSize)
        const hidden = size <= TRANSITION_HIDE_BELOW
        const labelled = Boolean(graphNode) && !hidden && (
          (graphNode !== undefined && isExpanderNode(graphNode))
          || latest.newlyExpandedNodeIds.has(node)
          || latest.focusedNodeId === node
          || labelIdsRef.current.has(node)
        )
        const display: SigmaNodeDisplayAttributes = {
          x: data.x,
          y: data.y,
          nodeType: data.nodeType,
          size,
          // COLOUR takes the same ownership order. Transition: a newborn arrives in its parent's
          // colour, a ghost leaves in its successor's. Band: each child fades parent -> own as p
          // rises. Only nodes whose colour is actually in flight are in either map; everything
          // else takes the ordinary lookup.
          color: transition?.colorById.get(node)
            ?? band?.channels.colorById.get(node)
            ?? (graphNode ? nodeDisplayColor(graphNode, latest.getNodeColor) : UNKNOWN_NODE_COLOR),
          label: labelled ? displayName : '',
          hoverLabel: displayName,
          isNewlyExpanded: latest.newlyExpandedNodeIds.has(node),
          hidden,
          forceLabel: labelled,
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

    // THE SCHEDULER REDIRECT — the move that makes ours the only render loop. Patched on THE
    // INSTANCE, not the fork: `.deps/` is regenerated build output, and an instance method
    // assignment is visible, greppable, and survives a fork rebuild.
    //
    // The facts it rests on (verified against .deps/sigma.js/packages/sigma/src/sigma.ts):
    //   - refresh(opts) is EITHER/OR (:2121): `if (schedule) this.scheduleRender(); else
    //     this.render();` — a plain refresh() renders synchronously and schedules nothing, so our
    //     repaint() never races a deferred render.
    //   - render() CANCELS any pending scheduled render (:1264-1267), so even a frame scheduled
    //     before this patch landed (there is none — the constructor ends in a synchronous
    //     refresh()) could not double-paint.
    //   - every internal deferred-render caller funnels through scheduleRender(): sigma's own
    //     camera `updated` handler (~:359), window resize (~:405), setSetting/setSettings
    //     (~:1939/:1970), setCustomBBox (:2343), and refresh({ schedule: true }) — including
    //     scheduleRefresh(), which is refresh({ ...opts, schedule: true }) and has already set
    //     needToProcess by the time it gets here, state our next synchronous refresh() honours.
    //
    // A REDIRECT, NOT A NO-OP: those callers are owed a render — a no-op would silently break
    // every refresh({ schedule: true }) site (its render would simply never happen). Redirecting
    // into wakeLoop keeps the promise while moving the render into the frame's single repaint();
    // `renderOwedRef` records the debt so the frame's cheap highlights path can never stand in
    // for the full render these callers were promised. The other two sigma rAFs get their own
    // instance patches below: Camera.animate's tween chain (the camera tween redirect, with the
    // camera handlers) and scheduleHighlightedNodesRender (the highlight redirect, next) — after
    // which sigma holds NO requestAnimationFrame of its own on this instance.
    renderer.scheduleRender = (() => {
      renderOwedRef.current = true
      wakeLoopRef.current()
      return renderer
    }) as typeof renderer.scheduleRender

    // THE HIGHLIGHT REDIRECT — the hover paths' own rAF, absorbed. scheduleHighlightedNodesRender
    // (private; a plain method at runtime, shadowed on the instance exactly like scheduleRender)
    // is called from sigma's hover transitions — enter/leave node in handleMove (sigma.ts
    // :428/:439) and stage-leave (:480/:485) — and debounced a hover repaint to its own
    // requestAnimationFrame (:1241), guarded so a pending full render swallowed it (:1239).
    // Redirected to record-and-wake: the frame either covers a set flag with its ordinary full
    // repaint (render() ends by rendering highlighted nodes) or, when the flag is the only dirty
    // work of the tick, runs the same lightweight pass the fork's scheduled callback ran
    // (renderHighlightsOnly: renderHighlightedNodes + renderEdgeLabels, sigma.ts:1243-1248).
    // The fork's own guard is subsumed: flag + wake is idempotent, and a tick that repaints
    // fully clears the flag's debt the same way a pending renderFrame did.
    ;(renderer as unknown as { scheduleHighlightedNodesRender: () => void }).scheduleHighlightedNodesRender = () => {
      highlightsDirtyRef.current = true
      wakeLoopRef.current()
    }

    // THE PICKING REDIRECT — sigma's GPU pixel-readback hit-testing, replaced with CPU math over
    // data we already own. The fork's getNodeAtPosition (sigma.ts:380) / getEdgeAtPoint (:702)
    // run getPixelColor -> gl.readPixels (utils/colors.ts:292-309) — a SYNCHRONOUS GPU readback
    // that stalls the pipeline — and their callers are the hottest input paths there are: every
    // captor event dispatch (createInteractionListener, sigma.ts:517/:526 — wheel, click, down,
    // up, doubleClick, rightClick) and the hover pass on every mousemove (handleMove,
    // :421/:434/:445). Measured 1.05ms of getNodeAtPosition inside a single wheel tick, and the
    // visible slice understates it (the stall serializes CPU against GPU).
    //
    // Both methods are private on the class — plain runtime methods the instance patch shadows,
    // exactly like scheduleRender above. All their callers go through `this.`, so the two
    // patches cover every reader; NOTHING calls the originals any more, so no readPixels path
    // remains reachable from this instance.
    //
    // Parity contract (verified against the fork; full derivation in lib/cpuPicking.ts):
    //   - node hit = screen distance <= drawn radius (size / sqrt(ratio)); hidden unhittable
    //   - edge hit = distance-to-segment <= max(size / sqrt(ratio), minEdgeThickness 1.7);
    //     hidden endpoint removes the edge
    //   - precedence (node beats edge beats stage) stays in sigma's dispatch, which asks for a
    //     node first — the patched methods keep the fork's synchronous single-purpose contract
    //   - tie-break = last drawn wins (paint order), matching the picking buffer's overdraw
    //   - answers may be one frame stale (the cache below) — the same ≤1-frame contract every
    //     record-and-wake input in this file already lives under; stock had its own version
    //     (the picking buffer held the LAST RENDERED frame, quantized to ~2 CSS px by the
    //     downsized buffer, sigma.ts:169)
    //   - sizes resolve through effectiveNodeSize — the reducer's own authority — so a mid-band
    //     half-dissolved disc or a mid-drill half-grown newborn picks at the size it is drawn
    //
    // CACHE-SERVE SEMANTICS: a query within PICK_EPSILON_PX of the cached position whose
    // generation is current-or-previous answers from the cache (O(1)); anything else computes
    // on demand — a linear scan over the displayed surface, microseconds at this app's scale —
    // and refills the cache. A `raf.before` hook precomputes at the latest pointer position
    // once per frame while the pointer or the camera is moving, so the steady-state cost of a
    // wheel or hover burst is one scan per FRAME instead of one readback per EVENT.
    const PICK_EPSILON_PX = 1
    // Scratch: world positions of the displayed surface, refilled per compute; grown, never
    // shrunk. Plus the per-picture edge list (paint order, endpoint indices), rebuilt only when
    // the renderer's graph changes identity.
    let pickPositions = new Float32Array(0)
    let pickEdges: { graph: unknown; edges: PickEdgeSpec[] } | null = null

    // Effective drawn size with the reducer's exact resolution; <= hidden floor reads as 0
    // (unhittable) — sigma's programs zero a hidden item's slots, so it was never in the
    // picking buffer either.
    const pickSizeOf = (id: string): number => {
      const latest = latestPropsRef.current
      const transition = transitionRef.current
      const graphNode = transition ? transition.nodesById.get(id) : latest.nodesById.get(id)
      const size = effectiveNodeSize(id, graphNode, transition, bandRef.current, latest.getNodeSize)
      return size <= TRANSITION_HIDE_BELOW ? 0 : size
    }

    // ONE full answer for one position, stored as the cache. The surface is the flex surface —
    // the displayed node set in paint order (the union's during a transition, ghosts included:
    // ghosts are drawn, so ghosts are pickable, exactly as they were in the picking buffer).
    const computePickAt = (px: number, py: number) => {
      const cache = { gen: pickGenRef.current, px, py, node: null as string | null, edge: null as string | null }
      pickCacheRef.current = cache
      const surface = flexSurfaceRef.current
      if (!surface || surface.ids.length === 0) return cache
      // E1: the same closed-form affine as runLabelPass — over the LIVE camera state so a pick
      // during a pan is not a frame behind (the pick cache's one-generation tolerance absorbs
      // the rest). One consistent frame: the pinned bbox feeds both the normalisation and the
      // graphDimensions, which the old probe path could not guarantee.
      const box = customBBoxRef.current
      if (!box) return cache
      const cameraState = camera.getState()
      const affine = viewportAffine({
        bbox: box,
        camera: cameraState,
        dimensions: renderer.getDimensions(),
        padding: STAGE_PADDING,
      })
      if (!affine) return cache
      const ids = surface.ids
      if (pickPositions.length < ids.length * 2) pickPositions = new Float32Array(ids.length * 2)
      for (let i = 0; i < ids.length; i++) {
        const attrs = surface.attrsById.get(ids[i])
        // No attrs (a swap racing a query): parked far off-screen, like the label pass — it
        // loses every hit instead of winning them all from the origin.
        pickPositions[2 * i] = attrs ? attrs.x : Number.MAX_SAFE_INTEGER
        pickPositions[2 * i + 1] = attrs ? attrs.y : Number.MAX_SAFE_INTEGER
      }
      const ratio = cameraState.ratio
      cache.node = pickNodeAt({ px, py, positions: pickPositions, ids, sizeOf: pickSizeOf, affine, ratio })
      const graphOnRenderer = renderer.getGraph()
      if (!pickEdges || pickEdges.graph !== graphOnRenderer) {
        const indexOf = new Map(ids.map((id, index) => [id, index] as const))
        const edges: PickEdgeSpec[] = []
        // forEachEdge iterates the CSR edge order — exactly the order the edge program draws in,
        // which is the order last-hit-wins has to run in.
        graphOnRenderer.forEachEdge((edge, attrs, source, target) => {
          const sourceIndex = indexOf.get(source)
          const targetIndex = indexOf.get(target)
          if (sourceIndex === undefined || targetIndex === undefined) return
          const size = attrs.size
          edges.push({ key: edge, source: sourceIndex, target: targetIndex, size: typeof size === 'number' ? size : 1 })
        })
        pickEdges = { graph: graphOnRenderer, edges }
      }
      cache.edge = pickEdgeAt({ px, py, positions: pickPositions, ids, edges: pickEdges.edges, sizeOf: pickSizeOf, affine, ratio })
      // The commit-window guard: between the swap effects, the surface can briefly describe the
      // INCOMING picture while the renderer still holds the outgoing graph. An id the current
      // graph does not contain would crash sigma's handleMove (nodeDataCache[id].hidden), so a
      // non-member answer is dropped — stock could never name one, its buffer held only drawn
      // items. Sub-frame window; the next compute answers from consistent state.
      if (cache.node && !graphOnRenderer.hasNode(cache.node)) cache.node = null
      return cache
    }

    const cachedPickAt = (px: number, py: number) => {
      const cache = pickCacheRef.current
      if (
        cache
        && pickGenRef.current - cache.gen <= 1
        && Math.abs(px - cache.px) <= PICK_EPSILON_PX
        && Math.abs(py - cache.py) <= PICK_EPSILON_PX
      ) return cache
      return computePickAt(px, py)
    }

    const pickPriv = renderer as unknown as {
      getNodeAtPosition(position: { x: number; y: number }): string | null
      getEdgeAtPoint(x: number, y: number): string | null
    }
    pickPriv.getNodeAtPosition = position => cachedPickAt(position.x, position.y).node
    pickPriv.getEdgeAtPoint = (x, y) => cachedPickAt(x, y).edge

    // THE PICKING DRAW, RETIRED. The buffer those methods read was drawn EAGERLY: every
    // Program.render() drew the whole scene a SECOND time into the picking framebuffer
    // (program.ts:334-347 — the "On ignore list" anonymous frames inside render), and every
    // render() re-allocated the picking textures first (sigma.ts:1281 -> resetWebGLTexture,
    // :334-350). Nothing reads that buffer any more, so this instance stops paying for it:
    //   - each program's pickProgram is released (mirroring rendering/utils killProgram) and
    //     nulled — Program.render() skips the picking pass entirely on a null pickProgram
    //     (program.ts:337), halving its draw calls;
    //   - pickingLayers is cleared, so render() (:1281) and resize() (:2032) stop recreating
    //     the per-layer picking textures, and the current textures are deleted.
    // Programs are registered ONLY at construction here (registerNode/EdgeProgram, sigma.ts
    // :219-229; re-registration happens only through setSettings with new program classes,
    // which this app never calls), so the retirement holds for the renderer's whole life.
    // kill() stays safe: killProgram is guarded on a non-null pickProgram (program.ts:144).
    interface PickProgramInfo {
      gl: WebGLRenderingContext
      program: WebGLProgram
      vertexShader: WebGLShader
      fragmentShader: WebGLShader
      buffer: WebGLBuffer
    }
    const glPriv = renderer as unknown as {
      nodePrograms: Record<string, { pickProgram: PickProgramInfo | null }>
      edgePrograms: Record<string, { pickProgram: PickProgramInfo | null }>
      pickingLayers: Set<string>
      textures: Record<string, WebGLTexture>
      webGLContexts: Record<string, WebGLRenderingContext>
    }
    const dropPickProgram = (holder: { pickProgram: PickProgramInfo | null }) => {
      const info = holder.pickProgram
      if (!info) return
      info.gl.deleteShader(info.vertexShader)
      info.gl.deleteShader(info.fragmentShader)
      info.gl.deleteProgram(info.program)
      info.gl.deleteBuffer(info.buffer)
      holder.pickProgram = null
    }
    for (const type of Object.keys(glPriv.nodePrograms)) dropPickProgram(glPriv.nodePrograms[type])
    for (const type of Object.keys(glPriv.edgePrograms)) dropPickProgram(glPriv.edgePrograms[type])
    for (const layer of glPriv.pickingLayers) {
      const texture = glPriv.textures[layer]
      if (texture) {
        glPriv.webGLContexts[layer]?.deleteTexture(texture)
        delete glPriv.textures[layer]
      }
    }
    glPriv.pickingLayers.clear()

    // The seed effect ran first and already computed the frame for this graph; apply it before
    // anything can paint an auto-rescaled view.
    if (customBBoxRef.current) renderer.setCustomBBox(customBBoxRef.current)

    renderer.on('clickNode', ({ node }) => {
      // Swallow the click that trails a drag (see dragRef / lib/dragState.ts).
      if (dragRef.current.moved) return
      // Mid-band, the midpoint law decides what a click means (lib/bandFrame.ts bandClickTarget):
      // a dominant node takes it as itself, a sub-dominant child hands it to its disc, and a
      // mostly-dissolved disc swallows it outright.
      const band = bandRef.current
      const target = band ? bandClickTarget(node, band.plan, band.p) : node
      if (target) latestPropsRef.current.onNodeClick(target)
    })
    // Record-and-wake: set the hovered ref, let the frame's repaint draw the highlight. Sigma's
    // hover pass ignores preventSigmaDefault entirely (mousemove is emitted at captors/mouse.ts:252,
    // BEFORE the flag check on :255, and the handler never consults it), so these fire on every
    // mousemove of every drag as well as on plain hover. One frame of latency on a hover highlight
    // is not perceptible; any synchronous work per mousemove is.
    renderer.on('enterEdge', ({ edge }) => {
      hoveredEdgeRef.current = edge
      wakeLoopRef.current()
    })
    renderer.on('leaveEdge', () => {
      hoveredEdgeRef.current = null
      wakeLoopRef.current()
    })

    const camera = renderer.getCamera()

    // THE CAMERA TWEEN REDIRECT — the second instance patch, absorbing the fork's last built-in
    // rAF chain into the singleton loop. Camera.animate() on the fork drives its own
    // requestAnimationFrame recursion (core/camera.ts:227/:233); patched, the same animation is a
    // registration on `raf` under a reserved id, so a wheel zoom's easing ticks inside OUR loop.
    //
    // Coverage (verified against the fork): the captors look `animate` up at CALL time — every
    // site is `this.renderer.getCamera().animate(...)` or a local `camera` fetched in the same
    // handler (mouse.ts:162/:205/:348, touch.ts:145/:182) — and animatedZoom / animatedUnzoom /
    // animatedReset all route through `this.animate` (camera.ts:245-286). One instance patch
    // therefore covers wheel zoom, double-click zoom, pan inertia, touch, and our own fit.
    //
    // THE LOAD-BEARING INVARIANT: the publisher's band demotion (lib/zoomLadder.ts
    // resolveZoomView) acts only on a reading taken with isAnimated() === false, and relies on
    // the final `updated` of any camera animation arriving at rest. The fork guarantees that by
    // nulling its `nextFrame` BEFORE the final setState (camera.ts:202-204, with isAnimated() =
    // `!!this.nextFrame`, :137-139). Our tween replicates it: `cameraTweenLive` is cleared before
    // the final setState, and isAnimated is patched to read that flag — the original's private
    // `nextFrame` stays null forever under this patch, so leaving isAnimated unpatched would
    // deadlock every band (no reading would ever look animated). Feel is fork-identical: same
    // durations and easings (the sites name them; defaults ported in lib/cameraTween.ts), same
    // exact-target final state, per-frame cadence at display rate. The one timing difference:
    // the fork runs its first interpolation step synchronously inside animate() when idle
    // (camera.ts:234) — at t≈0, a visual no-op — where ours always starts on the next loop tick.
    //
    // Callback bookkeeping mirrors the fork's single `animationCallback` slot: a REPLACING
    // animate() invokes the superseded animation's callback (camera.ts:230-238) — raf.animate's
    // same-id replacement handles the cancellation, this closure keeps the callback promise.
    const cameraTweenId = `${rafKey}:camtween`
    // The drag machine's deferred click-flag clear (endDrag below) — a zero-duration one-shot on
    // the singleton, reserved here beside the tween id so every raf key this mount owns is
    // declared in one place.
    const clearMovedId = `${rafKey}:clearmoved`
    let cameraTweenLive = false
    let cameraTweenCallback: (() => void) | undefined
    camera.isAnimated = () => cameraTweenLive
    function patchedAnimate(
      state: Partial<CameraState>,
      opts?: Partial<AnimateOptions>,
      callback?: () => void,
    ): void | Promise<void> {
      if (!callback) return new Promise<void>(resolve => { patchedAnimate(state, opts, resolve) })
      // Fork parity (camera.ts:182): a disabled camera animates nothing and never invokes the
      // callback. `enabled` is a private field on the compiled class — a plain runtime property —
      // read through a cast because no public accessor exists.
      if (!(camera as unknown as { enabled: boolean }).enabled) return
      const options = { ...CAMERA_ANIMATE_DEFAULTS, ...opts }
      const tween = createCameraTween(camera.getState(), camera.validateState(state))
      if (cameraTweenLive) {
        const superseded = cameraTweenCallback
        cameraTweenCallback = undefined
        superseded?.()
      }
      cameraTweenCallback = callback
      cameraTweenLive = true
      raf.animate(t => {
        if (t === 1) {
          // Order is the invariant: flag down, THEN the final emission, THEN the callback.
          cameraTweenLive = false
          camera.setState(tween.step(1))
          const finished = cameraTweenCallback
          cameraTweenCallback = undefined
          finished?.()
        } else {
          camera.setState(tween.step(t))
        }
      }, { duration: options.duration, easing: resolveCameraEasing(options.easing), id: cameraTweenId })
    }
    camera.animate = patchedAnimate as typeof camera.animate

    // Pan, zoom and the fit animation all land here (Camera.setState emits `updated` whenever the
    // state actually moves — core/camera.ts), ~15 times per wheel gesture, INSIDE wheel/mousemove
    // dispatch. So the handler is record-and-wake and nothing else — O(1), no band math, no
    // publisher call, no label work. Everything downstream (band targetP, App's useZoomGranularity
    // and whatever React render it causes, the label re-rank) happens in the frame's step 1, once
    // per frame from the latest reading. `isAnimated()` is captured AT EVENT TIME because the
    // reading outlives the event: the publisher's resting-only band demotion must judge the flag
    // this reading was taken under, and the camera tween above clears its live flag BEFORE the
    // final setState (fork parity — camera.ts:202-204), so the LAST updated event of any
    // animation arrives with isAnimated() false — the one reading allowed to demote.
    const onCameraUpdated = (state: CameraState) => {
      cameraInbox.post({ ratio: state.ratio, animating: camera.isAnimated() })
      wakeLoopRef.current()
    }
    camera.on('updated', onCameraUpdated)
    // A resize changes the viewport the cull and the centre-distance ranking are measured
    // against; the woken frame re-runs the label pass against the new dimensions.
    renderer.on('resize', () => { wakeLoopRef.current() })

    // --- Auto-fit disarm ------------------------------------------------------------------
    // The pending fit is a promise about the CURRENT graph's first settle. Once the user has moved
    // the camera themselves, honouring it would yank the view back out from under them — so any
    // deliberate camera gesture cancels it.
    //
    // The signal is taken at the CAPTOR, not from camera 'updated', because 'updated' cannot tell
    // whose move it is: our own fit animation emits it, and so would any future programmatic
    // camera move. The captor's own gestures are unambiguous: wheel (zoom), double-click (zoom),
    // and a body-move while the button is down and no NODE drag is in flight (pan — a node drag
    // calls preventSigmaDefault, so the camera never moves for one).
    const captor = renderer.getMouseCaptor()
    const disarmFit = () => { fitPendingRef.current = false }
    const disarmOnPan = () => { if (isCameraPan(dragRef.current, captor.isMouseDown)) disarmFit() }
    captor.on('wheel', disarmFit)
    captor.on('doubleClick', disarmFit)
    captor.on('mousemovebody', disarmOnPan)

    // --- Pointer tracking for the picking cache --------------------------------------------
    // Record-and-wake shape, minus the wake: the handler body is a ref write (the O(1) rule for
    // event-rate handlers), plus — only while OUR loop is running — arming the once-per-frame
    // pick precompute. Sigma's own handleMove (bound at construction, so it runs first on this
    // same 'mousemove') has already queried the patched methods by the time this records; a
    // moved pointer therefore resolves on demand at event time and this recording serves the
    // NEXT frame's precompute. While parked the picture cannot change, so the on-demand cache
    // is already exactly right and posting would only spin the store awake for nothing — the
    // pointer alone never wakes anything.
    const pickBefore = () => {
      pickPostedRef.current = false
      const pointer = pointerRef.current
      if (pointer) computePickAt(pointer.x, pointer.y)
    }
    const postPickBefore = () => {
      if (pickPostedRef.current) return
      pickPostedRef.current = true
      raf.before(pickBefore)
    }
    postPickBeforeRef.current = postPickBefore
    const pointerSlot: Point = { x: 0, y: 0 }
    const onPointerMove = (coords: MouseCoords) => {
      pointerSlot.x = coords.x
      pointerSlot.y = coords.y
      pointerRef.current = pointerSlot
      if (loopRunningRef.current) postPickBefore()
    }
    captor.on('mousemove', onPointerMove)

    // --- Node dragging -------------------------------------------------------------------
    // The stock sigma v3 pattern (downNode -> moveBody -> upNode/upStage), except the position
    // goes into the kernel as a pin instead of into the graph: `pin` fixes the node's dense
    // slot, so the rest of the layout flows around the dragged node and the per-frame write-back
    // reproduces the pinned coordinates verbatim (integrate() skips fixed nodes). Expander and
    // cluster nodes are ordinary nodes here ON A PLATEAU; inside a band the coarse discs are not
    // kernel bodies (they are drawn at their members' mean) and the midpoint gate in moveBody
    // turns a sub-dominant press into a camera pan. A ghost mid-transition is not in the kernel
    // at all, so `pin` rejects it and only the camera suppression applies.
    //
    // Three things are NOT stock, each with its own module: the state machine and its button gate
    // (lib/dragState.ts), the frozen pointer -> world map (lib/dragMapping.ts), and the d3 energy
    // shape — one reheat at the start, alphaTarget 0.3 for the gesture, no reheat on release.
    const buildDragMapping = (bbox: BBox | null) => {
      const box = bbox ?? customBBoxRef.current
      if (!box) return null
      const cameraState = camera.getState()
      const dimensions = renderer.getDimensions()
      const next = {
        bbox: box,
        camera: cameraState,
        dimensions,
        map: createDragMapping({
          bbox: box,
          camera: cameraState,
          dimensions,
          padding: STAGE_PADDING,
        }),
      }
      dragMappingRef.current = next
      return next
    }

    // The bbox half is frozen for the whole drag; the CAMERA and the VIEWPORT are not part of the
    // feedback loop, so a real zoom or a window resize mid-drag rebuilds the map against the same
    // frozen box rather than being ignored (which would slide the node out from under the cursor).
    const dragMappingFor = () => {
      const cached = dragMappingRef.current
      const dimensions = renderer.getDimensions()
      if (
        cached
        && sameCameraState(cached.camera, camera.getState())
        && cached.dimensions.width === dimensions.width
        && cached.dimensions.height === dimensions.height
      ) return cached
      return buildDragMapping(cached?.bbox ?? null)
    }

    // The frame's half of the drag (consumed from the drag inbox, one application per frame):
    // pointer -> world through the frozen mapping, then the kernel pin. The pin can be REJECTED
    // (a transition ghost, a band's coarse disc — neither is a kernel body), and only a pin that
    // LANDS marks the gesture as moved: that is what keeps a ghost-drag's trailing click alive
    // and is why the moved decision cannot be taken at event time. Reheat on the FIRST landed
    // move only — every later move is a position update on an already-pinned node, and reheating
    // there is what held alpha at ~0.98 for the whole drag.
    const applyDragMove = (pointer: Point) => {
      const drag = dragRef.current
      if (!drag.nodeId) return
      const mapping = dragMappingFor()
      if (!mapping) return
      const world = mapping.map(pointer)
      const latest = latestPropsRef.current
      const first = !drag.moved
      if (!latest.layout.pin(drag.nodeId, world.x, world.y, first)) return
      if (first) {
        latest.layout.setAlphaTarget(DRAG_ALPHA_TARGET)
        dragRef.current = markMoved(drag)
      }
    }
    applyDragMoveRef.current = applyDragMove

    const endDrag = () => {
      // Flush the pending move BEFORE anything else: the release decision below reads the moved
      // flag and the kernel must hold the final pointer position, and both may still be sitting
      // in the inbox if no frame ran since the last mousemove. (Also before the mapping is
      // dropped — the flush inverts through it.)
      const pending = dragInbox.take()
      if (pending) applyDragMove(pending)
      const drag = dragRef.current
      dragMappingRef.current = null
      if (!drag.nodeId) return
      dragRef.current = pressUp(drag)
      // The moved flag has to outlive mouseup (the trailing click reads it) but not the gesture.
      // A zero-duration one-shot on the singleton, where this used to be a setTimeout(0) (the
      // deferral MouseCaptor.handleUp uses for its own draggedEvents reset, mouse.ts:223): the
      // browser dispatches the trailing `click` in the same input-task sequence as the mouseup
      // that got us here, before any rendering opportunity — so the next loop tick is strictly
      // after the click, exactly the ordering the setTimeout bought, without keeping a second
      // scheduler client (the timer queue) alive in the render path. Same-id registration
      // replaces any still-pending clear from a previous gesture.
      raf.animate(() => {
        dragRef.current = clearMoved(dragRef.current)
      }, { duration: 0, id: clearMovedId })
      // A press that never moved pinned nothing, so there is nothing to release — and unpin
      // reheats by default, which would restart the whole simulation on every plain click.
      if (!drag.moved) return
      const latest = latestPropsRef.current
      latest.layout.unpin(drag.nodeId, false)   // release WITHOUT re-warming alpha to 1…
      latest.layout.setAlphaTarget(0)           // …and let it cool from where the drag left it (d3)
      wakeLoopRef.current()
    }

    // Every press goes through here, including the ones that miss every node: ANY press clears the
    // stale "this gesture was a drag" flag, and without that a drag released over the stage leaves
    // it set and swallows the next legitimate click.
    const onPressDown = (nodeId: string | null, original: MouseEvent | TouchEvent) => {
      // A press arriving while a drag is somehow still in flight (a second button, a mouseup we
      // never saw) ends that drag properly rather than orphaning its kernel pin.
      if (dragRef.current.nodeId) endDrag()
      // The new press owns the flag now, so the outgoing gesture's deferred reset must not fire.
      raf.cancel(clearMovedId)
      dragRef.current = pressDown(nodeId, original)
      if (!dragRef.current.nodeId) return
      // Land any bbox ease before snapshotting: from here until the drag ends the frame is frozen,
      // and it has to be frozen somewhere final rather than mid-animation.
      finishBBoxEaseRef.current()
      buildDragMapping(null)
    }
    renderer.on('downNode', ({ node, event }) => { onPressDown(node, event.original) })
    renderer.on('downStage', ({ event }) => { onPressDown(null, event.original) })
    renderer.on('downEdge', ({ event }) => { onPressDown(null, event.original) })

    renderer.on('moveBody', ({ event }) => {
      const drag = dragRef.current
      if (!drag.nodeId) return
      // THE PHANTOM-DRAG GATE. handleDown sets isMouseDown for the LEFT button only but emits
      // mousedown for any button, and handleUp bails unless isMouseDown — so a right-click on a
      // node starts a drag that no mouseup can ever end, and the node then follows plain hover
      // forever. A move with no button down is not "skip this event", it is "this drag is over".
      if (!canDrag(drag, { mouseDown: captor.isMouseDown, original: event.original })) {
        endDrag()
        return
      }
      // THE BAND'S DRAG MIDPOINT LAW: a sub-dominant node (a child below half presence, a disc
      // past it) is not draggable — the press ends here WITHOUT preventSigmaDefault, so the
      // gesture falls through to the captor and becomes an ordinary camera pan. A dominant child
      // is a kernel body and drags exactly as on a plateau; a dominant disc falls through to the
      // pin (applied by the frame's applyDragMove), which rejects it (discs are never kernel
      // bodies) the same way it rejects a transition ghost.
      const band = bandRef.current
      if (band && bandWeightOf(drag.nodeId, band.plan, band.p) < 0.5) {
        endDrag()
        return
      }
      // Suppress the camera pan (the captor bails out on sigmaDefaultPrevented right after
      // emitting mousemovebody) and the browser's own text selection / native drag — for EVERY
      // live drag, including a ghost whose pin is about to be rejected. These are EVENT-TIME
      // decisions (preventSigmaDefault is read by the captor synchronously, right after this
      // handler returns), which is why they — and the gates above — are the only work left in
      // the event. Doing this after the pin attempt meant dragging a ghost panned the stage.
      event.preventSigmaDefault()
      event.original.preventDefault()
      event.original.stopPropagation()

      // Record-and-wake: the frame (or endDrag's flush) applies the frozen-bbox mapping and the
      // kernel pin from the LATEST pointer — one pin per frame instead of one per mousemove.
      dragInbox.post({ x: event.x, y: event.y })
      wakeLoopRef.current()
    })

    renderer.on('upNode', endDrag)
    renderer.on('upStage', endDrag)
    renderer.on('upEdge', endDrag)
    // A drag whose mouseup lands in another window never reaches the captor at all. Deliberately
    // NOT mouseleave: leaving the container mid-drag is normal (the captor listens on document for
    // exactly that reason), and ending the drag there would break dragging past the stage edge.
    const onWindowBlur = () => { endDrag() }
    window.addEventListener('blur', onWindowBlur)

    return () => {
      // Kill any in-flight camera tween registration WITHOUT invoking its callback: the fork's
      // kill() never cancels a camera animation at all (its chain would keep ticking a dead
      // camera), so cancelling here is strictly cleaner and no caller can observe the difference.
      raf.cancel(cameraTweenId)
      cameraTweenLive = false
      cameraTweenCallback = undefined
      camera.removeListener('updated', onCameraUpdated)
      captor.removeListener('wheel', disarmFit)
      captor.removeListener('doubleClick', disarmFit)
      captor.removeListener('mousemovebody', disarmOnPan)
      captor.removeListener('mousemove', onPointerMove)
      // The picking machinery is a closure over this dead renderer; a StrictMode re-mount must
      // start with no pointer, no cache, and no pending precompute aimed at the old instance.
      // (A `raf.before` already queued holds a stale closure for one store tick; pickBefore
      // reads pointerRef — nulled here — and computes nothing.)
      postPickBeforeRef.current = null
      pointerRef.current = null
      pickCacheRef.current = null
      pickPostedRef.current = false
      window.removeEventListener('blur', onWindowBlur)
      raf.cancel(clearMovedId)
      // Drain both inboxes: a StrictMode re-mount reuses the mount-level inbox refs, and a stale
      // reading from the killed renderer's coordinate space must not leak into the next frame.
      // The two flags are mount-level refs for the same reason.
      cameraInbox.take()
      dragInbox.take()
      highlightsDirtyRef.current = false
      renderOwedRef.current = false
      applyDragMoveRef.current = null
      transitionRef.current = null
      bandRef.current = null
      tweenLayerRef.current?.clear()
      renderer.kill()
      rendererRef.current = null
    }
    // rafKey is a useId value — stable for the component's whole life, listed only to satisfy
    // exhaustive-deps. The effect still runs exactly once per mount.
  }, [rafKey])

  // Style changes re-run the reducers on the live renderer; a new graph is swapped in
  // through setGraph. Both keep the camera state the user left behind. While a drill is running
  // the graph the renderer should be holding is the UNION, not the incoming graph.
  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer) return

    // A parked mid-band hold has its edge colours mixed toward the OLD stage colour; the frame
    // loop is not running to re-read the theme, so a flip re-mixes them here before the repaint.
    // (While the loop runs this is redundant — the next frame does the same thing.)
    const band = bandRef.current
    if (band && band.p >= 0) {
      applyBandEdgeFrame(
        band.edgeAttrs, band.edgeSides, band.edgeBaseColors, band.edgeBaseLabels,
        stageColor(darkMode), band.p,
      )
    }

    const wanted = transitionRef.current?.graph ?? graph
    if (renderer.getGraph() !== wanted) {
      hoveredEdgeRef.current = null
      dragRef.current = IDLE_DRAG
      dragMappingRef.current = null
      renderer.setGraph(wanted)
    } else {
      renderer.refresh()
    }
    // A budget change has to re-run the competition, not just repaint the last answer; the woken
    // frame runs the label pass (and re-parks). While the loop is already running this is a no-op
    // because the frame does it anyway.
    wakeLoop()
  }, [graph, labelBudget, focusedNodeId, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, getNodeDisplayName, getNodeColor, getNodeSize, wakeLoop])

  return <div ref={containerRef} className="sigma-canvas" />
}
