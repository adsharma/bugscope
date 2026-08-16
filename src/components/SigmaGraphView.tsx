import { useEffect, useMemo, useRef } from 'react'
import { IcebugSigmaGraph, Sigma } from '../vendor/sigma-runtime.js'
import type { GraphNode, NormalizedGraphData } from '../types/graph.ts'
import { isExpanderNode } from '../graph/clusters.ts'
import { graphCsrArrays } from '../graph/csr.ts'
import { drawSigmaEdgeLabel, drawSigmaLabel, drawSigmaNode } from '../graph/draw.ts'
import { createInitialLayout } from '../graph/initialLayout.ts'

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

export function SigmaGraphView({ graphData, labelNodeIds, newlyExpandedNodeIds, darkMode, alwaysShowEdgeLabels, getNodeDisplayName, getNodeColor, getNodeSize, getEdgeColor, onNodeClick }: SigmaGraphViewProps) {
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
