import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react'
import { IcebugSigmaGraph, Sigma } from '../vendor/sigma-runtime.js'
import type { Extent } from '../vendor/sigma-runtime.js'
import type { GraphNode, NormalizedGraphData } from '../types/graph.ts'
import { isExpanderNode } from '../graph/clusters.ts'
import { graphCsrArrays } from '../graph/csr.ts'
import { drawSigmaEdgeLabel, drawSigmaLabel, drawSigmaNode } from '../graph/draw.ts'
import { useForceLayout } from '../hooks/useForceLayout.ts'
import type { BBox } from '../lib/forceSeam.ts'
import { bboxCovers, positionsBBox, toForceGraphInput, writePositions } from '../lib/forceSeam.ts'
import {
  applyTweenFrame,
  bboxSpan,
  fillTweenTargets,
  isTransitionDone,
  reconcileOptsFor,
  seedTargets,
  transitionEndEpsilon,
  unionNodes,
} from '../lib/drillTransition.ts'
import type { OutgoingNode } from '../lib/drillTransition.ts'
import { affineFromProbes, fillFlexPositions, labelFlexParams, sameIdSet } from '../lib/labelFlex.ts'
import { raf } from '../lib/rafLoop.ts'
import { FlexSet } from '../lib/sage/field/altitude/flex.ts'
import { KeyedTweenLayer } from '../lib/sage/field/lod/keyedTween.ts'
import type { TweenTarget } from '../lib/sage/field/lod/keyedTween.ts'
import type { ForceParams } from '../lib/sage/force/core/types.ts'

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

// Deterministic layout: the same graph always lands in the same arrangement (Halton init +
// seeded PCG inside the kernel — no Math.random anywhere in the sim).
const FORCE_SEED = 42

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
// WHY animatedReset IS A FIT HERE. Camera.animatedReset (core/camera.ts) animates to
// {x: 0.5, y: 0.5, ratio: 1, angle: 0} — nothing about the graph, just the camera's home. That
// home IS the framed fit, because of what the custom bbox does to the two maps between world and
// screen: createNormalizationFunction(customBBox) sends the bbox centre to (0.5, 0.5) and divides
// by max(bboxWidth, bboxHeight), so the bbox lands centred inside [0,1]²; matrixFromCamera then
// scales the [0,1]² box to fill min(width, height) − 2·stagePadding at ratio 1, with
// getCorrectionRatio compensating the viewport aspect. So "camera home + custom bbox equal to the
// node extent" is exactly "the graph, centred, filling the stage". The final SETTLED_BBOX_PADDING
// re-pin at settle is what makes the bbox equal the node extent, which is why the fit is taken
// there and nowhere else.
const FIT_DURATION_MS = 400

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

  return { graph, nodesById, attrsById }
}

// The graph identity the RENDERER is currently showing, plus everything a later swap needs to know
// about the picture it is replacing. Held in a ref rather than derived, because the transition has
// to read the outgoing surface DURING the commit that already produced the incoming one.
interface RenderedBundle extends SigmaGraphBundle {
  getNodeSize: (node: GraphNode) => number
}

// A drill in flight. `graph` is on the renderer; `finalGraph` is what replaces it at the end.
interface ActiveTransition {
  graph: IcebugSigmaGraph<SigmaNodeAttributes, SigmaEdgeAttributes>
  nodesById: Map<string, GraphNode>
  attrsById: Map<string, SigmaNodeAttributes>
  /** Per-node display size for this frame — the reducer prefers it over getNodeSize. */
  sizeById: Map<string, number>
  /** Union nodes that the incoming graph does NOT contain: the ghosts travelling out. */
  exitingIds: string[]
  /** Reused TweenTarget objects, refilled from the kernel every frame (the layout is settling). */
  targets: TweenTarget[]
  /** Interleaved displayed positions for the union, for the grow-only bbox pin. */
  scratch: Float32Array
  frames: number
  finalGraph: IcebugSigmaGraph<SigmaNodeAttributes, SigmaEdgeAttributes>
  finalIds: string[]
  finalAttrsById: Map<string, SigmaNodeAttributes>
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

export function SigmaGraphView({ graphData, labelBudget, focusedNodeId, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, layoutParams, getNodeDisplayName, getNodeColor, getNodeSize, getEdgeColor, onNodeClick }: SigmaGraphViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const rendererRef = useRef<Sigma<SigmaNodeAttributes, SigmaEdgeAttributes> | null>(null)
  const hoveredEdgeRef = useRef<string | null>(null)
  // The bbox we want pinned. Held here because it is computed before the renderer exists on
  // mount (the seed effect runs ahead of the construction effect).
  const customBBoxRef = useRef<{ x: Extent; y: Extent } | null>(null)
  const draggedNodeRef = useRef<string | null>(null)
  // Whether the current press actually moved. Sigma's own click-after-drag suppression counts
  // `draggedEvents`, but it increments AFTER the `sigmaDefaultPrevented` early-return
  // (captors/mouse.ts handleMove) — so a drag we intercept never registers there and the
  // trailing click would still fire `clickNode`. We gate the click ourselves instead.
  const dragMovedRef = useRef(false)

  // One rAF slot per mounted view, plus a second for the label-only pass the parked view runs on
  // camera moves. rafLoop keys callbacks by id and REPLACES on re-add, so registering repeatedly
  // is idempotent and a settled view costs nothing (the loop cancels its own frame once the last
  // callback leaves).
  const rafKey = useId()
  const labelRafKey = `${rafKey}:labels`
  // The construction effect runs once (deps `[]`) and must still be able to drop the label rAF slot
  // on unmount. Reaching it through a ref is what keeps `labelRafKey` out of that effect's
  // dependency list, which would otherwise mean rebuilding the renderer.
  const labelRafKeyRef = useRef(labelRafKey)
  // Is the simulation frame loop registered? The label pass exists only for the parked case; while
  // the sim runs it evaluates flex itself, and a second evaluation per frame would be waste.
  const loopRunningRef = useRef(false)

  const transitionRef = useRef<ActiveTransition | null>(null)
  const prevBundleRef = useRef<RenderedBundle | null>(null)
  const flexSurfaceRef = useRef<FlexSurface | null>(null)
  const labelIdsRef = useRef<Set<string>>(new Set())
  // Set on every graph identity change, consumed by that graph's FIRST settle. A drag or a param
  // reheat re-settles without re-arming it, so the camera is never yanked out from under the user.
  const fitPendingRef = useRef(false)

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
  // the attribute objects are always rebuilt on the same commit.
  const layoutGraphInput = useMemo(() => toForceGraphInput(graphData), [graphData])
  const layout = useForceLayout({ graphInput: layoutGraphInput, params: layoutParams, seed: FORCE_SEED })

  // Only structural inputs rebuild the graph. `getEdgeColor` is listed because edge
  // styling is still baked into the graph, but the parent memoizes it with no
  // dependencies, so it never actually triggers a rebuild. Edges keep baked attributes
  // on purpose: an edgeReducer would visit edges in CSR order (grouped by source node),
  // which would change the order the edge palette hands out colors in.
  const { graph, nodesById, attrsById } = useMemo(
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
    }
  }, [graph, nodesById, attrsById, layout, labelBudget, focusedNodeId, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, getNodeDisplayName, getNodeColor, getNodeSize, onNodeClick])

  // Pin (or re-pin) the normalization frame. Before the renderer exists this only records the
  // box; the construction effect applies whatever is recorded.
  const applyBBox = useCallback((bbox: { x: Extent; y: Extent }) => {
    customBBoxRef.current = bbox
    rendererRef.current?.setCustomBBox(bbox)
  }, [])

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

  const parkLoop = useCallback(() => {
    loopRunningRef.current = false
    raf.remove(rafKey)
  }, [rafKey])

  // The bbox of what is actually ON SCREEN. Outside a transition that is the kernel's own
  // interleaved buffer; during one it is the union's displayed positions, ghosts included — a
  // ghost travelling out still has to stay inside the pinned frame or it is drawn off-stage.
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

    // Probe sigma's own conversion rather than re-deriving its matrix chain, and force it to
    // rebuild from the LIVE camera state: without the override it answers from the matrix cached
    // at the last render(), which during a pan is exactly one frame stale.
    const cameraState = renderer.getCamera().getState()
    const affine = affineFromProbes(
      renderer.graphToViewport({ x: 0, y: 0 }, { cameraState }),
      renderer.graphToViewport({ x: 1, y: 0 }, { cameraState }),
      renderer.graphToViewport({ x: 0, y: 1 }, { cameraState }),
    )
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
  }, [getFlexSet])

  // Fit = the camera's own home, because the pinned bbox is the graph's extent by then. See
  // FIT_DURATION_MS above for why animatedReset is a fit and not just a reset.
  const fitViewToGraph = useCallback(() => {
    const renderer = rendererRef.current
    if (!renderer) return
    void renderer.getCamera().animatedReset({ duration: FIT_DURATION_MS })
  }, [])

  // Hand position ownership back to the plain per-frame write and put the real graph on the
  // renderer. Nothing jumps: the union shares the incoming graph's attribute objects, so the
  // coordinates the last transition frame drew are already the incoming graph's coordinates.
  const finishTransition = useCallback(() => {
    const transition = transitionRef.current
    if (!transition) return
    transitionRef.current = null
    getTweenLayer().clear()
    setFlexSurface(transition.finalIds, transition.finalAttrsById, undefined)
    const renderer = rendererRef.current
    if (renderer && renderer.getGraph() !== transition.finalGraph) renderer.setGraph(transition.finalGraph)
  }, [getTweenLayer, setFlexSurface])

  // One transition frame. Returns whether a transition is STILL running afterwards — false both
  // when there was none and when this step was the last one.
  const stepTransition = useCallback((positions: Float32Array): boolean => {
    const transition = transitionRef.current
    if (!transition) return false
    const latest = latestPropsRef.current
    const span = bboxSpan(customBBoxRef.current)
    // Targets are re-read from the kernel EVERY frame: the incoming layout is still settling, so a
    // snapshot taken at the start of the drill would be aiming at coordinates that no longer exist
    // by the time the sprites arrive.
    transition.targets.length = fillTweenTargets(
      transition.targets, latest.layout.ids, positions, latest.nodesById, latest.getNodeSize,
    )
    const result = applyTweenFrame(
      getTweenLayer(),
      transition.targets,
      reconcileOptsFor(span),
      transition.attrsById,
      transition.sizeById,
      transition.exitingIds,
    )
    transition.frames += 1
    if (isTransitionDone(result, transition.frames, transitionEndEpsilon(span))) {
      finishTransition()
      return false
    }
    return true
  }, [getTweenLayer, finishTransition])

  // The frame. SHAPE IS LOAD-BEARING: tick() -> transition -> position write -> repaint.
  // `advanced` is computed up front because the park test has to see whether the KERNEL moved,
  // independently of whether the TRANSITION is still moving pixels.
  const frame = useCallback(() => {
    const latest = latestPropsRef.current
    const advanced = latest.layout.tick()
    const positions = latest.layout.readPositions()

    // --- transition slot ---
    // While a transition owns the picture it owns EVERY displayed position, entering and surviving
    // nodes included (their targets are the kernel's live output, so they still track the layout —
    // they just approach it rather than teleporting onto it). The plain write is the other branch,
    // never both.
    let transitionActive = false
    if (positions) {
      if (transitionRef.current) transitionActive = stepTransition(positions)
      else writePositions(positions, latest.layout.ids, latest.attrsById)
    }

    const extent = displayedBBox(positions, SETTLED_BBOX_PADDING)
    if (extent) {
      // Grow-only: only re-pin when what is drawn has actually outgrown the frame.
      const pinned = customBBoxRef.current
      if (!pinned || !bboxCovers(pinned, extent)) {
        const grown = displayedBBox(positions, GROWTH_BBOX_PADDING)
        if (grown) applyBBox(grown)
      }
    }
    runLabelPass()
    repaint()

    // A live transition holds the loop open even once the kernel has cooled: the sprites are still
    // travelling, and parking here would freeze them mid-flight.
    if (!advanced && latest.layout.isSettled() && !transitionActive) {
      // Parked: alpha is below alphaMin, so nothing will move again until a reheat. Drop the
      // rAF registration (zero work while idle) and hand the pinned frame its final value —
      // the layout's true extent, which is what stock sigma would have computed itself.
      parkLoop()
      const settled = displayedBBox(positions, SETTLED_BBOX_PADDING)
      if (settled) applyBBox(settled)
      if (fitPendingRef.current) {
        fitPendingRef.current = false
        fitViewToGraph()
      }
      runLabelPass()
      repaint()
    }
  }, [repaint, parkLoop, applyBBox, displayedBBox, runLabelPass, stepTransition, fitViewToGraph])

  const startLoop = useCallback(() => {
    loopRunningRef.current = true
    raf.add(frame, { id: rafKey })
  }, [frame, rafKey])

  // THE PARKED-CAMERA GAP: a settled view runs no frames, but panning and zooming still change
  // which nodes are on screen and how far each one is from the centre — the two inputs the
  // competition is made of. So the camera drives a label-only pass: flex, and a repaint only if
  // the winners changed. One-shot and self-removing, and rafLoop keys by id, so a pan that emits
  // a dozen camera updates inside one animation frame still costs exactly one pass, and an idle
  // view with a still camera costs nothing at all (the loop cancels itself when the last callback
  // leaves).
  const labelPass = useCallback(() => {
    raf.remove(labelRafKey)
    if (loopRunningRef.current) return
    if (runLabelPass()) repaint()
  }, [labelRafKey, runLabelPass, repaint])

  const scheduleLabelPass = useCallback(() => {
    if (loopRunningRef.current) return
    raf.add(labelPass, { id: labelRafKey })
  }, [labelPass, labelRafKey])

  // `startLoop` is stable today, but the drag handlers and the camera subscription are registered
  // once for the renderer's whole life; reaching through a ref keeps them correct even if a future
  // edit destabilizes either callback.
  const startLoopRef = useRef(startLoop)
  useEffect(() => { startLoopRef.current = startLoop }, [startLoop])
  const scheduleLabelPassRef = useRef(scheduleLabelPass)
  useEffect(() => { scheduleLabelPassRef.current = scheduleLabelPass }, [scheduleLabelPass])

  // Park synchronously on a graph swap. A layout effect runs before the browser can paint or
  // run another rAF frame, which is what stops a frame from pairing the newly built kernel
  // (dense order for the NEW graph) with the previous graph's attribute objects. The seed
  // effect below re-registers once both sides are consistent again. Also the unmount teardown.
  useLayoutEffect(() => {
    parkLoop()
    return parkLoop
  }, [graph, parkLoop])

  // Where a drill becomes an animation. IcebugSigmaGraph cannot gain or lose nodes, so the swap is
  // staged through a UNION graph — incoming nodes plus the ones on their way out — and the vendored
  // KeyedTweenLayer owns every displayed position until the last ghost is gone. The kernel for the
  // incoming graph is built by useForceLayout's own effect and starts settling immediately; the
  // tween chases its live output rather than a snapshot.
  //
  // Deliberately separate from the park effect above, and deliberately WITHOUT a cleanup: it has to
  // list every value it reads (all of which move in lockstep with `graph` today), and a re-run that
  // finds the graph unchanged must be a complete no-op. Folding it into the park effect would mean
  // any future drift between those values and `graph` parks the loop without anything restarting it.
  useLayoutEffect(() => {
    const prev = prevBundleRef.current
    prevBundleRef.current = { graph, nodesById, attrsById, getNodeSize }
    // StrictMode re-invokes this effect on the same commit; `prev.graph === graph` means nothing
    // structural happened and there is nothing to transition between.
    if (prev && prev.graph === graph) return

    fitPendingRef.current = true
    const layer = getTweenLayer()

    if (!prev) {
      layer.clear()
      setFlexSurface(graphData.nodes.map(node => node.id), attrsById, undefined)
      return
    }

    // The picture on screen RIGHT NOW — the union surface when a drill is already in flight, the
    // previous graph's surface otherwise. That is what makes an interruption safe: the second
    // drill re-seeds from wherever the ghosts and survivors currently are rather than from some
    // resting layout, so no state accumulates across drills.
    const active = transitionRef.current
    const sourceNodes = active ? active.nodesById : prev.nodesById
    const sourceAttrs = active ? active.attrsById : prev.attrsById
    const sourceSizes = active ? active.sizeById : null
    const outgoing: OutgoingNode[] = []
    for (const [id, node] of sourceNodes) {
      const attrs = sourceAttrs.get(id)
      if (!attrs) continue
      const size = sourceSizes?.get(id)
      if (size === 0) continue                    // a ghost that already faded out; do not revive it
      outgoing.push({ node, x: attrs.x, y: attrs.y, size: size ?? prev.getNodeSize(node) })
    }

    const { nodes: unionNodeList, exitingIds } = unionNodes(graphData.nodes, outgoing)
    transitionRef.current = null

    // Nothing is leaving (the LLM cluster-naming path rewrites labels on the same node set), so
    // there is nothing to animate out and no adoption source for anything entering. Hard swap.
    if (exitingIds.length === 0) {
      layer.clear()
      setFlexSurface(graphData.nodes.map(node => node.id), attrsById, undefined)
      return
    }

    const union = buildSigmaGraphBundle(
      { nodes: unionNodeList, links: graphData.links },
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

    // The seed: one reconcile against the outgoing set at its own current position and size. Every
    // sprite is born on its own target, so the ease is a no-op and nothing moves — but from the
    // next frame on those sprites are what entering nodes adopt and what exiting nodes travel from.
    layer.clear()
    layer.reconcile(seedTargets(outgoing), reconcileOptsFor(bboxSpan(customBBoxRef.current)))

    const sizeById = new Map<string, number>()
    for (const item of outgoing) sizeById.set(item.node.id, item.size)

    transitionRef.current = {
      graph: union.graph,
      nodesById: union.nodesById,
      attrsById: union.attrsById,
      sizeById,
      exitingIds,
      targets: [],
      scratch: new Float32Array(unionNodeList.length * 2),
      frames: 0,
      finalGraph: graph,
      finalIds: graphData.nodes.map(node => node.id),
      finalAttrsById: attrsById,
    }

    const basisMul = new Float32Array(unionNodeList.length)
    for (let i = 0; i < unionNodeList.length; i++) basisMul[i] = attrsById.has(unionNodeList[i].id) ? 1 : 0
    setFlexSurface(unionNodeList.map(node => node.id), union.attrsById, basisMul)
  }, [graph, graphData, nodesById, attrsById, getNodeSize, getEdgeColor, getTweenLayer, setFlexSurface])

  // Seed + pin + start, on mount and on every graph change. Declared AFTER useForceLayout, so
  // the kernel for this graph is already built and `layout.ids` already matches it; declared
  // BEFORE the construction effect, so the very first paint shows the kernel's initial layout
  // rather than every node stacked at the origin. It also runs the first label pass, so the paint
  // the style effect is about to trigger already carries the right label set.
  useEffect(() => {
    const positions = layout.readPositions()
    if (!positions) return
    if (transitionRef.current) {
      // A drill is starting, and the incoming nodes' attribute objects still hold the origin
      // placeholder the bundle builder gave them. The style effect below is about to setGraph the
      // union and paint it, so writing raw kernel coordinates here would flash every incoming node
      // at its initial layout position for one frame before the tween pulled it back onto the
      // cluster it came out of. Run the transition's FIRST frame instead: the union's very first
      // paint then already shows children born on their parent and survivors still where they were.
      stepTransition(positions)
    } else {
      writePositions(positions, layout.ids, attrsById)
    }
    const box = displayedBBox(positions, INITIAL_BBOX_PADDING)
    if (box) applyBBox(box)
    runLabelPass()
    startLoop()
  }, [attrsById, layout, applyBBox, startLoop, displayedBBox, runLabelPass, stepTransition])

  // A layoutParams change is folded into the kernel by useForceLayout's own param effect
  // (which runs first) and reheats alpha there. All that is left is to wake the loop so a
  // settled layout visibly re-settles.
  useEffect(() => {
    if (layoutParams) startLoop()
  }, [layoutParams, startLoop])

  // The renderer is built once per mount and killed on unmount. Nothing else recreates
  // it, so the camera survives styling changes, theme flips and cluster drills.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    // Read once, here: `labelRafKey` is derived from a useId and never changes for this mount, so
    // the cleanup can close over the value instead of over the ref (which is what the
    // stale-ref-in-cleanup lint rule is asking for).
    const labelSlot = labelRafKeyRef.current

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
        const transition = transitionRef.current
        // During a transition the union graph is on the renderer, so the lookup has to be the
        // union's (it is a superset of the incoming graph's).
        const graphNode = transition ? transition.nodesById.get(node) : latest.nodesById.get(node)
        const displayName = graphNode ? latest.getNodeDisplayName(graphNode) : ''
        // The tween owns size for as long as it owns position: that is what makes a departing
        // node visibly shrink away and a survivor grow into its new degree-derived size.
        const tweenSize = transition ? transition.sizeById.get(node) : undefined
        const size = tweenSize ?? (graphNode ? latest.getNodeSize(graphNode) : 1)
        const labelled = Boolean(graphNode) && size > 0 && (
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
          color: !graphNode
            ? '#999'
            : isExpanderNode(graphNode)
              ? '#f59e0b'
              : latest.getNodeColor(graphNode),
          label: labelled ? displayName : '',
          hoverLabel: displayName,
          isNewlyExpanded: latest.newlyExpandedNodeIds.has(node),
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
    // The seed effect ran first and already computed the frame for this graph; apply it before
    // anything can paint an auto-rescaled view.
    if (customBBoxRef.current) renderer.setCustomBBox(customBBoxRef.current)

    renderer.on('clickNode', ({ node }) => {
      // Swallow the click that trails a drag (see dragMovedRef).
      if (dragMovedRef.current) return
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

    // Pan, zoom and the fit animation all land here (Camera.setState emits `updated` whenever the
    // state actually moves — core/camera.ts). A resize changes the viewport the cull and the
    // centre-distance ranking are measured against, so it wants the same pass.
    const camera = renderer.getCamera()
    const onCameraUpdated = () => { scheduleLabelPassRef.current() }
    camera.on('updated', onCameraUpdated)
    renderer.on('resize', () => { scheduleLabelPassRef.current() })

    // --- Node dragging -------------------------------------------------------------------
    // The stock sigma v3 pattern (downNode -> moveBody -> upNode/upStage), except the position
    // goes into the kernel as a pin instead of into the graph: `pin` fixes the node's dense
    // slot and reheats alpha, so the rest of the layout flows around the dragged node and the
    // per-frame write-back reproduces the pinned coordinates verbatim (integrate() skips
    // fixed nodes). Expander and cluster nodes are ordinary nodes here. A ghost mid-transition
    // is not in the kernel at all, so `pin` rejects it and the drag never starts.
    renderer.on('downNode', ({ node }) => {
      draggedNodeRef.current = node
      dragMovedRef.current = false
    })

    renderer.on('moveBody', ({ event }) => {
      const node = draggedNodeRef.current
      if (!node) return
      const latest = latestPropsRef.current
      const world = renderer.viewportToGraph(event)
      if (!latest.layout.pin(node, world.x, world.y)) return
      dragMovedRef.current = true
      startLoopRef.current()
      // Suppress the camera pan (the captor bails out on sigmaDefaultPrevented right after
      // emitting mousemovebody) and the browser's own text selection / native drag.
      event.preventSigmaDefault()
      event.original.preventDefault()
      event.original.stopPropagation()
    })

    const endDrag = () => {
      const node = draggedNodeRef.current
      if (!node) return
      draggedNodeRef.current = null
      // A press that never moved pinned nothing, so there is nothing to release — and unpin
      // reheats unconditionally, which would restart the whole simulation on every plain click.
      // dragMovedRef itself stays set until the next downNode: the trailing click fires after
      // mouseup and has to be able to see that this was a drag.
      if (!dragMovedRef.current) return
      latestPropsRef.current.layout.unpin(node)   // reheats
      startLoopRef.current()
    }
    renderer.on('upNode', endDrag)
    renderer.on('upStage', endDrag)

    return () => {
      camera.removeListener('updated', onCameraUpdated)
      raf.remove(labelSlot)
      transitionRef.current = null
      tweenLayerRef.current?.clear()
      renderer.kill()
      rendererRef.current = null
    }
  }, [])

  // Style changes re-run the reducers on the live renderer; a new graph is swapped in
  // through setGraph. Both keep the camera state the user left behind. While a drill is running
  // the graph the renderer should be holding is the UNION, not the incoming graph.
  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer) return

    const wanted = transitionRef.current?.graph ?? graph
    if (renderer.getGraph() !== wanted) {
      hoveredEdgeRef.current = null
      draggedNodeRef.current = null
      renderer.setGraph(wanted)
    } else {
      renderer.refresh()
    }
    // A budget change has to re-run the competition, not just repaint the last answer; while the
    // sim loop is running this is a no-op because the frame does it anyway.
    scheduleLabelPass()
  }, [graph, labelBudget, focusedNodeId, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, getNodeDisplayName, getNodeColor, getNodeSize, scheduleLabelPass])

  return <div ref={containerRef} className="sigma-canvas" />
}
