import type { NormalizedGraphData } from '../types/graph.ts'

export function createInitialLayout(graphData: NormalizedGraphData) {
  const nodeCount = Math.max(1, graphData.nodes.length)
  const degrees: Record<string, number> = {}
  const positions: Record<string, { x: number; y: number }> = {}

  graphData.nodes.forEach(node => {
    degrees[node.id] = 0
  })

  graphData.links.forEach(link => {
    degrees[link.source] = (degrees[link.source] || 0) + 1
    degrees[link.target] = (degrees[link.target] || 0) + 1
  })

  const rankedNodes = [...graphData.nodes].sort((a, b) => (degrees[b.id] || 0) - (degrees[a.id] || 0))
  const radius = Math.max(4, Math.sqrt(nodeCount) * 2.4)

  rankedNodes.forEach((node, index) => {
    const angle = index * Math.PI * (3 - Math.sqrt(5))
    const ring = radius * Math.sqrt((index + 0.5) / nodeCount)
    positions[node.id] = {
      x: Math.cos(angle) * ring,
      y: Math.sin(angle) * ring,
    }
  })

  return { degrees, positions }
}
