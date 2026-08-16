import type {
  GraphData,
  GraphLinkEndpoint,
  NormalizedGraphData,
  NormalizedGraphLink,
} from '../types/graph.ts'
import { buildGraphCsr } from './csr.ts'

export function getEndpointId(endpoint: GraphLinkEndpoint): string {
  return typeof endpoint === 'object' ? String(endpoint.id) : endpoint
}

export function normalizeGraphData(graphData: GraphData): NormalizedGraphData {
  return {
    nodes: graphData.nodes.map(node => ({ ...node })),
    links: graphData.links.map(link => ({
      source: getEndpointId(link.source),
      target: getEndpointId(link.target),
      label: link.label,
    })),
    csr: graphData.csr,
    csrArrowIpc: graphData.csrArrowIpc,
    clusterLevels: graphData.clusterLevels,
    clusterDebug: graphData.clusterDebug,
  }
}

export function expandSchemaSelfLinks(graphData: NormalizedGraphData): NormalizedGraphData {
  const nodes = graphData.nodes.map(node => ({ ...node }))
  const nodeById = new Map(nodes.map(node => [node.id, node]))
  const links: NormalizedGraphLink[] = []

  graphData.links.forEach((link, index) => {
    if (link.source !== link.target) {
      links.push({ ...link })
      return
    }

    const sourceNode = nodeById.get(link.source)
    const duplicateId = `__schema_self_target__:${link.label}:${link.target}:${index}`
    nodes.push({
      ...(sourceNode || {
        id: link.target,
        name: link.target,
        label: 'Node Table',
      }),
      id: duplicateId,
      properties: {},
    })
    links.push({
      ...link,
      target: duplicateId,
    })
  })

  return {
    ...graphData,
    nodes,
    links,
    csr: buildGraphCsr({ ...graphData, nodes, links }),
    csrArrowIpc: undefined,
  }
}
