import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react'
import { IcebugSigmaGraph, Sigma } from '../vendor/sigma-runtime.js'
import type { Extent } from '../vendor/sigma-runtime.js'
import type { GraphNode, NormalizedGraphData } from '../types/graph.ts'
import { isExpanderNode } from '../graph/clusters.ts'
import { graphCsrArrays } from '../graph/csr.ts'
import { drawSigmaEdgeLabel, drawSigmaLabel, drawSigmaNode } from '../graph/draw.ts'
import { useForceLayout } from '../hooks/useForceLayout.ts'
import { bboxCovers, positionsBBox, toForceGraphInput, writePositions } from '../lib/forceSeam.ts'
import { raf } from '../lib/rafLoop.ts'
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

function sigmaLabelBackgroundColor(darkMode: boolean) {
  return darkMode ? 'rgba(248, 250, 252, 0.94)' : 'rgba(255, 255, 255, 0.9)'
}

function sigmaEdgeLabelBackgroundColor(darkMode: boolean) {
  return darkMode ? 'rgba(248, 250, 252, 0.92)' : 'rgba(255, 255, 255, 0.92)'
}

// DEV-only: one line per `new Sigma(...)`, so the browser checklist can prove the
// renderer is constructed exactly once per mount.
let sigmaConstructionCount = 0

export function SigmaGraphView({ graphData, labelNodeIds, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, layoutParams, getNodeDisplayName, getNodeColor, getNodeSize, getEdgeColor, onNodeClick }: SigmaGraphViewProps) {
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

  // One rAF slot per mounted view. rafLoop keys callbacks by id and REPLACES on re-add, so
  // registering repeatedly is idempotent and a settled view costs nothing (the loop cancels
  // its own frame once the last callback leaves).
  const rafKey = useId()

  // The kernel's view of the graph. Same memo key as the sigma graph below, so the kernel and
  // the attribute objects are always rebuilt on the same commit.
  const layoutGraphInput = useMemo(() => toForceGraphInput(graphData), [graphData])
  const layout = useForceLayout({ graphInput: layoutGraphInput, params: layoutParams, seed: FORCE_SEED })

  // Only structural inputs rebuild the graph. `getEdgeColor` is listed because edge
  // styling is still baked into the graph, but the parent memoizes it with no
  // dependencies, so it never actually triggers a rebuild. Edges keep baked attributes
  // on purpose: an edgeReducer would visit edges in CSR order (grouped by source node),
  // which would change the order the edge palette hands out colors in.
  const { graph, nodesById, attrsById } = useMemo(() => {
    const nodesById = new Map<string, GraphNode>()
    // The live mutation targets. IcebugSigmaGraph keeps these very objects
    // (`nodeAttributes = nodes.map(n => n.attributes)`), so mutating one here is what the
    // next refresh reads.
    const attrsById = new Map<string, SigmaNodeAttributes>()
    const nodes = graphData.nodes.map(node => {
      nodesById.set(node.id, node)
      // x/y start at the origin only as a placeholder: the seed effect below writes the
      // kernel's deterministic initial layout into these objects before the renderer is
      // constructed (on mount) or swapped onto this graph (on a graph change), so nothing
      // ever paints the collapsed state.
      const attributes: SigmaNodeAttributes = { x: 0, y: 0, nodeType: node.label }
      attrsById.set(node.id, attributes)
      return { key: node.id, attributes }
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

    return { graph, nodesById, attrsById }
  }, [graphData, getEdgeColor])

  // Every input the renderer reads after construction lives here, so the reducers, the
  // draw callbacks and the event handlers can be registered once and still see current
  // values. (Generalizes the hoveredEdgeRef pattern this component already used.)
  const latestPropsRef = useRef({
    graph,
    nodesById,
    attrsById,
    layout,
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
      attrsById,
      layout,
      labelNodeIds,
      newlyExpandedNodeIds,
      darkMode,
      alwaysShowEdgeLabels,
      getNodeDisplayName,
      getNodeColor,
      getNodeSize,
      onNodeClick,
    }
  }, [graph, nodesById, attrsById, layout, labelNodeIds, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, getNodeDisplayName, getNodeColor, getNodeSize, onNodeClick])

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
    raf.remove(rafKey)
  }, [rafKey])

  // The frame. SHAPE IS LOAD-BEARING: a later phase splices a transition step between the
  // kernel step and the position write, which is why `advanced` is computed up front rather
  // than folded into the park test.
  const frame = useCallback(() => {
    const latest = latestPropsRef.current
    const advanced = latest.layout.tick()

    // --- transition slot ---

    const positions = latest.layout.readPositions()
    if (positions) {
      writePositions(positions, latest.layout.ids, latest.attrsById)
      // Grow-only: only re-pin when the layout has actually outgrown the frame.
      const extent = positionsBBox(positions, SETTLED_BBOX_PADDING)
      const pinned = customBBoxRef.current
      if (!pinned || !bboxCovers(pinned, extent)) applyBBox(positionsBBox(positions, GROWTH_BBOX_PADDING))
    }
    repaint()

    if (!advanced && latest.layout.isSettled()) {
      // Parked: alpha is below alphaMin, so nothing will move again until a reheat. Drop the
      // rAF registration (zero work while idle) and hand the pinned frame its final value —
      // the layout's true extent, which is what stock sigma would have computed itself.
      parkLoop()
      if (positions) applyBBox(positionsBBox(positions, SETTLED_BBOX_PADDING))
      repaint()
    }
  }, [repaint, parkLoop, applyBBox])

  const startLoop = useCallback(() => {
    raf.add(frame, { id: rafKey })
  }, [frame, rafKey])

  // `startLoop` is stable today, but the drag handlers are registered once for the renderer's
  // whole life; reaching through a ref keeps them correct even if a future edit destabilizes it.
  const startLoopRef = useRef(startLoop)
  useEffect(() => { startLoopRef.current = startLoop }, [startLoop])

  // Park synchronously on a graph swap. A layout effect runs before the browser can paint or
  // run another rAF frame, which is what stops a frame from pairing the newly built kernel
  // (dense order for the NEW graph) with the previous graph's attribute objects. The seed
  // effect below re-registers once both sides are consistent again. Also the unmount teardown.
  useLayoutEffect(() => {
    parkLoop()
    return parkLoop
  }, [graph, parkLoop])

  // Seed + pin + start, on mount and on every graph change. Declared AFTER useForceLayout, so
  // the kernel for this graph is already built and `layout.ids` already matches it; declared
  // BEFORE the construction effect, so the very first paint shows the kernel's initial layout
  // rather than every node stacked at the origin.
  useEffect(() => {
    const positions = layout.readPositions()
    if (!positions) return
    writePositions(positions, layout.ids, attrsById)
    applyBBox(positionsBBox(positions, INITIAL_BBOX_PADDING))
    startLoop()
  }, [attrsById, layout, applyBBox, startLoop])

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

    // --- Node dragging -------------------------------------------------------------------
    // The stock sigma v3 pattern (downNode -> moveBody -> upNode/upStage), except the position
    // goes into the kernel as a pin instead of into the graph: `pin` fixes the node's dense
    // slot and reheats alpha, so the rest of the layout flows around the dragged node and the
    // per-frame write-back reproduces the pinned coordinates verbatim (integrate() skips
    // fixed nodes). Expander and cluster nodes are ordinary nodes here.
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
      draggedNodeRef.current = null
      renderer.setGraph(graph)
      return
    }

    renderer.refresh()
  }, [graph, labelNodeIds, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, getNodeDisplayName, getNodeColor, getNodeSize])

  return <div ref={containerRef} className="sigma-canvas" />
}
