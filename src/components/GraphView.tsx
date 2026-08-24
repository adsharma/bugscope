// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { GraphNode, NormalizedGraphData, NormalizedGraphLink } from '../types/graph.ts'
import { isExpanderNode, parseClusterNodeId } from '../graph/clusters.ts'
import { graphCsrArrays } from '../graph/csr.ts'
import { GraphStore } from '../graph/graphStore.ts'
import { DEFAULT_HIGHLIGHT_GEOMETRY, drawEdgeLabel, drawLabel, drawNode } from '../graph/draw.ts'
import type { HighlightGeometry } from '../graph/draw.ts'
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
import {
  ANTIGRAVITY_GESTURE_ALPHA,
  ANTIGRAVITY_GESTURE_ALPHA_TARGET,
  antigravityParams,
  apparentOf,
  assertModeExclusive,
  createWheelInbox,
  ringDisplacement,
  roomOf,
  shouldPreventDoubleClick,
  snapshotRing,
  syncAntigravityState,
  wheelDirection,
  wheelDisposition,
  writeAntigravitySizes,
} from '../lib/antigravity/mode.ts'
import type { ActiveAntigravity, AntigravityView } from '../lib/antigravity/mode.ts'
import { buildAntigravityField } from '../lib/antigravity/field.ts'
import type { BBox, MutablePosition } from '../lib/forceSeam.ts'
import { bboxCovers, cloneBBox, positionsBBox, toBandForceInput, toForceGraphInput, writeBBoxFromExtent, writePositions } from '../lib/forceSeam.ts'
import { classifySwap, regimeDirection, swapPolicy } from '../lib/swapClass.ts'
import type { PictureKey } from '../lib/swapClass.ts'
import { BIRTH_RING_FRACTION, buildWarmSeed } from '../lib/warmSeed.ts'
import { altitudeFromCameraRatio, bandProgress } from '../lib/zoomLadder.ts'
import { buildIndex } from '../lib/sage/force/core/graph.ts'
import { beginBboxEase, bboxesEqual, stepBboxEase } from '../lib/bboxEase.ts'
import type { BBoxEase } from '../lib/bboxEase.ts'
import { createDragMapping, sameCameraState } from '../lib/dragMapping.ts'
import type { CameraStateLike, DimensionsLike, DragMapping, Point } from '../lib/dragMapping.ts'
import { createFrameInbox } from '../lib/frameInbox.ts'
import { shouldAssemble, shouldRunLabelPass, shouldTakeKernelPositions } from '../lib/frameGates.ts'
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
import { createMixHexCache } from '../lib/colorMix.ts'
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
import { LABEL_FLEX_LEVER_DEFAULTS, fillFlexPositions, labelFlexParams, sameIdSet } from '../lib/labelFlex.ts'
import type { LabelFlexLevers } from '../lib/labelFlex.ts'
import { raf } from '../lib/rafLoop.ts'
import { FlexSet } from '../lib/sage/field/altitude/flex.ts'
import { KeyedTweenLayer } from '../lib/sage/field/lod/keyedTween.ts'
import type { TweenTarget } from '../lib/sage/field/lod/keyedTween.ts'
import type { ForceParams } from '../lib/sage/force/core/types.ts'
import { viewportAffine } from '../render/viewTransform.ts'
import { paintVoronoi, pickGeneratorIds, type VoronoiEntity } from '../render/voronoi.ts'
import { createStyleResolver } from '../render/styleResolver.ts'
import type { StyleResolver } from '../render/styleResolver.ts'
import { GraphRenderer } from '../render/renderer.ts'
import { FIT_DURATION_MS, STAGE_PADDING, WHEEL_ZOOMING_RATIO } from '../render/settings.ts'
import { DEFAULT_MOUSE_SETTINGS, MouseCaptor } from '../input/mouseCaptor.ts'
import type { CaptorPort } from '../input/mouseCaptor.ts'
import { TouchCaptor } from '../input/touchCaptor.ts'
import { InteractionDispatcher } from '../input/interactionDispatcher.ts'
import type { SigmaBaseEventPayload } from '../input/interactionDispatcher.ts'
import { PickCache } from '../input/pickCache.ts'
import { wheelNotches, wheelNotchesSigned } from '../input/captorUtils.ts'
import type { ContainerLike, WheelDeltaLike } from '../input/captorUtils.ts'
import { DISCLOSURE_DEFAULTS } from '../lib/antigravity/disclosure.ts'

// What lives in the graph itself: structure and position. Node styling is resolved per frame by
// the StyleResolver (src/render/styleResolver.ts) instead, so label/color/size/highlight changes
// no longer rebuild the graph (and therefore no longer rebuild the renderer).
interface GraphNodeAttributes extends Record<string, unknown> {
  x: number
  y: number
  nodeType: string
}

// The dynamic half of the edge attributes (mutated in place by transition/band frames).
interface GraphEdgeAttributes extends Record<string, unknown> {
  size: number
  color: string
  label: string
  forceLabel: boolean
}

interface GraphViewProps {
  graphData: NormalizedGraphData
  /** How many labels the screen-space competition may admit (excluding forced admissions). */
  labelBudget: number
  /** The rest of the label-budget competition's tuning (lib/leverSchema.ts RENDER_LEVER_SCHEMA,
   *  'render' channel) — everything `labelFlexParams` needs besides the frame span and the budget
   *  above. Defaults to the landed constants, so an App that does not pass this gets byte-identical
   *  behaviour. */
  labelFlexLevers?: LabelFlexLevers
  /** The hover/highlight ring's own geometry (lib/leverSchema.ts HIGHLIGHT_LEVER_SCHEMA, 'render'
   *  channel) — read live at draw time inside `drawHover`, once per frame at most (a hovered node
   *  is one node). Defaults to the landed constants, so an App that does not pass this gets
   *  byte-identical behaviour. */
  highlightGeometry?: HighlightGeometry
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
  /**
   * ANTIGRAVITY MODE, or null for every picture this app drew before the mode existed
   * (lib/antigravity/mode.ts AntigravityView).
   *
   * Non-null means: the wheel over a node is a DISCLOSURE gesture rather than a camera zoom, the whole
   * zoom ladder is suspended (App's two conjuncts — a band and a disclosure may never coexist, and
   * `assertModeExclusive` says so out loud), the kernel runs the CPU-only collision + radial forces,
   * and the drawn size of every ring body comes from the mode's own channel. Null restores all of it
   * byte for byte: the dense params are DELETED from the kernel's params, not zeroed.
   */
  antigravity?: AntigravityView | null
  /** The Voronoi community underlay (docs/render-voronoi.md). Null painter when off. */
  voronoiEnabled?: boolean
  /** Every camera move, with whether it is mid-animation (a settling zoom, our own fit). */
  onCameraRatio?: (ratio: number, animating: boolean) => void
  /** The one reactive zoom-scrub knob: per-notch ratio. Applied to the wheel captor via its
   *  `setSettings` seam; the cluster ladder consumes the same value through useZoomGranularity, so
   *  whoever drives this drives both. Defaults to the feel-seam pin. */
  wheelNotch?: number
  getNodeDisplayName: (node: GraphNode) => string
  getNodeColor: (node: GraphNode) => string
  getNodeSize: (node: GraphNode) => number
  getEdgeColor: (label: string) => string
  onNodeClick: (nodeId: string) => void
}

// Canvas chrome colors. The theme-independent ones are constants; the two that follow
// the theme are resolved at draw time from the latest props, so a theme flip never has
// to rebuild the renderer.
const LABEL_TEXT_COLOR = '#111827'
const EXPANDED_TEXT_COLOR = '#111827'
const EXPANDED_BACKGROUND_COLOR = 'rgba(254, 243, 199, 0.96)'
const HOVER_TEXT_COLOR = '#111827'
const HOVER_BACKGROUND_COLOR = 'rgba(255, 255, 255, 0.98)'
const EDGE_LABEL_TEXT_COLOR = '#111827'
// Expanders are the one node kind whose colour is not the palette's to decide, and '#999' is what a
// node the current lookup cannot resolve falls back to. (Moved into src/render/styleResolver.ts
// with the resolver; UNKNOWN_NODE_COLOR is the styleResolver's own pin.)
const EXPANDER_NODE_COLOR = '#f59e0b'

// The colour a node is drawn in when nothing is fading it. Shared by the reducer and by the
// transition's colour channel, which needs the same answer for a node in the OUTGOING picture.
function nodeDisplayColor(node: GraphNode, getNodeColor: (node: GraphNode) => string): string {
  return isExpanderNode(node) ? EXPANDER_NODE_COLOR : getNodeColor(node)
}

// Deterministic layout: the same graph always lands in the same arrangement (Halton init +
// seeded PCG inside the kernel — no Math.random anywhere in the sim).
const FORCE_SEED = 42

// One 60Hz frame in milliseconds. The antigravity wells are stepped in FRAME-TIMES (see
// lib/antigravity/well.ts on why the barrier must not be a function of the refresh rate), so the
// frame's measured delta is divided by this to say how many well steps a long frame owes.
const FRAME_MS = 1000 / 60

// The kernel's own link rest length (useForceLayout's DEFAULT_PARAMS), for the caller that does not
// override it. Only the birth-ring radius reads this — it is a fraction of the natural node spacing,
// so it has to know what that spacing is.
const DEFAULT_LINK_DISTANCE = 30

// THE PINNED FRAME. The world -> [0,1]² normalization is a pure function of this box
// (src/render/viewTransform.ts), and the renderer draws nothing at all until one is pinned
// (GraphRenderer.render bails on a null frame). Derived from the live node extent it would
// rescale every single frame and make a live layout breathe, so it is pinned for the whole
// settling run and moved deliberately (eased) instead.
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

function labelBackgroundColor(darkMode: boolean) {
  return darkMode ? 'rgba(248, 250, 252, 0.94)' : 'rgba(255, 255, 255, 0.9)'
}

function edgeLabelBackgroundColor(darkMode: boolean) {
  return darkMode ? 'rgba(248, 250, 252, 0.92)' : 'rgba(255, 255, 255, 0.92)'
}

// DEV-only: one line per `new GraphRenderer(...)`, so the browser checklist can prove the
// renderer is constructed exactly once per mount (the plan's Part 5 StrictMode counter).
let rendererConstructionCount = 0

interface GraphBundle {
  graph: GraphStore<GraphNodeAttributes, GraphEdgeAttributes>
  nodesById: Map<string, GraphNode>
  attrsById: Map<string, GraphNodeAttributes>
  /** The edge attribute objects, in LINK order. GraphStore keeps these very objects (it
   *  indexes them back through the CSR's edgeIds), which is what lets a transition frame fade an
   *  edge by mutating one. */
  edgeAttrs: GraphEdgeAttributes[]
}

// One GraphStore plus the two lookups the render path needs. Shared by the per-graphData
// memo and by the transition's union graph, which is the whole reason it is a function: the union
// MUST reuse the incoming graph's attribute objects (`reuseAttrs`) so that both graphs move
// together and the swap at the end of the transition is a no-op visually.
function buildGraphBundle(
  data: NormalizedGraphData,
  getEdgeColor: (label: string) => string,
  reuseAttrs?: Map<string, GraphNodeAttributes>,
): GraphBundle {
  const nodesById = new Map<string, GraphNode>()
  // The live mutation targets. GraphStore keeps these very objects
  // (`nodeAttributes = nodes.map(n => n.attributes)`), so mutating one here is what the
  // next refresh reads.
  const attrsById = new Map<string, GraphNodeAttributes>()
  const nodes = data.nodes.map(node => {
    nodesById.set(node.id, node)
    // x/y start at the origin only as a placeholder: the seed effect writes the kernel's
    // deterministic initial layout into these objects before the renderer is constructed (on
    // mount) or swapped onto this graph (on a graph change), so nothing ever paints the
    // collapsed state. A reused object already holds the position it is being drawn at.
    const attributes: GraphNodeAttributes = reuseAttrs?.get(node.id) ?? { x: 0, y: 0, nodeType: node.label }
    attrsById.set(node.id, attributes)
    return { key: node.id, attributes }
  })

  const edgeCounts = new Map<string, number>()
  const edgeAttributes: GraphEdgeAttributes[] = data.links.map(link => {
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

  const graph = new GraphStore<GraphNodeAttributes, GraphEdgeAttributes>({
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
  graph: GraphStore<GraphNodeAttributes, GraphEdgeAttributes>
  nodesById: Map<string, GraphNode>
  attrsById: Map<string, GraphNodeAttributes>
  getNodeSize: (node: GraphNode) => number
  /** The links of the picture this bundle is drawing — the outgoing half of the next union. */
  links: readonly NormalizedGraphLink[]
}

// A drill in flight. `graph` is on the renderer; `finalGraph` is what replaces it at the end.
interface ActiveTransition {
  graph: GraphStore<GraphNodeAttributes, GraphEdgeAttributes>
  nodesById: Map<string, GraphNode>
  attrsById: Map<string, GraphNodeAttributes>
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
  edgeAttrs: GraphEdgeAttributes[]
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
  finalGraph: GraphStore<GraphNodeAttributes, GraphEdgeAttributes>
  finalIds: string[]
  finalAttrsById: Map<string, GraphNodeAttributes>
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
  attrsById: Map<string, GraphNodeAttributes>
  /** Band id -> index into the flex surface (and `basisMul`). Band nodes occupy the surface's
   *  leading indices in both the plain and the union case, so one map serves both. */
  surfaceIndexOf: (id: string) => number
  /** Per-surface-index label-candidacy weights, refilled by every band frame. Sized for the flex
   *  surface, so a transition's ghost tail keeps its zero-initialized slots (no candidacy). */
  basisMul: Float32Array
  /** Interleaved displayed positions of the band graph, for the grow-only bbox pin. */
  scratch: Float32Array
  /** The band graph's own edge attribute objects plus everything a frame writes them from. */
  edgeAttrs: GraphEdgeAttributes[]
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

// The EFFECTIVE DRAWN SIZE of a displayed node lives in ONE place only: the style resolver
// (src/render/styleResolver.ts effectiveNodeSize, reached here through `styleResolver.sizeOf`).
// A second copy in this file was the plan's named drift hazard — a node picking at a size it is
// not drawn at — so it is gone. Ownership order (transition tween, then band channel, then the
// plateau answer) is documented at the authority; a value <= TRANSITION_HIDE_BELOW is drawn
// hidden and therefore unhittable.

// All the node->slot map builder needs of a graph: its node count and its node order. Structural so
// it accepts both the app's GraphStore and the renderer's own view of it (whose attribute types are
// the narrower pipeline ones).
interface SlotMapGraph {
  readonly order: number
  forEachNode(callback: (node: string) => void): void
}

// What the flex competition runs over: the CURRENTLY DISPLAYED node set in dense index order.
interface FlexSurface {
  ids: string[]
  attrsById: Map<string, GraphNodeAttributes>
  pos: Float32Array
  /** Present only during a transition: 1 for a real node, 0 for a ghost. flex skips any index
   *  whose own allocation rolls under 0.5px, so a 0 multiplier takes ghosts out of candidacy
   *  entirely — a node on its way out must not spend a label slot. */
  basisMul: Float32Array | undefined
}

export function GraphView({ graphData, labelBudget, labelFlexLevers = LABEL_FLEX_LEVER_DEFAULTS, highlightGeometry = DEFAULT_HIGHLIGHT_GEOMETRY, focusedNodeId, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, layoutParams, pictureKey, genealogy, birthAnchor, bandSpec, antigravity, voronoiEnabled = false, onCameraRatio, wheelNotch, getNodeDisplayName, getNodeColor, getNodeSize, getEdgeColor, onNodeClick }: GraphViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const rendererRef = useRef<GraphRenderer | null>(null)
  // The hover state machine (src/input/interactionDispatcher.ts) asked for a highlights repaint.
  // The frame consumes it once per tick, and parking treats a set flag exactly like a non-empty
  // inbox (the veto at the park decision).
  const highlightsDirtyRef = useRef(false)
  // A FULL render is owed: something changed that `renderHighlightsOnly()` cannot express, because
  // that path repaints the two 2D overlays and leaves every GL buffer and the pinned frame's
  // matrix exactly as the last full render left them. Two writers, both inherited from the
  // scheduleRender callers the E3 redirect used to intercept: a re-pinned frame (applyBBox — the
  // matrix changes, so the discs and edges must be re-drawn) and a resize (the renderer has
  // already re-sized the GL backing stores, which CLEARS them). Tracked so the cheap path can
  // never swallow one of those.
  const renderOwedRef = useRef(false)
  // The bbox that is pinned RIGHT NOW. Held here because it is computed before the renderer
  // exists on mount (the seed effect runs ahead of the construction effect).
  const customBBoxRef = useRef<BBox | null>(null)
  // Where the pinned frame is HEADING: the box the ease is aiming at, which is also the box the
  // grow-only coverage test is taken against (testing against the eased intermediate would re-aim
  // on every frame of every ease).
  const bboxTargetRef = useRef<BBox | null>(null)
  const bboxEaseRef = useRef<BBoxEase | null>(null)

  // The drag. `moved` is what swallows the click that trails a drag: the captor's own suppression
  // counts `draggedEvents`, but it increments AFTER the `sigmaDefaultPrevented` early-return
  // (src/input/mouseCaptor.ts handleMove, :fp mouse.ts) — so a drag we intercept never registers
  // there and the trailing click would still fire `clickNode`. See lib/dragState.ts for the rest.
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

  // THE PICKING CACHE (built in the construction effect). The fork resolved "what is under the
  // pointer?" by reading one pixel back from a GPU picking framebuffer on EVERY wheel tick and
  // EVERY mousemove — a synchronous readPixels, i.e. a full pipeline stall (measured 1.05ms of
  // visible flame-chart time, understating the stall). Replaced by CPU hit-testing
  // (lib/cpuPicking.ts) over the same data the renderer draws from, answered ONCE PER FRAME:
  //   - the pointer lives on the DISPATCHER (src/input/interactionDispatcher.ts): its `handleMove`
  //     records two numbers and wakes the loop when they changed, and resolves nothing.
  //   - pickCacheRef: the PickCache (src/input/pickCache.ts) — the dense mirrors the scans read,
  //     the per-picture edge list and its spatial index, and one held answer for one position,
  //     stamped with the frame generation it was computed under. Fresh = this generation or the
  //     previous one (the codebase-wide ≤1-frame record-and-wake contract); the SYNCHRONOUS
  //     press/click path serves from it and computes on miss. Its generation is bumped once at the
  //     top of every frame(). While parked it is frozen — which keeps the cache valid
  //     indefinitely, exactly as long as the picture cannot change.
  //   - THE FRAME takes the one pick (step 0.5) and hands it to the dispatcher's hover machine;
  //     the `raf.before` precompute hook and its one-pending guard are gone with it.
  const pickCacheRef = useRef<PickCache | null>(null)
  const dispatcherRef = useRef<InteractionDispatcher | null>(null)
  // The wheel captor, so the reactive zoom notch can reach it through its `setSettings` seam
  // (the captor is built once in the construction effect; settings changes MUST not rebuild it).
  const mouseCaptorRef = useRef<MouseCaptor | null>(null)
  // THE ONE STYLING AUTHORITY, reachable from the style effect: its static per-node memo (display
  // name + base colour) is keyed on GraphNode identity, which cannot see the styling FUNCTIONS
  // changing their minds about an unchanged node. The style effect drops the memo for exactly that.
  const styleResolverRef = useRef<StyleResolver | null>(null)

  // THE one rAF slot this view owns. rafLoop keys callbacks by id and REPLACES on re-add, so
  // registering repeatedly is idempotent and a settled view costs nothing (the loop cancels its
  // own frame once the last callback leaves).
  const rafKey = useId()
  // Is the frame loop registered? wakeLoop's whole gate: a wake while the loop runs is a no-op.
  const loopRunningRef = useRef(false)

  // ---- THE ONE-LOOP FRAME ASSEMBLY's own state -----------------------------------------------
  // NODE ORDER -> KERNEL DENSE SLOT, for the graph the renderer is holding. The frame hands this to
  // the assembly pass, which reads the kernel's interleaved buffer directly and writes the attribute
  // objects itself — that is `forceSeam.writePositions`' `Map.get(id)` per node, gone from the
  // steady frame. Rebuilt only when the graph or the kernel's `ids` array is replaced (a swap);
  // `-1` marks a node the kernel does not own (a transition ghost), whose position stays whatever
  // the tween layer wrote.
  const slotMapRef = useRef<{ graph: SlotMapGraph; ids: readonly string[]; slots: Int32Array } | null>(null)
  // Scratch for the grow-only coverage test: an extent + a padding is a box, and the box only has to
  // be a fresh object when it is actually PINNED (the renderer holds a pinned box by reference).
  const extentBoxRef = useRef<BBox>({ x: [0, 0], y: [0, 0] })
  // The label competition moved the set, but this frame painted before the pass ran (the documented
  // "a running frame paints last frame's set"). The NEXT frame must therefore re-assemble even if
  // nothing in the world moved — the resolver's `label` per node is what changed.
  const labelSetDirtyRef = useRef(false)
  // A label INPUT that is not the world changed outside the frame (the label budget, the focus, the
  // displayed surface, the viewport size). Forces one label pass even on a frame that is otherwise
  // provably idle. Set by the style effect, the resize handler and setFlexSurface.
  const labelInputsDirtyRef = useRef(false)

  const transitionRef = useRef<ActiveTransition | null>(null)
  // The band in flight (see ActiveBand). Rebuilt by the swap effect for every picture that has a
  // bandSpec, nulled for every picture that does not; the camera handler and the frame loop are
  // its only other writers (targetP / the applied channels).
  const bandRef = useRef<ActiveBand | null>(null)
  // ANTIGRAVITY's live state (lib/antigravity/mode.ts ActiveAntigravity): the book of wells, the dense
  // field they drive, the size channel and the gesture's energy bit. Written by the swap layout effect
  // (which is also where its arrays are published into the kernel's params, through the seed plan) and
  // by the frame; null on every non-antigravity path. MUTUALLY EXCLUSIVE with bandRef — asserted.
  const antigravityRef = useRef<ActiveAntigravity | null>(null)
  // The wheel's own inbox, in the same record-and-wake shape as the camera and drag inboxes: the
  // dispatch handler clamps one event and adds it to its host's total, the frame drains the lot.
  const wheelInboxRef = useRef(createWheelInbox())
  const prevBundleRef = useRef<RenderedBundle | null>(null)
  const flexSurfaceRef = useRef<FlexSurface | null>(null)
  const labelIdsRef = useRef<Set<string>>(new Set())
  // The label set is DOUBLE-BUFFERED: the pass fills the spare, compares it with the live one and
  // swaps the two roles. `new Set()` per frame was the label pass's one per-frame allocation, and
  // the resolver reads the live ref (`hasForcedLabel`), so the spare is never the one being read.
  const labelIdsSpareRef = useRef<Set<string>>(new Set())
  // Set by the swap policy (armFit), consumed by that graph's FIRST settle. A drag or a param
  // reheat re-settles without re-arming it, so the camera is never yanked out from under the user.
  const fitPendingRef = useRef(false)
  // ENTERING ANTIGRAVITY MODE: the one moment the mode's frame and camera are set, ever.
  //
  // Written by the swap layout effect when the regime flips INTO the mode, consumed by the seed effect
  // of the same commit (which is the first place the incoming kernel's positions exist). It does two
  // things and then stops existing: it pins the frame HARD at the entry picture's own extent — no
  // ease, because easing into the lab is exactly the animation directive 2 removes — and it sets the
  // camera to the mode's entry zoom. From then on the frame is frozen (see the frame's bbox section)
  // and the camera belongs to the user.
  const antigravityEntryRef = useRef(false)
  // The entry zoom the seed effect could not apply because no renderer existed yet (a MOUNT that lands
  // straight in the mode: the seed effect runs before the construction effect by design). The
  // construction effect applies it the moment the camera exists. Null = nothing pending.
  const pendingEntryZoomRef = useRef<number | null>(null)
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
  // THE BOUNDED COLOUR MEMO (lib/colorMix.ts createMixHexCache). Every per-frame colour pass — the
  // transition's edge and node fades, the band's edge fade and its children's parent->own fade —
  // used to re-parse two hex strings and build a third for EVERY faded item on every frame the
  // quantized bucket moved: up to 43k string builds in one frame at the "thicc" fixture, and a
  // burst of them the moment a bucket changed. The quantization already caps the answer set at
  // (palette pairs x 17), so this holds them. Cleared on a graph swap, where the palette can
  // change under it; bounded even if it never were.
  const mixCacheRef = useRef(createMixHexCache())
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

  // The kernel's view of the graph. Same memo key as the GraphStore below, so the kernel and
  // the attribute objects are always rebuilt on the same commit. During a band the kernel gets
  // the FINE stratum only (lib/forceSeam.ts toBandForceInput): the coarse discs are never
  // simulated — they are drawn at their members' mean — so simulating them would only have each
  // disc repel its own children. `bandSpec` and `graphData` move in lockstep from App.
  const layoutGraphInput = useMemo(() => (
    bandSpec
      ? toBandForceInput(graphData, id => parseClusterNodeId(id)?.level === bandSpec.from)
      : toForceGraphInput(graphData)
  ), [graphData, bandSpec])
  // THE ASYNC-KERNEL WAKE-UP. Above a size threshold useForceLayout builds a WasmKernel — a module
  // worker that takes tens of milliseconds to spawn and compile. It lands AFTER the seed-and-start
  // effect below has already run, found `readPositions()` null, and returned without waking the rAF
  // loop; nothing else would ever wake it, and the picture would sit on the outgoing frame forever.
  // Bumping this counter re-runs that effect against the kernel that has just appeared. It is never
  // fired on the main-thread path (see UseForceLayoutOptions.onReady), so a ts-bh graph swap costs
  // exactly the renders it always did — one async build, one extra render.
  const [kernelEpoch, setKernelEpoch] = useState(0)
  const handleKernelReady = useCallback(() => setKernelEpoch(epoch => epoch + 1), [])
  // ANTIGRAVITY PINS THE BACKEND. `applyCollision` and `applyRadial` — the exclusion disks and the
  // orbital rings, i.e. the entire mode — are CPU-only (the documented ts-naive/ts-bh boundary in
  // core/types.ts; the wasm worker's Rust Sim implements neither), so in-mode the kernel choice is not
  // the size threshold's to make. Out of mode this is undefined and the threshold + the human's QA
  // globals decide exactly as before.
  const kernelBackendOverride = antigravity ? ('ts-bh' as const) : undefined
  const layout = useForceLayout({
    graphInput: layoutGraphInput, params: layoutParams, seed: FORCE_SEED, seedPlanRef,
    backendOverride: kernelBackendOverride,
    onReady: handleKernelReady,
  })

  // Only structural inputs rebuild the graph. `getEdgeColor` is listed because edge
  // styling is still baked into the graph, but the parent memoizes it with no
  // dependencies, so it never actually triggers a rebuild. Edges keep baked attributes
  // on purpose: an edgeReducer would visit edges in CSR order (grouped by source node),
  // which would change the order the edge palette hands out colors in.
  const { graph, nodesById, attrsById, edgeAttrs } = useMemo(
    () => buildGraphBundle(graphData, getEdgeColor),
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
    antigravity,
    labelBudget,
    labelFlexLevers,
    highlightGeometry,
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
      antigravity,
      labelBudget,
      labelFlexLevers,
      highlightGeometry,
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
  }, [graph, nodesById, attrsById, layout, antigravity, labelBudget, labelFlexLevers, highlightGeometry, focusedNodeId, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, getNodeDisplayName, getNodeColor, getNodeSize, onNodeClick, onCameraRatio])

  // Pin (or re-pin) the normalization frame. Before the renderer exists this only records the
  // box; the construction effect applies whatever is recorded.
  //
  // ATOMIC, where sigma's setCustomBBox was not. The fork stored the box and scheduled a render,
  // so until the next process() ran `getGraphDimensions()` answered with the NEW box while the
  // buffers still held positions normalised against the OLD one — a torn window every projection
  // reader had to be ordered around. The owned pipeline writes RAW WORLD positions and folds the
  // normalisation into `u_matrix` per frame, so there is no second copy to fall out of step with:
  // the box is consumed, whole, by the next render(). Which is also why a re-pin owes a FULL
  // render — the matrix moved, and the overlay-only path would leave the discs behind.
  const applyBBox = useCallback((bbox: BBox) => {
    customBBoxRef.current = bbox
    renderOwedRef.current = true
    rendererRef.current?.setViewFrame(bbox)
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

  // ONE whole-graph repaint: the display pipeline's node + edge pass (StyleResolver over every
  // node, typed-array instance writes) followed by the three GL draws and the two overlay
  // passes. Synchronous.
  //
  // SINCE THE ONE-LOOP ASSEMBLY this is the OUT-OF-BAND repaint — the one that assembles from the
  // ATTRIBUTE OBJECTS because it is not paired with a kernel read: the style effect's swap repaint,
  // and the two label-set repaints at the bottom of the frame (a changed label set changes the
  // resolver's answer, so those genuinely need the pass to run again). The frame's normal paint is
  // `paintFrame()` below, which draws what the frame's own assembly already placed.
  const repaint = useCallback(() => {
    rendererRef.current?.render()
    labelSetDirtyRef.current = false
  }, [])

  // DRAW ONLY: the three GL draws and the overlay passes over the buffers the frame's assembly pass
  // already filled. Legal for every frame that painted this way because the buffers hold RAW WORLD
  // positions — a re-pinned frame, a camera move or a resize changes the MATRIX (and the backing
  // store), never the instance data, so a frame whose world did not move can repaint the exact same
  // buffers through a new matrix without resolving a single node.
  const paintFrame = useCallback(() => {
    rendererRef.current?.paint()
  }, [])

  // The lightweight pass — the 2D overlays only, leaving every GL buffer exactly as the last full
  // render left them (the fork's equivalent was its scheduled hover frame,
  // renderHighlightedNodes + renderEdgeLabels, sigma.ts:1241-1248). Called by the frame's cheap
  // path when the highlight flag is the only dirty work of a tick: a full render would refill
  // every buffer to draw an identical picture under an updated hover overlay.
  const renderHighlightsOnly = useCallback(() => {
    rendererRef.current?.renderHighlightsOnly()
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
      mixCache: mixCacheRef.current,
    })
    applyBandEdgeFrame(
      band.edgeAttrs,
      band.edgeSides,
      band.edgeBaseColors,
      band.edgeBaseLabels,
      stageColor(latestPropsRef.current.darkMode),
      band.p,
      mixCacheRef.current,
    )
  }, [])

  // The bbox of what is actually ON SCREEN.
  //
  // THE SEED EFFECT'S TOOL, and since the one-loop assembly only its: a frame gets the same answer
  // out of the pass that placed the nodes (`FrameExtent` + writeBBoxFromExtent), instead of walking
  // the same set a second and third time. The seed effect runs BEFORE any frame — there is no
  // assembly to take an extent from yet — so it still scans, once per graph.
  //
  // Outside a transition that is the kernel's own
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

    // The flex positions (P2). STEADY PATH (inside a frame): flex reads the adopted MIRROR's raw
    // world positions directly — `pos: mirror.positions` aliases the display cache O(1), no
    // per-node copy — with `sySign: affine.ySign` so its y lands in viewport space exactly as a
    // pre-flipped `[x, y * ySign]` array did. Used only when the mirror fully covers the surface
    // (`count === surface.ids.length`): a commit window where the surface is ahead of the cache
    // falls back, because `fillFlexPositions` parks uncovered nodes far off-screen (they must lose
    // candidacy) where an aliased stale cache tail would not. FALLBACK (the seed/style effects run
    // outside a frame, before any adoption): `fillFlexPositions` builds `[x, y * ySign]` into
    // `surface.pos` and flex uses it with the default `sySign` 1.
    const mirror = pickCacheRef.current?.mirror
    const steady = !!mirror && mirror.surface === surface && mirror.count === surface.ids.length
    let pos = surface.pos
    let sySign = 1
    if (steady) {
      pos = mirror.positions
      sySign = affine.ySign
    } else {
      fillFlexPositions(surface.ids, surface.attrsById, affine.ySign, surface.pos)
      pos = surface.pos
    }
    const flex = getFlexSet()
    flex.step({
      pos,
      sySign,
      n: surface.ids.length,
      k: affine.k,
      tx: affine.tx,
      ty: affine.ty,
      width,
      height,
      params: labelFlexParams(
        bboxSpan(customBBoxRef.current),
        latestPropsRef.current.labelBudget,
        latestPropsRef.current.labelFlexLevers,
      ),
      basisMul: surface.basisMul,
    })

    // `active` is the superset flex keeps eased (side >= 0.5 OR live); the LIVE subset is the
    // budget's actual winners. Labels are binary — there is no size channel to ease a losing one
    // out with — so the crisp live set is the honest read, and stickiness (not a fade tail) is
    // what stops it flickering.
    const next = labelIdsSpareRef.current
    next.clear()
    for (const index of flex.active) {
      if (flex.isLive(index)) next.add(surface.ids[index])
    }
    const changed = !sameIdSet(next, labelIdsRef.current)
    labelIdsSpareRef.current = labelIdsRef.current
    labelIdsRef.current = next
    return changed
  }, [getFlexSet])

  // Re-aim the competition at a new displayed node set. resize() drops every eased side and the
  // sticky set, which is correct: dense indices have just changed meaning.
  const setFlexSurface = useCallback((
    ids: string[],
    surfaceAttrs: Map<string, GraphNodeAttributes>,
    basisMul: Float32Array | undefined,
  ) => {
    flexSurfaceRef.current = { ids, attrsById: surfaceAttrs, pos: new Float32Array(ids.length * 2), basisMul }
    getFlexSet().resize(ids.length)
    labelIdsRef.current = new Set()
    // A new surface is a label input the frame cannot see in the world: force the next frame's pass.
    labelInputsDirtyRef.current = true
    // The picking cache answered for the OLD surface's picture; a cached id may not even exist
    // in the graph about to land on the renderer. Every surface re-aim invalidates it — the
    // ANSWER, not the cache object: dropping the object here (as this did before E5) also
    // dropped the frame's `bump()` target, which froze the generation clock after the first
    // graph swap and made every later entry read as permanently fresh.
    pickCacheRef.current?.invalidate()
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
      mixCacheRef.current,
    )
    applyColorFrame(transition.colorFades, transition.colorById, transition.mix, mixCacheRef.current)
    transition.frames += 1
    if (isTransitionDone(result, transition.frames)) {
      finishTransition()
      return false
    }
    return true
  }, [getTweenLayer, finishTransition])

  // What the antigravity step reports back to the frame. A frozen singleton for the (overwhelmingly
  // common) no-mode case, so a plateau frame allocates nothing for a mode it is not in.
  const antigravityIdle = useMemo(() => ({ dirty: false, live: false }), [])
  // Scratch for the wheel drain: the hosts that received input this frame, in drain order. Reused —
  // `drain` emits a host's chunks contiguously, so "differs from the last one pushed" is a complete
  // dedup.
  const wheelTouchedRef = useRef<string[]>([])

  /**
   * ONE FRAME OF ANTIGRAVITY — steps 1.5 of the frame, between the inboxes and `layout.tick()`.
   *
   * THE ORDER IS THE DESIGN, and it is why this runs BEFORE the tick:
   *
   *   1. the wheel inbox: wake the sim if the gesture just started, drain the clamped deltas into the
   *      wells, and hand each touched host its two picture-derived signals (Â, D̂);
   *   2. `stepDisclosure` — the wells advance, kicks decay, and the park guarantee reports `anyLive`;
   *   3. re-project the field onto the LIVE kernel slot order and refresh the size channel. The kernel
   *      reads `params.collideMul/chargeMul/radial` fresh every step and holds the very arrays this
   *      writes, so publishing IS writing them — no setParams, no reheat;
   *   4. the deferred commit (see ActiveAntigravity.pendingCommits);
   *   5. the energy tail: everything parked ⇒ hand alpha back to 0 and let the kernel cool.
   *
   * Step 3 before the tick means the forces this tick integrates are the forces this frame's q
   * describes — a frame late and the picture would always be chasing the gesture by one frame.
   */
  const stepAntigravity = useCallback((dtMs: number): { dirty: boolean; live: boolean } => {
    const ag = antigravityRef.current
    if (!ag) return antigravityIdle
    const latest = latestPropsRef.current
    const layout = latest.layout
    const view = ag.view
    const inbox = wheelInboxRef.current
    const indexOf = (id: string) => layout.indexOf(id)

    // --- 1. the wheel -------------------------------------------------------------------------
    if (!inbox.isEmpty()) {
      // ENERGY, GESTURE START. `wake` is only legal on a PARKED sim (it zeroes velocities, which is a
      // visible stutter on a moving layout) — and only a parked sim needs it, because a sim below
      // alphaMin never reads its alphaTarget again. A layout still settling just gets the target.
      if (!ag.warm) {
        if (layout.isSettled()) layout.wake(ANTIGRAVITY_GESTURE_ALPHA)
        layout.setAlphaTarget(ANTIGRAVITY_GESTURE_ALPHA_TARGET)
        ag.warm = true
      }
      const touched = wheelTouchedRef.current
      touched.length = 0
      inbox.drain(ag.disclosure.tuning.wheelDeltaClamp, (id, magnitude, direction) => {
        if (touched[touched.length - 1] !== id) touched.push(id)
        ag.disclosure.injectWheel(id, magnitude, { direction })
      })
      // THE TWO PICTURE SIGNALS, applied after the drain because `setSignals` only speaks to an entry
      // that exists and the drain is what creates it. Neither is read until `stepDisclosure` evaluates
      // the barrier below, so this order costs nothing.
      const positions = layout.readPositions()
      const frame = rendererRef.current?.getViewFrame() ?? null
      const affine = frame ? viewportAffine(frame) : null
      const width = frame?.dimensions.width ?? 0
      const height = frame?.dimensions.height ?? 0
      for (const id of touched) {
        const orbit = ag.orbitOf.get(id)
        if (!orbit) continue
        const apparent = affine
          ? apparentOf({
            collideRadius: view.collideRadius,
            hostS: orbit.hostS,
            k: affine.k,
            width,
            height,
            refFraction: view.apparentRef,
          })
          : 0
        let room = 1
        if (positions) {
          let snapshot = ag.rooms.get(id)
          if (!snapshot) {
            snapshot = snapshotRing(orbit, positions, indexOf)
            ag.rooms.set(id, snapshot)
          }
          const moved = ringDisplacement(snapshot, positions, indexOf)
          // THE SNAPSHOT'S AGE IS AN INPUT (mode.ts roomOf). On the frame the snapshot is taken the
          // ring has provably not moved, and reporting that as "no room" pinned the barrier at its max
          // clamp from frame zero of every gesture — a veto that could only ever be hostile. The age is
          // counted in DRIVEN frames, which is what makes it "how long has this gesture had to make
          // room", and it is bumped after the read so the first frame reads 0.
          room = roomOf(moved.sum, moved.count, view.collideRadius * orbit.hostS, snapshot.frames)
          snapshot.frames += 1
        }
        ag.disclosure.setSignals(id, { apparent, room })
      }
    }

    // --- 2. the wells -------------------------------------------------------------------------
    // FRAME-TIMES, not milliseconds: the well is frame-quantized on purpose (a barrier that moved with
    // the refresh rate would be a different product on a 120Hz display), so a long frame is absorbed by
    // substeps. `dtMs` is already clamped to 64 by the frame, i.e. at most the module's 4 substeps.
    const step = ag.disclosure.stepDisclosure(dtMs / FRAME_MS)

    // --- 3. the field + the size channel ------------------------------------------------------
    // Rebuilt when q moved, when anything is still live (a decaying kick moves chargeMul with nothing
    // else changing), and on the ONE frame after the last live one — that frame is where a kick's final
    // decay to exactly 0 lands, and it has to reach the arrays like any other change.
    // A kernel with no bodies has no slots to project onto, and rebuilding against it would EMPTY the
    // size channel for a frame — every ring body popping to its plateau size and back. Unreachable on
    // the pinned ts-bh backend (its build is synchronous), guarded because the cost of the guard is one
    // comparison and the cost of being wrong is a visible flash.
    const changed = (step.moved.length > 0 || step.anyLive || ag.wasLive) && layout.ids.length > 0
    ag.wasLive = step.anyLive
    let dirty = false
    if (changed) {
      buildAntigravityField({
        count: layout.ids.length,
        indexOf,
        orbits: view.orbits,
        state: ag.disclosure,
        ring: view.ring,
        strength: view.radialStrength,
      }, ag.field)
      writeAntigravitySizes(
        { orbits: view.orbits, field: ag.field, indexOf, collideRadius: view.collideRadius },
        ag.sizeById,
      )
      // THE GROW GUARD. The field was built at exactly this kernel's body count (syncAntigravityState),
      // and a kernel's count cannot change without a rebuild — so `grow` can never fire here and the
      // arrays the kernel holds can never go stale. If that ever stops being true, say so and re-publish
      // rather than draw a picture the sim is not computing.
      const published = ag.published
      if (published && (published.collideMul !== ag.field.collideMul || published.chargeMul !== ag.field.chargeMul)) {
        console.error('[GraphView] antigravity field grew inside a kernel — re-publishing')
        layout.setParams(antigravityParams(ag))
        ag.published = { collideMul: ag.field.collideMul, chargeMul: ag.field.chargeMul }
      }
      dirty = true
    }

    // --- 4. the deferred commit ---------------------------------------------------------------
    // `step.committed` is a REUSED array, so anything kept out of it is copied out.
    for (const id of step.committed) {
      if (!ag.pendingCommits.includes(id)) ag.pendingCommits.push(id)
    }
    // A collapsed host's gesture is over; its room snapshot describes a gesture nobody is making.
    for (const id of step.collapsed) ag.rooms.delete(id)
    if (!step.anyLive && ag.pendingCommits.length > 0) {
      const batch = ag.pendingCommits.slice()
      ag.pendingCommits.length = 0
      for (const id of batch) ag.rooms.delete(id)
      view.onCommitted(batch)
    }

    // --- 5. the energy tail -------------------------------------------------------------------
    if (!step.anyLive && ag.warm) {
      layout.setAlphaTarget(0)
      ag.warm = false
    }
    return { dirty, live: step.anyLive }
  }, [antigravityIdle])

  // NODE ORDER -> KERNEL SLOT, memoized on the (graph, ids) pair that defines it. This is the ONE
  // Map-per-node crossing of the dense-index seam that the app still pays — and it pays it once per
  // SWAP, not once per frame, which is the whole point: `writePositions` paid it 15,000 times a
  // frame forever. `-1` for a node the kernel does not own (a transition ghost, a coarse band disc).
  //
  // The seam rule from lib/forceSeam.ts is unchanged and is exactly what this encodes: slot i belongs
  // to `ids[i]` (lexical), never to the i-th node of the graph (insertion order).
  const slotMapFor = useCallback((
    graph: SlotMapGraph,
    ids: readonly string[],
  ): Int32Array => {
    const held = slotMapRef.current
    if (held && held.graph === graph && held.ids === ids) return held.slots
    const slotById = new Map<string, number>()
    for (let i = 0; i < ids.length; i++) if (!slotById.has(ids[i])) slotById.set(ids[i], i)
    const slots = new Int32Array(graph.order)
    let i = 0
    graph.forEachNode(id => {
      const slot = slotById.get(id)
      slots[i] = slot === undefined ? -1 : slot
      i += 1
    })
    slotMapRef.current = { graph, ids, slots }
    return slots
  }, [])

  // THE FRAME — the app's single per-frame work site. SHAPE IS LOAD-BEARING:
  //
  //   0. bump the picking generation  (any pick cached two frames back is stale)
  //   0.5 THE PICK + the hover machine  (one computePickAt at the latest pointer, per frame)
  //   1. consume inboxes  (camera -> band targetP + the zoom publisher; drag -> mapping + pin)
  //   2. layout.tick()
  //   3. the band frame / the transition's ghost + channel writes (both write ATTRS, both sparse or
  //      band-scoped; neither is a whole-graph pass any more)
  //   4. THE ASSEMBLY — renderer.assembleFrame(kernel positions, node->slot): the frame's ONE node
  //      visit and ONE edge visit. Kernel positions in; attrs, styles, instance buffers, the display
  //      cache, the label/edge-label candidates and the world EXTENT out. Skipped outright when the
  //      world did not move.
  //   5. bbox aim/ease from that extent  (+ the pending fit, fired alongside the final ease)
  //   6. paintFrame()  — the draws + overlays over what step 4 placed; synchronous, and the only
  //      paint anything makes: the renderer owns no scheduling of any kind
  //   6.5 ADOPT the pick mirror (O(1), by reference, from the display cache)
  //   7. runLabelPass()  — post-repaint state; may trigger the single parking repaint
  //   8. park when atRest && no transition && no bbox ease && bandClean && inboxes empty
  //
  // Step 1 first: the pin and the band presence are inputs to the tick and the position write.
  // `advanced` is computed up front because the park test has to see whether the KERNEL moved,
  // independently of whether the TRANSITION or the BBOX EASE is still moving pixels.
  //
  // WHERE THE POSITION WRITE WENT (the one-loop pass). It used to be step 3: `writePositions` walked
  // the kernel's ids and looked each node's attribute object up in a Map, and then the repaint's
  // node pass walked the graph AGAIN to read those same objects back. Both are now the single loop
  // of step 4 — the kernel buffer is read at the slot the node's own index names, written to attrs,
  // and resolved, in one visit. The ordering contract that mattered ("the ghosts' tween writes land
  // after the base position write") is now structural rather than sequential: the base write only
  // ever touches nodes the kernel owns, and a ghost (slot -1) has its position READ off the attrs
  // the tween layer just wrote. The remaining `writePositions` call below is the swap commit window,
  // where the renderer still holds the outgoing graph and the incoming attrs must still be advanced.
  //
  // WHY THE LABEL PASS RUNS AFTER THE REPAINT. E1 changed the projection source: the label
  // pass now consumes the closed-form affine from src/render/viewTransform.ts over ONE live
  // frame (the pinned bbox + live camera) — the same frame the renderer itself projects through,
  // so there is no torn window left to order around. The ordering constraint that remains is the
  // opposite half of the same story: the affine must read the bbox and dimensions AFTER this
  // frame's repaint-side writes (the bbox ease lands here), or it projects last frame's picture —
  // the same sticky wrong-set failure the probe path had. After the repaint both halves agree.
  // The cost is that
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
    // forever. (The bump lands BEFORE this frame's own pick, so that pick's entry is stamped with
    // the CURRENT generation and reads as one generation old for the press/click queries arriving
    // between this frame and the next — inside the freshness window by construction.)
    pickCacheRef.current?.bump()

    // --- 0.5 THE PICK OF THE FRAME, and the hover machine it drives -------------------------
    // This is where "what is under the pointer?" is answered, once, for the whole frame. It reads
    // the MIRRORS the previous frame's step 3.5 filled — which is precisely the staleness the old
    // `raf.before` precompute had (it ran ahead of this frame's tick, over `attrsById` as the
    // previous frame's position write left it). Nothing got staler; one scan replaced two or three.
    //
    // The hover EMISSIONS now fire from here rather than from inside the mousemove dispatch. The
    // event names, payloads, node > edge precedence and leave-before-enter ordering are unchanged
    // (interactionDispatcher.resolveHover is the same state machine); what moved is the moment.
    // Hover latency is ≤1 frame — the same contract every record-and-wake input in this file lives
    // under, and in practice identical to before: the old path emitted at event time but only set
    // the highlight flag and woke the loop, so the ring was painted by the following frame either
    // way. See the dispatcher's class header for the full statement of the change.
    const dispatcher = dispatcherRef.current
    const pickCache = pickCacheRef.current
    const pointer = dispatcher?.getPointer()
    if (dispatcher && pickCache && pointer) {
      const result = pickCache.pick(pointer.x, pointer.y)
      dispatcher.resolveHover(result.node, result.edge)
    }

    // Consume the highlight flag — AFTER the hover machine, so a change it just emitted is this
    // frame's work rather than a park veto that costs an extra tick. A re-set later in this frame
    // is still caught by the park veto below, like a late inbox post.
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
      // A camera move changes what sits under a STATIONARY pointer (sizes and positions on screen
      // both shift). It used to have to re-arm the pick precompute here; it no longer does — every
      // frame picks, and a camera reading means there IS a frame. The re-arm and its one-pending
      // guard are gone with the hook.
    }
    // DRAG. One mapping + pin per frame from the LATEST pointer, instead of one per mousemove —
    // the pin is idempotent on position, so kernel semantics are unchanged. (endDrag flushes this
    // same inbox at event time, so a release never loses its final move or the moved flag.)
    const dragReading = dragInboxRef.current.take()
    if (dragReading) applyDragMoveRef.current?.(dragReading)

    // --- 1.5 ANTIGRAVITY: the wheel inbox, the wells, the field --------------------------------
    // Before the tick, so this tick integrates the forces this frame's q describes (see
    // stepAntigravity). A no-op — one ref read — on every non-antigravity frame.
    const disclosure = stepAntigravity(dtMs)

    const advanced = latest.layout.tick()
    const positions = latest.layout.readPositions()

    // --- the band frame and the transition, both of which write BEFORE the assembly ------------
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
    const renderer = rendererRef.current
    let transitionActive = false
    let bandApplied = false
    // CAN THE ASSEMBLY TAKE THE KERNEL BUFFER DIRECTLY? Only when the renderer is holding exactly the
    // graph this frame's kernel describes, and no band is remapping every position:
    //   * a BAND derives its own positions (centroids + the marriage lerp) and publishes id-keyed
    //     channels the style authority reads, so the assembly consumes ITS output off the attrs;
    //   * in a SWAP COMMIT WINDOW the renderer still holds the outgoing graph for a frame while the
    //     kernel already describes the incoming one. Feeding the outgoing graph the incoming kernel's
    //     slots would move a picture that is about to be replaced; the outgoing graph keeps painting
    //     its own attrs (what it did before), and the incoming attrs are advanced by the Map-walking
    //     `writePositions` — the one place it is still the right tool, and a window one frame long.
    const expectedGraph = transitionRef.current?.graph ?? latest.graph
    const denseOk = shouldTakeKernelPositions({
      hasPositions: !!positions,
      bandLive: !!band,
      rendererHoldsExpectedGraph: !!renderer && renderer.getGraph() === expectedGraph,
    })
    if (positions) {
      if (band) {
        if (band.targetP !== band.p || advanced || !latest.layout.isSettled()) {
          applyBandNow(band, positions)
          bandApplied = true
        }
      } else if (!denseOk) {
        writePositions(positions, latest.layout.ids, latest.attrsById)
      }
      if (transitionRef.current) transitionActive = stepTransition(positions)
    }

    const atRest = !advanced && latest.layout.isSettled() && !transitionActive

    // --- 3.5 THE PICK MIRROR — NOW ADOPTED POST-REPAINT (P1), NOT FILLED HERE ------------------
    // The frame's old step-3.5 `fillMirror` did two O(n) passes: a Map-lookup `attrsById.get(id)`
    // per node for world positions, and a `sizeOf` resolution per node (`~0.20ms` at 15k while a
    // pointer is tracked). Both are gone: the assembly's one node pass (step 4 below) already
    // resolved every node's world position and put a hidden-zeroed `pickSizes` in the display cache,
    // and the P0 identity (surface `ids` order ≡ cache node order — see setFlexSurface and the swap
    // effect) makes those arrays directly aliasable into the mirror in O(1). The adoption happens
    // right after the render decision below, SO positions+sizes are this frame's coherent pair and
    // the label pass (step 7) reads freshly-adopted positions out of the mirror. The next frame's
    // pick (step 0.5) reads it the same ≤1-frame-stale way it always has. A pick that arrives
    // outside a frame (swap commit window, pre-first-repaint) still fills on demand via
    // `mirror.fill`/`fillSizes` — unchanged.
    // `worldMoved` (the edge-grid gate) is carried into the adoption below, from this same `atRest`
    // /`bandApplied` pair.

    // --- 4. THE ASSEMBLY: the frame's ONE node pass and ONE edge pass -------------------------
    // WHAT GATES IT. Everything the pass produces is a function of the WORLD (positions, the style
    // channels, the graph) — never of the camera, the pinned box or the viewport, because the buffers
    // hold raw world coordinates and only the matrix carries the view. So a frame whose world stood
    // still can skip the pass outright and still paint a correct picture through a new matrix: that
    // is what makes a pointer-only frame, a pan of a settled graph and a bbox ease over a cooled
    // layout cost ZERO dense work. `worldMoved` is the same pair the mirror adopt uses.
    //
    // The one non-world input that forces a re-assembly is the LABEL SET: the resolver folds it into
    // each node's `label`, and a frame paints the set the PREVIOUS frame's competition produced (the
    // documented order), so the frame after a set change owes the pass whether the world moved or not.
    const worldMoved = !atRest || bandApplied
    let extent = null as ReturnType<GraphRenderer['assembleFrame']>
    let assembled = false
    if (renderer && shouldAssemble({
      worldMoved,
      labelSetDirty: labelSetDirtyRef.current,
      dragReading: !!dragReading,
      disclosureDirty: disclosure.dirty,
    })) {
      extent = renderer.assembleFrame(
        denseOk ? positions : null,
        denseOk ? slotMapFor(renderer.getGraph(), latest.layout.ids) : null,
      )
      labelSetDirtyRef.current = false
      assembled = true
    }

    // --- the pinned frame ---
    // FROZEN FOR THE LENGTH OF A DRAG. The drag inverts pointer -> world through this box, so a box
    // that moved while the pointer was down would move the world point under a stationary pointer —
    // which, with the grow-only re-pin below feeding on the pin it just placed, is a runaway (10x
    // span in ~95 frames, measured). The dragged node may leave the frame meanwhile; the ordinary
    // grow/settle logic takes it back the moment the drag ends.
    //
    // AND FROZEN FOR THE WHOLE OF ANTIGRAVITY MODE (the calibration session's directive 1, `autoFrame`
    // off). Every one of the three things this block does is a camera the app moves by itself: the
    // settle re-aim, the grow-only re-pin, and the ease that carries either one. In the lab all three
    // are wrong — the frame was pinned once at entry (antigravityEntryRef) and the picture is supposed
    // to grow past it, because a push shoving a neighbourhood off-screen is the gesture working and the
    // user pans to follow it. `autoFrame` puts the breathing frame back for the case where a frozen
    // one is worse. Nothing else changes: the ease REF is already null (the entry pin cleared it), so
    // skipping the step below cannot strand one.
    const frameFrozen = !!antigravityRef.current && !antigravityRef.current.view.autoFrame
    if (!dragRef.current.nodeId && !frameFrozen) {
      // THE EXTENT COMES OUT OF THE ASSEMBLY, not a scan of its own: `displayedBBox`'s three branches
      // (kernel buffer / union attrs / band attrs) all answered "the box around what is drawn", which
      // is exactly the set the pass just placed — and it answered it by walking that set a second
      // (and, on a growth step, a third) time. Both paddings are now arithmetic over one extent, in
      // scratch, and a box is only ALLOCATED when it is actually pinned (the renderer holds a pinned
      // box by reference, so a pinned box may never be scratch).
      // A frame that skipped the assembly has nothing to re-aim at: nothing moved, and the aim is
      // idempotent on an unchanged extent.
      const box = extentBoxRef.current
      if (extent && extent.count > 0) {
        writeBBoxFromExtent(extent, SETTLED_BBOX_PADDING, box)
        if (atRest) {
          // The layout's true extent, which is what stock sigma would have computed itself. This is
          // the fit: the ease below is what makes it visible.
          const current = customBBoxRef.current
          const held = bboxTargetRef.current ?? current
          if (!current || !held || !bboxesEqual(held, box)) aimBBox(cloneBBox(box))
        } else {
          // Grow-only: only re-pin when what is drawn has actually outgrown the frame we are
          // heading for (not the intermediate the ease is passing through).
          const aim = bboxTargetRef.current ?? customBBoxRef.current
          if (!aim || !bboxCovers(aim, box)) {
            writeBBoxFromExtent(extent, GROWTH_BBOX_PADDING, box)
            aimBBox(cloneBBox(box))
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
    // A LIVE DISCLOSURE holds the loop open on its own, for the same reason a transition does: the
    // wells are still moving pixels. Normally redundant — the gesture holds alpha warm, so `atRest` is
    // already false — but the two are independent state machines and the park test must not depend on
    // one of them to speak for the other (a well travelling over a kernel that happened to cool would
    // freeze mid-peek, which is precisely the state the park guarantee exists to reach on its own).
    const settled = atRest && !bboxEaseRef.current && bandClean && !disclosure.live

    // THE RENDER DECISION. Normally the frame's one repaint(). The exception — the HIGHLIGHTS-
    // ONLY CHEAP PATH — fires when the highlight flag was this tick's ONLY dirty work: no camera
    // or drag reading consumed, kernel at rest with no transition, no live bbox ease, band
    // presence applied, no fit fired, and nobody owed a full render (`renderOwed` is read HERE,
    // after the bbox section, because applyBBox is one of its two writers — a re-pinned frame
    // moves the matrix and owes the full repaint that follows). Then a full render would refill
    // every buffer to draw an identical picture, where renderHighlightsOnly() repaints just the
    // two 2D overlays: hovering a parked graph costs a flag and one cheap pass, not a resolver
    // sweep. The full render also covers a set flag for free — it ends with the same overlay
    // passes — which is why the flag needs no repaint of its own on the normal path.
    //
    // AND THE THIRD BRANCH (the hot-path diet, T1): PAINT NOTHING. A moving pointer now wakes the
    // loop — it has to, because the frame is where the pick lives — so a pointer swept across a
    // parked graph produces a run of frames whose entire job is "pick, find no change, go back to
    // sleep". Every clause of `highlightsOnly` holds for those frames EXCEPT the flag, and the old
    // shape would have fallen through to a FULL repaint: a complete resolver sweep and three
    // instanced draws to reproduce, pixel for pixel, the picture already on the screen. The world
    // is settled, no reading was consumed, no fit fired, nothing owes a render and the hover
    // machine emitted nothing — so there is provably nothing to draw, and the label set (a pure
    // function of positions, camera and dimensions, none of which moved) cannot have changed
    // either.
    // `!assembled` joins the clause list for one case the others cannot express: a frame that
    // re-resolved the picture over a STILL world because the label set moved (see the assembly gate).
    // It has new labels in the cache and new instance data in the buffers, so "provably nothing to
    // draw" is false by construction — a frame that ran the pass always paints what the pass placed.
    const renderOwed = renderOwedRef.current
    const nothingChanged = settled && !renderOwed && !cameraReading && !dragReading && !firedFit && !assembled
    const highlightsOnly = highlightsDirty && nothingChanged
    let painted = true
    if (nothingChanged && !highlightsDirty) {
      painted = false
    } else if (highlightsOnly) {
      renderHighlightsOnly()
    } else {
      renderOwedRef.current = false
      // DRAW ONLY — this frame's assembly (or, on a still-world frame, an earlier one's) already
      // placed every instance. See paintFrame.
      paintFrame()
    }

    // THE PICK MIRROR ADOPT (P1) — O(1), after the repaint so positions+sizes are this frame's
    // coherent pair. On the paint-nothing / highlights-only branch the cache holds the last full
    // repaint's picture, which is correct: those frames move nothing. The pick at the top of the
    // NEXT frame reads this mirror; a pick landing outside a frame fills on demand. `worldMoved`
    // gates the edge grid exactly as the old step-3.5 fillMirror did.
    if (renderer && pickCacheRef.current) {
      pickCacheRef.current.adoptMirror(
        flexSurfaceRef.current,
        renderer.getNodeCache().positions,
        renderer.getNodeCache().pickSizes,
        renderer.getNodeCount(),
        !atRest || bandApplied,
      )
    }

    // THE LABEL PASS, and the one frame kind that skips it. Its inputs are the flex surface's
    // positions, the live camera, the viewport dimensions and the budget — and on a `nothingChanged`
    // frame (settled world, no camera or drag reading consumed, no fit, nothing owed) not one of
    // them has moved, so the competition would re-rank an identical picture and re-ease a clock that
    // a PARK is about to freeze anyway (parking has always abandoned a mid-flight flex ease — see
    // the park branch below, which repaints only if the final pass changed the set). At the "thicc"
    // fixture that is a 15k-wide `flex.step` bought for nothing on every frame of a pointer sweep
    // across a settled graph. Inputs that change OUTSIDE the frame (the budget, focus, a surface
    // re-aim, a resize) raise `labelInputsDirty`, which forces the pass through anyway; a camera
    // move or any world movement clears `nothingChanged` by itself.
    const labelInputsDirty = labelInputsDirtyRef.current
    labelInputsDirtyRef.current = false
    const labelsChanged = shouldRunLabelPass({ nothingChanged, labelInputsDirty }) ? runLabelPass() : false
    // A changed set changes what the RESOLVER answers per node, so the next assembly owes a re-run
    // even if the world holds perfectly still (a pan of a settled graph is exactly that case).
    if (labelsChanged) labelSetDirtyRef.current = true
    // A frame that took the paint-nothing branch still owes a repaint if the label pass moved the
    // set: "provably nothing to draw" covers the PICTURE (positions, camera, highlights), not the
    // flex competition's own easing clock, which keeps converging for a few frames after the last
    // thing that moved. `repaint()` (not `paintFrame()`) because the labels live in the buffers the
    // assembly fills — the set has to be resolved again before it can be painted.
    if (labelsChanged && !painted) repaint()
    // NON-EMPTY INBOXES veto the park, checked HERE — at the decision, after the repaint — not up
    // with `settled`: a reading can be posted synchronously from inside the render above (the
    // renderer's own `resize` fires from render()'s resize check), and one posted there finds
    // loopRunningRef still true, so its wakeLoop() was a no-op. The next frame consumes it
    // instead of a park stranding it. The highlight flag and a pending owed render veto
    // identically.
    //
    // THE WHEEL INBOX'S VETO HAS ONE PRECONDITION, and it is not local to this line: the only thing
    // that drains it is `stepAntigravity`, which is a no-op while the mode is off. So an entry that
    // outlived the mode would veto the park for the rest of the mount — a full 60Hz frame on a still
    // picture, forever. That is why a mode EXIT clears the inbox (syncAntigravityState, handed the
    // inbox from the swap effect) and the unmount cleanup clears it again.
    if (settled && cameraInboxRef.current.isEmpty() && dragInboxRef.current.isEmpty()
      && wheelInboxRef.current.isEmpty()
      && !highlightsDirtyRef.current && !renderOwedRef.current) {
      // Parked: alpha is below alphaMin and the frame has landed, so nothing will move again until
      // a reheat — or, mid-band, until the camera writes a new targetP and wakes the loop. Drop
      // the rAF registration (zero work while idle; a HELD half-expanded band is exactly as idle
      // as a plateau). The label pass above is the first one this graph has run against its final
      // frame, so it is also the one whose result has to be painted rather than left for a next
      // frame that will never come.
      parkLoop()
      if (labelsChanged && painted) repaint()
    }
  }, [repaint, paintFrame, renderHighlightsOnly, parkLoop, applyBBox, aimBBox, applyBandNow, slotMapFor, runLabelPass, stepTransition, stepAntigravity, fitViewToGraph])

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
  // Every wake source, enumerated (the renderer itself is NOT one — it schedules nothing, which
  // is what retired E3's scheduler/highlight redirects at the cutover):
  //   - the CAMERA INBOX post (our `updated` handler: pan, zoom, every camera-tween tick — the
  //     owned Camera's tween is a registration on the same rAF store)
  //   - the DISPATCHER's highlight-dirty callback (hover enter/leave), a flag + wake resolved by
  //     the frame as either the cheap overlay pass or the ordinary full repaint
  //   - the renderer's `resize` event (labels re-rank against the new viewport, and the resized
  //     GL backing stores owe a full render)
  //   - HOVER (enterEdge/leaveEdge — the frame's repaint draws the highlight, ≤1 frame late)
  //   - the DRAG INBOX post (moveBody), and endDrag's cool-down after a released drag
  //   - the SEED effect (mount and every graph swap) and the layoutParams reheat effect
  //   - the STYLE effect (label competition re-run after a prop repaint)
  //
  //   - a MOVED POINTER (the dispatcher's onPointerMoved). This one arrived with the hot-path
  //     diet and it is load-bearing: the frame is where the pick lives now, so a pointer that
  //     moved has to buy a frame or nothing would resolve. A STATIONARY pointer still buys
  //     nothing (handleMove ignores a repeated position), and the frame it buys paints nothing
  //     and re-parks when the pick finds no change (frame()'s third render branch).
  const wakeLoop = useCallback(() => {
    if (!loopRunningRef.current) startLoop()
  }, [startLoop])

  // `wakeLoop` is stable today, but the drag handlers and the camera subscription are registered
  // once for the renderer's whole life; reaching through a ref keeps them correct even if a future
  // edit destabilizes the callback.
  const wakeLoopRef = useRef(wakeLoop)
  useEffect(() => { wakeLoopRef.current = wakeLoop }, [wakeLoop])

  // VORONOI UNDERLAY (docs/render-voronoi.md). Generators are a pure function of the source
  // graph's community + PageRank data; the painter closure reads everything LIVE through refs
  // (the same discipline as runLabelPass above), so per-frame cost is one projection pass + one
  // screen-space Delaunay. Installation is idempotent and attempted twice: once on toggle changes
  // (this effect may run before the renderer exists — rendererRef is still null then) and once at
  // the end of the construction effect, which always runs after this one.
  const voronoiGenerators = useMemo(() => pickGeneratorIds([...nodesById.values()]), [nodesById])
  const voronoiGeneratorsRef = useRef(voronoiGenerators)
  const installVoronoiPainter = useCallback(() => {
    const renderer = rendererRef.current
    if (!renderer) return
    if (!voronoiEnabled) {
      renderer.setVoronoiPainter(null)
      return
    }
    renderer.setVoronoiPainter((ctx, width, height) => {
      const box = customBBoxRef.current
      if (!box) return
      const affine = viewportAffine({
        bbox: box,
        camera: renderer.getCamera().getState(),
        dimensions: { width, height },
        padding: STAGE_PADDING,
      })
      if (!affine) return
      const props = latestPropsRef.current
      const entities: VoronoiEntity[] = []
      for (const [id, node] of props.nodesById) {
        const attrs = props.attrsById.get(id)
        if (!attrs) continue
        entities.push({
          x: affine.k * attrs.x + affine.tx,
          y: affine.k * (attrs.y * affine.ySign) + affine.ty,
          color: nodeDisplayColor(node, props.getNodeColor),
          generator: voronoiGeneratorsRef.current.has(id),
        })
      }
      paintVoronoi(ctx, entities, { width, height })
    })
  }, [voronoiEnabled])
  useEffect(() => { voronoiGeneratorsRef.current = voronoiGenerators }, [voronoiGenerators])
  useEffect(() => { installVoronoiPainter() }, [installVoronoiPainter])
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
  //   2. CLASSIFY (lib/swapClass.ts). A new world, a regime flip (antigravity mode entered or left),
  //      a drill, a rung morph or an in-place edit — one policy table, because the right answer for
  //      the kernel, the frame and the camera is different for each and no single "is this new?"
  //      boolean can express that.
  //   3. SEED (lib/warmSeed.ts, via the SeedPlan ref). Written HERE, from a layout effect, and
  //      consumed by useForceLayout's build effect later in the same commit — so the kernel for the
  //      incoming graph is built already holding the picture on screen. Everything downstream is
  //      downstream of that: no teleport, no adoption, no eased survivor positions.
  //   4. REBUILD THE BAND AND STAGE THE GHOSTS. bandRef is replaced for the incoming picture (a
  //      plan + channels when bandSpec names one, null otherwise). Then, because a GraphStore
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
    // ENTERING THE MODE — including the mount that lands straight in it (`prevKey` null), which is
    // reachable by leaving the mode for the schema view and coming back: GraphView is keyed on the view
    // mode, so that is a fresh mount whose very first picture is an in-mode one.
    //
    // ABOVE THE EARLY RETURN, and that is the fix rather than an accident of layout. StrictMode
    // re-invokes this effect on the same commit, and a REMOUNT that lands in the mode arrives with
    // `prev.graph === graph` — so the entry flags were never set and the seed effect took its ordinary
    // branch instead: INITIAL_BBOX_PADDING (2x the extent) and no entry zoom, i.e. a remount into the
    // mode opened at a different frame and a different camera from a toggle into it. Both writes are
    // idempotent, which is what makes hoisting them safe on the paths that do continue.
    const enteringAntigravity = !!antigravity && (!prevKey || prevKey.regime !== 'antigravity')
    if (enteringAntigravity) {
      antigravityEntryRef.current = true
      // A fit armed by whatever swap happened before the toggle would otherwise be consumed by the
      // mode's own first settle — the exact camera move directive 1 forbids, arriving late.
      fitPendingRef.current = false
    }
    // `prev.graph === graph` means nothing structural happened and there is nothing to transition
    // between.
    if (prev && prev.graph === graph) return

    // The colour memo's keys are palette colours, and a new picture can bring a new palette. It is
    // bounded either way (pairs x 17) — this is hygiene, not a leak fix, and it is the "cleared per
    // band mount" the memo was specified with, taken at the swap that mounts the band.
    mixCacheRef.current.clear()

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

    // ANTIGRAVITY, re-projected onto the incoming build. This is the SAME layout effect that owns the
    // seed plan, and it has to be: the mode's three dense channels are indexed by the incoming kernel's
    // own lexical slot order, so they can only be published through the plan (whose graph identity is
    // the check that they belong to the kernel they land on) and only from here, before the passive
    // build effect of this commit runs. q itself is id-keyed and simply carries over — a swap does not
    // change what a node is, so a gesture in flight survives the rebuild it caused.
    // The inbox is handed over because THIS is the mode's lifetime seam: it is the only path a mode
    // EXIT can take (the levers effect below bails while the mode is off, and an exit always brings a
    // new graph with it — the in-mode picture is built by a different builder than every ladder one),
    // so it is where a wheel delta posted in the same frame window as the exit has to be dropped. Left
    // behind, it vetoes the frame loop's park forever with no `stepAntigravity` left to drain it.
    const nextAntigravity = syncAntigravityState(
      antigravityRef.current, antigravity ?? null, kernelIds, wheelInboxRef.current,
    )
    antigravityRef.current = nextAntigravity
    // `published` is armed by syncAntigravityState itself now (mode.ts ActiveAntigravity.published):
    // the same call produces the state and the arrays these params carry, so re-stating it here was one
    // more line a second call site could forget.
    const antigravityPlanParams = antigravityParams(nextAntigravity)

    // The first picture of this mount: nothing to inherit from, so the kernel keeps its own cold
    // Halton start and the frame is seeded outright.
    if (!prev) {
      preserveFrameRef.current = false
      // …unless this mount lands straight in the mode, where the entry pin owns the frame and the
      // camera and nothing else may touch either (directives 1 and 3).
      fitPendingRef.current = !enteringAntigravity
      layer.clear()
      bandRef.current = buildBand(incomingIds.length)
      assertModeExclusive(bandRef.current, antigravityRef.current)
      // No positions and no alpha — the cold Halton start, unchanged — but the mode's channels still
      // have to reach the kernel that is about to be built, so the plan exists purely to carry them.
      seedPlanRef.current = {
        input: layoutGraphInput,
        positions: new Map(),
        params: antigravityPlanParams,
      }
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
    // THE DIRECTION OF A REGIME FLIP is the policy table's third input, and the only thing it decides
    // is the fit: entering antigravity mode arms nothing, leaving it arms the fit it always did (see
    // lib/swapClass.ts RegimeDirection).
    const policy = swapPolicy(
      kind,
      kernelIds.length > 0 ? kernelBirths / kernelIds.length : 0,
      regimeDirection(prevKey, pictureKey),
    )

    preserveFrameRef.current = policy.preserveFrame
    // NO FIT EVER FIRES IN-MODE, whatever the class. The regime-entry row above already says so, and
    // every in-mode swap after it is a SPAWN (incremental, armFit false) — but the belt is here because
    // the cost of a future class arming the fit is the camera jumping out from under a gesture, and the
    // rule the session asked for is unconditional: in the lab the camera is the user's.
    if (policy.armFit && !antigravity) fitPendingRef.current = true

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
      params: antigravityPlanParams,
    }

    const { nodes: unionNodeList, exitingIds } = unionNodes(graphData.nodes, outgoing)
    transitionRef.current = null

    // The incoming picture's band replaces the outgoing one's outright — same lifecycle as the
    // transition ref. Its basisMul is sized for whichever flex surface the branch below installs
    // (the plain incoming set on a hard swap, the ghost-carrying union otherwise); band nodes
    // occupy the leading indices of both, and a ghost tail keeps its zeros (no label candidacy).
    // NO GHOSTS IN-MODE (the calibration session's directive 2). A swap that lands INSIDE antigravity
    // mode is a hard cut: no union graph, no KeyedTween sprites, no clock-driven size or colour fade.
    // The band machinery is already suspended in-mode by the isolation contract; this is the other
    // animator — the transition's own EMA clock — and the reason to gate it is that a tween is the app
    // animating on its own initiative, which is exactly what the mode is being asked to stop doing.
    //
    // What that costs: an exit from the union is a VANISH rather than a travel. In practice the mode's
    // swaps barely have exits (disclosure growth is monotone by construction — buildAntigravityGraph's
    // contract — so a spawn is births only), and the one that does is the regime ENTRY, where the
    // ladder-only nodes the frontier does not carry simply disappear. A hard cut is the requested
    // behaviour for both. The EXIT swap is not gated: `antigravity` is null by then, so mode-exit
    // ghosts travel exactly as they always have — that half is ladder land again.
    const hardSwap = kind === 'fresh' || exitingIds.length === 0 || !!antigravity
    const nextBand = buildBand(hardSwap ? incomingIds.length : unionNodeList.length)
    bandRef.current = nextBand
    assertModeExclusive(nextBand, antigravityRef.current)

    if (import.meta.env.DEV) {
      console.debug('[GraphView] swap', {
        kind, births: births.size, exits: exitingIds.length, alpha: policy.alpha,
      })
      if (nextBand) {
        console.debug('[GraphView] band', {
          mounted: true, from: nextBand.geometry.from, to: nextBand.geometry.to, p: nextBand.targetP,
        })
      } else if (prevBand) {
        console.debug('[GraphView] band', {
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
    const union = buildGraphBundle(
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
  }, [graph, graphData, nodesById, attrsById, edgeAttrs, pictureKey, genealogy, birthAnchor, bandSpec, antigravity, layout, layoutGraphInput, layoutParams, darkMode, getNodeSize, getNodeColor, getEdgeColor, getTweenLayer, setFlexSurface, applyBandNow])

  // THE LEVERS, WITHOUT A SWAP. The effect above owns every antigravity build that arrives with a new
  // graph — which is every STRUCTURAL lever (lib/leverSchema.ts: seats per ring, pack depth, pack gap,
  // seat ranking) plus the committed set, because each of those changes what the picture IS. The case
  // it cannot see is the PHYSICS channel: the well shape, the wheel gains, the two picture signals, the
  // field's ring and strength, the gesture surface, and the frame/camera pair — none of which change
  // the node set, so App's graph memo deliberately does not depend on them and there is no swap to
  // hang the rebuild on.
  //
  // Declared after the swap effect, so on a commit that does both this finds `view` already current and
  // is a single ref comparison. The physics takes its levers in the constructor, so this is where a
  // `Disclosure` is replaced (and every committed host re-seeded into the new one — see
  // syncAntigravityState); the field is rebuilt in place, arrays and all, so nothing has to be
  // re-published into the kernel.
  useLayoutEffect(() => {
    const ag = antigravityRef.current
    if (!antigravity || !ag || ag.view === antigravity) return
    antigravityRef.current = syncAntigravityState(ag, antigravity, layout.ids)
    wakeLoop()
  }, [antigravity, layout, wakeLoop])

  // Seed + pin + start, on mount and on every graph change. Declared AFTER useForceLayout, so
  // the kernel for this graph is already built and `layout.ids` already matches it; declared
  // BEFORE the construction effect, so the very first paint shows the kernel's initial layout
  // rather than every node stacked at the origin. It also runs the first label pass, so the paint
  // the style effect is about to trigger already carries the right label set.
  useEffect(() => {
    // `kernelEpoch` is a pure re-run trigger, not a value: an async (wasm) kernel publishes after
    // this effect has already bailed on the null buffer below, and the bump is the only signal that
    // it is now there to seed from. Read explicitly so the dependency is honest.
    void kernelEpoch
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
    // ENTERING ANTIGRAVITY MODE — the one pin the mode ever takes, and the only camera write it makes.
    // It OUTRANKS the preserve/seed decision above (the regime policy preserves the frame, which is
    // right for every other swap and wrong for this one: the frame is about to stop moving forever, so
    // it has to start somewhere the mode chose rather than wherever the ladder left it).
    //
    // SETTLED_BBOX_PADDING, i.e. the entry picture's own extent with no headroom — the margin comes
    // from the entry zoom instead, where it is a lever the user can turn. `seedBBox` is a HARD pin: no
    // ease into the mode (directive 2), and it clears the ease ref, which is what lets the frame's
    // frozen branch skip the ease step without stranding one.
    const entering = antigravityEntryRef.current
    antigravityEntryRef.current = false
    if (entering) {
      const box = displayedBBox(positions, SETTLED_BBOX_PADDING)
      if (box) seedBBox(box)
      // The camera, set (not animated — directive 2). See mode.ts ANTIGRAVITY_DEFAULT_ZOOM for what
      // the number means; the renderer does not exist yet on a mount, so the construction effect
      // finishes the job in that one case.
      //
      // THE WHOLE STATE, NOT JUST THE RATIO — because a ratio-only write leaves the camera's x/y/angle
      // wherever the ladder was panned to, and the frame that was just pinned is centred on the mode's
      // own extent. The two disagree, so the mode opened looking at empty stage as often as not. (0.5,
      // 0.5) is the camera's own neutral centre (render/camera.ts) and 0 the neutral angle: RECENTRE IS
      // THE DEFAULT. Keeping the pan across the toggle is a defensible other answer and would be a
      // lever ("keepPan") — not built, deliberately, until someone asks for it.
      const zoom = antigravityRef.current?.view.zoom
      if (zoom !== undefined) {
        const camera = rendererRef.current?.getCamera()
        if (camera) camera.setState({ x: 0.5, y: 0.5, angle: 0, ratio: zoom })
        else pendingEntryZoomRef.current = zoom
      }
    } else if (!preserveFrame) {
      const box = displayedBBox(positions, INITIAL_BBOX_PADDING)
      if (box) seedBBox(box)
    }
    runLabelPass()
    wakeLoop()
  }, [attrsById, layout, seedBBox, wakeLoop, displayedBBox, runLabelPass, applyBandNow, kernelEpoch])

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
    const wheelInbox = wheelInboxRef.current

    if (import.meta.env.DEV) {
      rendererConstructionCount += 1
      console.debug('[GraphView] new GraphRenderer()', { constructions: rendererConstructionCount })
    }

    // THE ONE STYLING AUTHORITY (E4 session 1), built once per mount. Its deps read the live refs
    // (transition/band/focus channels) at every resolve, so the display pipeline's per-frame node
    // pass and the CPU picking path always agree about what a node looks like.
    const styleResolver: StyleResolver = createStyleResolver({
      lookupNode: (id) => {
        const transition = transitionRef.current
        return transition ? transition.nodesById.get(id) : latestPropsRef.current.nodesById.get(id)
      },
      getNodeDisplayName: (node) => latestPropsRef.current.getNodeDisplayName(node),
      getNodeSize: (node) => latestPropsRef.current.getNodeSize(node),
      getNodeColor: (node) => latestPropsRef.current.getNodeColor(node),
      // COLOUR ownership order (transition first, then band, then the plateau lookup): a newborn
      // arrives in its parent's colour, a ghost leaves in its successor's; each band child fades
      // parent -> own as p rises. Only nodes whose colour is actually in flight are in either map.
      colorOf: (id) => transitionRef.current?.colorById.get(id) ?? bandRef.current?.channels.colorById.get(id),
      // SIZE ownership order: transition tween, then the band channel, then ANTIGRAVITY's channel,
      // then (inside effectiveNodeSize) the plateau answer. A total order over three channels of which
      // only two can ever be live at once — a band and a disclosure are mutually exclusive by the
      // isolation contract (assertModeExclusive), so the band/antigravity positions in this chain are
      // interchangeable and are written in mount order for the reader's sake. Antigravity's own answer
      // is `collideRadius · collideMul`, i.e. the exclusion disk the sim is actually arranging the
      // picture by; a dormant seat lands at 0 and is therefore drawn hidden AND unpickable, through the
      // same TRANSITION_HIDE_BELOW rule a faded-out ghost uses.
      sizeOf: (id) => transitionRef.current?.sizeById.get(id)
        ?? bandRef.current?.channels.sizeById.get(id)
        ?? antigravityRef.current?.sizeById.get(id),
      hasForcedLabel: (id) => labelIdsRef.current.has(id),
      isNewlyExpanded: (id) => latestPropsRef.current.newlyExpandedNodeIds.has(id),
      getFocusedNodeId: () => latestPropsRef.current.focusedNodeId ?? null,
    })
    styleResolverRef.current = styleResolver

    // THE OWNED RENDERER (E5 — the cutover). `new Sigma(...)` became this: the layer stack, the
    // two GL contexts and their three programs, the display pipeline, the two overlay canvases,
    // the owned Camera and the resize/DPR discipline all live in src/render/renderer.ts. Nothing
    // about the construction closes over React state except through refs, so the renderer is
    // still built exactly once per mount and survives every theme flip, restyle and drill.
    //
    // What the settings object used to carry and where each part went: the static feel pins are
    // now read directly by the modules that need them (src/render/settings.ts stays THE seam);
    // `nodeReducer` is gone because the pipeline calls the StyleResolver itself; the three
    // `defaultDraw*` callbacks are the three painters below, unchanged apart from losing the
    // `settings` argument this app never read.
    const renderer = new GraphRenderer(latestPropsRef.current.graph, container, {
      style: styleResolver,
      padding: STAGE_PADDING,
      // Read LIVE at paint time, like the painters' theme colours: it decides the edge-label pass's
      // candidate set (all labelled edges, or just the hovered one — see paintOverlays), so in the
      // ordinary graph view that pass stops touching 43k edges to paint nothing.
      showAllEdgeLabels: () => latestPropsRef.current.alwaysShowEdgeLabels,
      // Theme colours are still resolved AT DRAW TIME from the latest props, which is exactly why
      // a theme flip never has to rebuild the renderer.
      drawEdgeLabel: (context, edgeData, sourceData, targetData) => {
        const latest = latestPropsRef.current
        drawEdgeLabel(
          context,
          edgeData,
          sourceData,
          targetData,
          renderer.getHoveredEdge(),
          latest.alwaysShowEdgeLabels,
          EDGE_LABEL_TEXT_COLOR,
          edgeLabelBackgroundColor(latest.darkMode),
        )
      },
      drawLabel: (context, data) => {
        const isNewlyExpanded = Boolean(data.isNewlyExpanded)
        drawLabel(
          context,
          data,
          isNewlyExpanded ? EXPANDED_TEXT_COLOR : LABEL_TEXT_COLOR,
          isNewlyExpanded
            ? EXPANDED_BACKGROUND_COLOR
            : labelBackgroundColor(latestPropsRef.current.darkMode),
          isNewlyExpanded,
        )
      },
      drawHover: (context, data) => {
        // The overlay hands over a REUSED record (overlay.ts's painter contract: read freely,
        // never retain, never mutate), so the hover's label preference is expressed as a copy.
        // At most one of these per frame — a hovered node is one node.
        const labelData = {
          ...data,
          label: typeof data.hoverLabel === 'string' && data.hoverLabel ? data.hoverLabel : data.label,
        }

        drawNode(context, labelData, Boolean(data.isNewlyExpanded), latestPropsRef.current.highlightGeometry)

        drawLabel(context, labelData, HOVER_TEXT_COLOR, HOVER_BACKGROUND_COLOR, true)
      },
    })
    rendererRef.current = renderer
    // The painter-install effect above runs BEFORE this one on mount, so it saw a null renderer;
    // install now that the renderer exists (idempotent, reads the toggle through the callback).
    installVoronoiPainter()

    // PICKING — CPU math over data we already own, where the fork read one pixel back from a GPU
    // framebuffer. Its getNodeAtPosition (sigma.ts:380) / getEdgeAtPoint (:702) ran getPixelColor
    // -> gl.readPixels (utils/colors.ts:292-309), a SYNCHRONOUS GPU readback that stalls the
    // pipeline, on the hottest input paths there are: every captor event dispatch and the hover
    // pass on every mousemove. Measured 1.05ms inside a single wheel tick, and the visible slice
    // understates it (the stall serializes CPU against GPU). The owned stack never ports the
    // picking programs or their framebuffers at all (plan Part 9, prize 5).
    //
    // Parity contract (verified against the fork; full derivation in lib/cpuPicking.ts):
    //   - node hit = screen distance <= drawn radius (size / sqrt(ratio)); hidden unhittable
    //   - edge hit = distance-to-segment <= max(size / sqrt(ratio), minEdgeThickness 1.7);
    //     hidden endpoint removes the edge
    //   - precedence (node beats edge beats stage) lives in the owned dispatcher, which asks for
    //     a node first (:fp the fork's bindEventHandlers ordering)
    //   - tie-break = last drawn wins (paint order), matching the picking buffer's overdraw
    //   - answers may be one frame stale (the cache below) — the same ≤1-frame contract every
    //     record-and-wake input in this file already lives under; stock had its own version
    //     (the picking buffer held the LAST RENDERED frame, quantized to ~2 CSS px by the
    //     downsized buffer, sigma.ts:169)
    //   - sizes resolve through styleResolver.sizeOf — THE size authority, the same call the
    //     display pipeline's node pass makes — so a mid-band half-dissolved disc or a mid-drill
    //     half-grown newborn picks at exactly the size it is drawn
    //
    // CACHE-SERVE SEMANTICS: a query within PICK_EPSILON_PX of the cached position whose
    // generation is current-or-previous answers from the cache (O(1)); anything else computes
    // on demand — a linear scan over the displayed surface, microseconds at this app's scale —
    // and refills the cache. A `raf.before` hook precomputes at the latest pointer position
    // once per frame while the pointer or the camera is moving, so the steady-state cost of a
    // wheel or hover burst is one scan per FRAME instead of one readback per EVENT.
    const pickSizeOf = (id: string): number => {
      const size = styleResolver.sizeOf(id)
      return size <= TRANSITION_HIDE_BELOW ? 0 : size
    }

    // --- The interaction surface (E3, now over the owned renderer) --------------------------
    // The captors, the dispatcher and the pick cache are constructed HERE rather than inside the
    // renderer, deliberately: the pick cache needs the flex surface, the resolver's sizes and the
    // live graph — app state that has nothing to do with drawing — so pulling them through the
    // façade's constructor would make its signature a funnel for this component's refs
    // (src/render/renderer.ts states the boundary in full).
    const camera = renderer.getCamera()

    // THE CAPTOR PORT — the narrow surface the captors drive the camera through, now handed over
    // ready-made by the renderer (owned Camera + viewTransform behind it). It replaces the E3
    // literal that delegated each method into sigma's own; the maths is the same closed form the
    // label pass and the pick cache project through, so gesture feel is unchanged.
    const port: CaptorPort = renderer.getCaptorPort()

    // THE CPU PICK CACHE — the in-tree computePickAt/cachedPickAt + generation bump, extracted to
    // src/input/pickCache.ts. Same cache/suspend/freshness discipline; the FRAME takes the one
    // pick of the tick through it, and the dispatcher's press/click listeners serve from it.
    //
    // `getFrame` is the renderer's own live frame — the same object `render()` projects through,
    // so a pick can no longer disagree with the picture about where anything is. It is a REUSED
    // record (getViewFrame's contract), which is safe here and only here because PickCache
    // consumes it synchronously inside one computePickAt and never retains it; that also takes
    // three object allocations off every uncached pick.
    const pickCache = new PickCache({
      getSurface: () => flexSurfaceRef.current,
      sizeOf: pickSizeOf,
      getFrame: () => renderer.getViewFrame(),
      getGraph: () => renderer.getGraph(),
    })
    pickCacheRef.current = pickCache

    // Mount OUR MouseCaptor on the renderer's "mouse" layer — the topmost, event-catching div of
    // the layer stack, which is what the fork handed its own captors (sigma.ts:238, :240). Both
    // captors take the SAME element, so the `e.target === container` rules and both captors'
    // coordinate maths are measured against one box.
    const mouseLayer = renderer.getMouseLayer() as unknown as ContainerLike
    const mouseCaptor = new MouseCaptor(mouseLayer, port)
    mouseCaptorRef.current = mouseCaptor
    const touchCaptor = new TouchCaptor(mouseLayer, port)
    const dispatcher = new InteractionDispatcher(mouseCaptor, pickCache, () => {
      highlightsDirtyRef.current = true
      wakeLoopRef.current()
    }, touchCaptor, () => {
      // POINTER MOVED — the frame's wake, and the only one the picking machinery has. The frame
      // owns the pick now (see the dispatcher's header), so a moved pointer has to buy a frame or
      // nothing would ever resolve; a STATIONARY pointer buys nothing, and a frame that finds no
      // hover change paints nothing and parks again (the `pictureUnchanged` branch in frame()).
      wakeLoopRef.current()
    })
    dispatcherRef.current = dispatcher

    // The seed effect ran first and already computed the frame for this graph; pin it now.
    // REQUIRED, not an optimisation: `render()` with no pinned frame draws nothing at all.
    if (customBBoxRef.current) renderer.setViewFrame(customBBoxRef.current)
    // …and the entry camera the seed effect could not apply, for the same reason: on a mount that lands
    // straight in antigravity mode there was no camera yet. Set, not animated (directive 2), and the
    // WHOLE state — the same recentre the seed effect's own site makes, for the same reason.
    if (pendingEntryZoomRef.current !== null) {
      camera.setState({ x: 0.5, y: 0.5, angle: 0, ratio: pendingEntryZoomRef.current })
      pendingEntryZoomRef.current = null
    }

    dispatcher.on('clickNode', ({ node }) => {
      // Swallow the click that trails a drag (see dragRef / lib/dragState.ts).
      if (dragRef.current.moved) return
      // Mid-band, the midpoint law decides what a click means (lib/bandFrame.ts bandClickTarget):
      // a dominant node takes it as itself, a sub-dominant child hands it to its disc, and a
      // mostly-dissolved disc swallows it outright.
      const band = bandRef.current
      const target = band ? bandClickTarget(node, band.plan, band.p) : node
      if (target) latestPropsRef.current.onNodeClick(target)
    })
    // HOVER — record-and-wake, straight onto the renderer's public setters (this is what the E3
    // `hoveredNode` private-field bridge became). The hovered node is what the overlay's hover
    // pass paints (the amber ring + the hover label); the hovered edge is what the edge-label
    // painter reads back through `getHoveredEdge()`.
    //
    // The captor emits mousemove BEFORE the sigmaDefaultPrevented check (:fp mouse.ts:252 vs
    // :255) and the hover machine never consults the flag, so these fire on every mousemove of
    // every drag as well as on plain hover. One frame of latency on a hover highlight is not
    // perceptible; any synchronous work per mousemove is — so the dirty flag + wake (fired by the
    // dispatcher's own onHighlightDirty callback above) is all the paint side ever gets.
    dispatcher.on('enterNode', ({ node }) => { renderer.setHoveredNode(node) })
    dispatcher.on('leaveNode', () => { renderer.setHoveredNode(null) })

    // --- THE WHEEL, in antigravity mode ------------------------------------------------------
    // THE SEAM WAS ALREADY THERE. The dispatcher emits wheelNode/wheelEdge/wheelStage with the same
    // node > edge > stage precedence every other interaction uses, and `preventSigmaDefault()` on the
    // payload writes through to the captor's OWN coords object (cleanMouseCoords returns the very
    // object for a mouse event), which `MouseCaptor.handleWheel` checks BEFORE it touches the camera.
    // So claiming a wheel event for a disclosure is one call, and no captor changes at all.
    //
    // THE WHEEL IS ONE INSTRUMENT IN-MODE. k-zoom is OFF on this path: every in-mode wheel event is
    // claimed, whether or not a disclosure target resolves. A wheel with a target injects force; a
    // wheel with none is INERT — no zoom, no force, visibly nothing. That inertness is the teaching
    // half of the rule. A2 shipped the fall-through instead (no target ⇒ leave it to the captor ⇒
    // the camera zooms), which made the wheel mean two different things a few px apart and taught
    // exactly the wrong lesson about what a wheel is for in here. The one survivor is ctrl/cmd +
    // wheel, the deliberate camera escape hatch (design D7).
    //
    // The decision itself is `wheelDisposition` (lib/antigravity/mode.ts) so the matrix is asserted
    // somewhere; the handler stays O(1) by the house rule — clamp one event into the inbox and wake
    // the loop. It resolves nothing, steps nothing and reads no positions (that is the frame's job,
    // see stepAntigravity).
    const onAntigravityWheel = (node: string | null, payload: SigmaBaseEventPayload): void => {
      // THE LIVE STATE'S OWN VIEW, not the props mirror. `latestPropsRef` is written from an effect, so
      // for one commit it can name a view the physics has not been rebuilt for — and this handler reads
      // `candidateIds` (whose picture the wheel is aimed at) and the physics' clamp in the same breath.
      // `antigravityRef` is written from the swap's LAYOUT effect, i.e. it and the disclosure it points
      // at are always the same generation.
      const ag = antigravityRef.current
      const view = ag?.view ?? null
      const original = payload.event.original as WheelDeltaLike & { ctrlKey?: boolean; metaKey?: boolean }
      const cameraModifier = Boolean(original.ctrlKey || original.metaKey)
      // NOTCHES, from the ORIGINAL event — see input/captorUtils wheelNotches. The captor's own
      // `payload.event.delta` is deltaMode-blind by design (a fork parity pin), which spread the drive
      // one device hands the wells over a factor of ~40 against another's.
      const notches = wheelNotches(original)
      let target: string | null = null
      if (view && !cameraModifier && notches > 0) {
        const accept = (id: string) => view.candidateIds.has(id)
        // 1. THE GESTURE LATCH first (disclosure.gestureHost): a host that received input inside the
        //    last few frames keeps the wheel, whatever is under the pointer now. A ring that is FORMING
        //    grows seats out from under the cursor, so the pick legitimately changes mid-gesture.
        const latched = ag?.disclosure.gestureHost() ?? null
        if (latched !== null && accept(latched)) target = latched
        // 2. A DIRECT HIT, if it is a candidate — and if it is NOT, fall through rather than go inert.
        //    That fall-through is the fix: aiming at a peeking seat (drawn, pickable, not a wheel
        //    target) used to swallow the rest of the gesture silently.
        else if (node !== null && accept(node)) target = node
        // 3. THE NEAREST CANDIDATE within `wheelStageSlop` px. The filter goes INTO the search, not
        //    onto its answer: ring seats are small and the gaps between them are not, so requiring a
        //    hit would make disclosure a marksmanship test — and picking the nearest body and then
        //    rejecting it is the same as having no fallback at all. An EDGE is not a disclosure target
        //    either, so it arrives here too (the frontier's aggregate edges are drawn right between
        //    the very nodes a wheel there is aimed at).
        else {
          target = pickCache.nearestNodeWithin(
            payload.event.x, payload.event.y, view.wheelStageSlop, accept,
          )
        }
      }
      const disposition = wheelDisposition({
        inMode: Boolean(view),
        cameraModifier,
        hasTarget: target !== null,
      })
      if (disposition === 'camera') return               // out of mode, or the escape hatch: unchanged
      payload.preventSigmaDefault()                      // in mode the wheel is ours either way
      if (target === null) return                        // 'inert' — claimed, and deliberately idle
      wheelInbox.post(
        target,
        notches,
        wheelDirection(wheelNotchesSigned(original)),
        // The clamp is the physics' own lever, read live so a lever change takes effect immediately.
        // The fallback is the module's own default, never Infinity: an unclamped post is a fling that
        // commits, which is precisely what the lever exists to prevent.
        ag?.disclosure.tuning.wheelDeltaClamp ?? DISCLOSURE_DEFAULTS.wheelDeltaClamp,
      )
      wakeLoopRef.current()
    }
    dispatcher.on('wheelNode', payload => { onAntigravityWheel(payload.node, payload) })
    dispatcher.on('wheelEdge', payload => { onAntigravityWheel(null, payload) })
    dispatcher.on('wheelStage', payload => { onAntigravityWheel(null, payload) })

    // --- DOUBLE-CLICK, in antigravity mode -----------------------------------------------------
    // Same seam, same shape: `MouseCaptor.handleDoubleClick` emits `doubleClick` and only then checks
    // `sigmaDefaultPrevented` before its 2.2x/200ms camera animation, so the dispatcher's
    // doubleClickNode/Edge/Stage payload is an interceptor for it — no captor edit, no settings
    // toggle to restore on mode exit. In mode the k-zoom is off on the pointer entirely, and unlike
    // the wheel there is no modifier that spares it (the wheel carries the one escape hatch).
    //
    // TOUCH IS OUT OF SCOPE by decree: `doubletap` is relayed through this very same dispatcher
    // event, and `cleanMouseCoords` writes a prevent straight back onto the touch coords the touch
    // captor is about to test — so double-tap would be suppressed as collateral. `original` is the
    // raw event and only a TouchEvent carries `touches`, which is the discriminator.
    const onAntigravityDoubleClick = (payload: SigmaBaseEventPayload): void => {
      const prevent = shouldPreventDoubleClick({
        inMode: Boolean(latestPropsRef.current.antigravity),
        fromTouch: 'touches' in payload.event.original,
      })
      if (prevent) payload.preventSigmaDefault()
    }
    dispatcher.on('doubleClickNode', onAntigravityDoubleClick)
    dispatcher.on('doubleClickEdge', onAntigravityDoubleClick)
    dispatcher.on('doubleClickStage', onAntigravityDoubleClick)

    // The EDGE half of hover does not go through the highlight flag — it never did: the hovered
    // edge is read by the edge-LABEL painter, and the flag's cheap path was written for the node
    // ring. What made it repaint before was simply that the wake produced a frame, and a frame with
    // no flag set took the FULL repaint branch. The frame now has a third branch that paints
    // nothing when nothing changed, and an edge hover is emphatically something — so it says so,
    // through the one ref that means exactly "a full render is owed". Same repaint as before, now
    // stated instead of inferred.
    dispatcher.on('enterEdge', ({ edge }) => {
      renderer.setHoveredEdge(edge)
      renderOwedRef.current = true
      wakeLoopRef.current()
    })
    dispatcher.on('leaveEdge', () => {
      renderer.setHoveredEdge(null)
      renderOwedRef.current = true
      wakeLoopRef.current()
    })

    // THE CAMERA TWEEN is no longer a patch — it IS the owned Camera's `animate()`
    // (src/render/camera.ts): the fork's requestAnimationFrame recursion (core/camera.ts:227/:233)
    // is a registration on the app's single rAF store, so a wheel zoom's easing ticks inside OUR
    // loop, and `isAnimated()` reads the tween flag natively. The load-bearing invariant lives
    // there too, tested: the flag drops BEFORE the final setState, so the last `updated` of any
    // animation arrives at rest — the one reading the publisher's band demotion is allowed to act
    // on (lib/zoomLadder.ts resolveZoomView). Killing the camera (from renderer.kill()) cancels
    // the registration without sneaking a final setState through.
    //
    // The drag machine's deferred click-flag clear (endDrag below) — a zero-duration one-shot on
    // the singleton, and now the only raf key this mount reserves by name.
    const clearMovedId = `${rafKey}:clearmoved`

    // Pan, zoom and the fit animation all land here (Camera.setState emits `updated` whenever the
    // state actually moves — core/camera.ts), ~15 times per wheel gesture, INSIDE wheel/mousemove
    // dispatch. So the handler is record-and-wake and nothing else — O(1), no band math, no
    // publisher call, no label work. Everything downstream (band targetP, App's useZoomGranularity
    // and whatever React render it causes, the label re-rank) happens in the frame's step 1, once
    // per frame from the latest reading. `isAnimated()` is captured AT EVENT TIME because the
    // reading outlives the event: the publisher's resting-only band demotion must judge the flag
    // this reading was taken under, and the owned Camera clears its live flag BEFORE the final
    // setState (fork parity — camera.ts:202-204), so the LAST updated event of any animation
    // arrives with isAnimated() false — the one reading allowed to demote.
    const onCameraUpdated = (state: CameraStateLike) => {
      cameraInbox.post({ ratio: state.ratio, animating: camera.isAnimated() })
      wakeLoopRef.current()
    }
    camera.on('updated', onCameraUpdated)
    // A resize changes the viewport the cull and the centre-distance ranking are measured against,
    // so the woken frame re-runs the label pass against the new dimensions — and it owes a FULL
    // render: the renderer has already re-sized the GL backing stores by the time this fires, and
    // re-sizing a canvas clears it, so the overlay-only path would leave the stage blank.
    const onRendererResize = () => {
      renderOwedRef.current = true
      // The dimensions ARE a label input, and one the frame's world test cannot see.
      labelInputsDirtyRef.current = true
      wakeLoopRef.current()
    }
    renderer.on('resize', onRendererResize)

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
    //
    // AND ONLY WHEN THE CAMERA WAS ACTUALLY THE TARGET. In antigravity mode the wheel and the
    // double-click are both intercepted — the wheel injects force (or is deliberately inert) and the
    // double-click's k-zoom is neutralized — so a disclosure push would otherwise cancel the pending
    // fit of the picture it is pushing INSIDE. The discriminator is the captor's own:
    // `preventSigmaDefault` writes through to the very coords object handed to these listeners
    // (cleanMouseCoords returns it verbatim for a mouse event), and it is exactly the flag
    // `MouseCaptor.handleWheel`/`handleDoubleClick` test before touching the camera — so this decision
    // and the camera's now agree by construction rather than by parallel reasoning.
    //
    // ORDER, verified: the InteractionDispatcher registers its own captor listeners in its constructor
    // (above, where the mode's wheelNode/wheelStage handlers are wired), and these are registered
    // here — later, i.e. after — so the mode's synchronous claim has already landed on the object by
    // the time this reads it.
    const captor = mouseCaptor
    const disarmFit = () => { fitPendingRef.current = false }
    const disarmIfNotClaimed = (coords: { sigmaDefaultPrevented: boolean }) => {
      if (!coords.sigmaDefaultPrevented) disarmFit()
    }
    const disarmOnPan = () => { if (isCameraPan(dragRef.current, captor.isMouseDown)) disarmFit() }
    captor.on('wheel', disarmIfNotClaimed)
    captor.on('doubleClick', disarmIfNotClaimed)
    captor.on('mousemovebody', disarmOnPan)

    // --- Pointer tracking for the picking cache --------------------------------------------
    // THE DISPATCHER OWNS THE POINTER NOW (the hot-path diet, T1). This used to be a second
    // 'mousemove' listener recording into `pointerRef` and arming a `raf.before` precompute hook,
    // alongside the dispatcher's own event-time hover resolution — two records and two picks for
    // one pointer move. The dispatcher's `handleMove` is the single O(1) recorder; `frame()` reads
    // `dispatcher.getPointer()` and takes THE pick of the frame.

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
    dispatcher.on('downNode', ({ node, event }) => { onPressDown(node, event.original) })
    dispatcher.on('downStage', ({ event }) => { onPressDown(null, event.original) })
    dispatcher.on('downEdge', ({ event }) => { onPressDown(null, event.original) })

    dispatcher.on('moveBody', ({ event }) => {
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
      // ANTIGRAVITY'S DRAG POLICY, expressed with the same pan-fall-through. In mode the WHEEL is the
      // gesture that means something, and a press-drag's job is to get around the picture: at
      // dragMode 'pan' (the default) the press ends here WITHOUT preventSigmaDefault, so the captor
      // takes it and pans. 'node' restores ordinary dragging — a pin, exactly as on a plateau — which
      // is worth having because dragging a host is the most direct way to see whether its ring
      // actually tracks it.
      const antigravityView = latestPropsRef.current.antigravity
      if (antigravityView && antigravityView.dragMode === 'pan') {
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

    dispatcher.on('upNode', endDrag)
    dispatcher.on('upStage', endDrag)
    dispatcher.on('upEdge', endDrag)
    // A drag whose mouseup lands in another window never reaches the captor at all. Deliberately
    // NOT mouseleave: leaving the container mid-drag is normal (the captor listens on document for
    // exactly that reason), and ending the drag there would break dragging past the stage edge.
    const onWindowBlur = () => { endDrag() }
    window.addEventListener('blur', onWindowBlur)

    return () => {
      // The in-flight camera tween dies with the camera, inside renderer.kill() below: Camera.kill
      // removes its rAF registration WITHOUT invoking the callback or letting a final t===1 tick
      // through. (The fork's own kill() never cancelled its animation at all — its chain kept
      // ticking a dead camera.)
      camera.removeListener('updated', onCameraUpdated)
      renderer.removeListener('resize', onRendererResize)
      captor.removeListener('wheel', disarmIfNotClaimed)
      captor.removeListener('doubleClick', disarmIfNotClaimed)
      captor.removeListener('mousemovebody', disarmOnPan)
      // The picking machinery is a closure over this dead renderer; a StrictMode re-mount must
      // start with no pointer and no cache aimed at the old instance. The pointer now lives on the
      // dispatcher, which is killed below with the rest of its listeners.
      pickCacheRef.current = null
      dispatcherRef.current = null
      styleResolverRef.current = null
      window.removeEventListener('blur', onWindowBlur)
      raf.cancel(clearMovedId)
      // Drain both inboxes: a StrictMode re-mount reuses the mount-level inbox refs, and a stale
      // reading from the killed renderer's coordinate space must not leak into the next frame.
      // The two flags are mount-level refs for the same reason.
      cameraInbox.take()
      dragInbox.take()
      // The wheel inbox drains the same way and for the same reason: a StrictMode re-mount reuses the
      // mount-level ref, and a delta aimed at a host in the killed renderer's picture must not be
      // injected into the next one's wells.
      wheelInbox.clear()
      highlightsDirtyRef.current = false
      renderOwedRef.current = false
      applyDragMoveRef.current = null
      transitionRef.current = null
      bandRef.current = null
      antigravityRef.current = null
      tweenLayerRef.current?.clear()
      // The dispatcher's captor listeners and the captor's DOM listeners must both die with this
      // mount (a StrictMode re-mount must not double-fire).
      dispatcher.kill()
      mouseCaptor.kill()
      touchCaptor.kill()
      renderer.kill()
      rendererRef.current = null
    }
    // rafKey is a useId value — stable for the component's whole life, listed only to satisfy
    // exhaustive-deps. The effect still runs exactly once per mount.
    // installVoronoiPainter is deliberately not listed: this effect is once-per-mount and the
    // mount-time install happens inside it; toggle changes re-install through their own effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rafKey])

  // THE REACTIVE ZOOM NOTCH — the reactive-pattern spike. The wheel captor was built once (above);
  // its per-notch ratio is now driven from reactive state through the same `setSettings` seam the
  // fork exposed, WITHOUT rebuilding the captor (which would rebuild the renderer and lose the
  // camera). Runs on mount AFTER the construction effect (declared after it), so the very first
  // paint already carries the reactive value. Everything else in MouseSettings stays at the pinned
  // defaults until we lift it the same way.
  useEffect(
    () => {
      mouseCaptorRef.current?.setSettings({
        ...DEFAULT_MOUSE_SETTINGS,
        zoomingRatio: wheelNotch ?? WHEEL_ZOOMING_RATIO,
      })
    },
    [wheelNotch],
  )

  // Style changes are picked up by the next render (the StyleResolver reads the live props ref);
  // a new graph is swapped in through setGraph. Both keep the camera state the user left behind.
  // While a drill is running the graph the renderer should be holding is the UNION, not the
  // incoming graph.
  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer) return

    // The resolver memoizes display name and base colour per node, validated against the GraphNode
    // object — which covers every DATA change but not this one: a new display-column pick, palette
    // or theme hands the SAME node objects a different answer. This effect's dependency list IS
    // those props, so dropping the memo here is exactly as often as it can be wrong.
    styleResolverRef.current?.resetStatics()

    // A parked mid-band hold has its edge colours mixed toward the OLD stage colour; the frame
    // loop is not running to re-read the theme, so a flip re-mixes them here before the repaint.
    // (While the loop runs this is redundant — the next frame does the same thing.)
    const band = bandRef.current
    if (band && band.p >= 0) {
      applyBandEdgeFrame(
        band.edgeAttrs, band.edgeSides, band.edgeBaseColors, band.edgeBaseLabels,
        stageColor(darkMode), band.p, mixCacheRef.current,
      )
    }

    const wanted = transitionRef.current?.graph ?? graph
    if (renderer.getGraph() !== wanted) {
      // setGraph drops a hovered node the new graph cannot honour; the hovered EDGE is dropped
      // unconditionally because the key can survive a swap while meaning a different edge.
      renderer.setHoveredEdge(null)
      dragRef.current = IDLE_DRAG
      dragMappingRef.current = null
      renderer.setGraph(wanted)
    }
    // Either way the picture is repainted from the live graph and the live style channels — the
    // renderer holds no per-graph cache that a swap has to invalidate first. `render()` is the
    // out-of-frame form: it assembles from the ATTRIBUTE OBJECTS (no kernel read is paired with this
    // call) and then draws.
    renderer.render()
    labelSetDirtyRef.current = false
    // Every dependency of this effect is a label input (budget, focus, the newly-expanded set, the
    // styling functions, the graph itself), and none of them is visible in the frame's world test.
    labelInputsDirtyRef.current = true
    // A budget change has to re-run the competition, not just repaint the last answer; the woken
    // frame runs the label pass (and re-parks). While the loop is already running this is a no-op
    // because the frame does it anyway.
    wakeLoop()
  }, [graph, labelBudget, focusedNodeId, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, getNodeDisplayName, getNodeColor, getNodeSize, wakeLoop])

  return <div ref={containerRef} className="graph-canvas" />
}
