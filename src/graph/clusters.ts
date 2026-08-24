// Cluster and expander node identity.
//
// The string-ID formats below are CONTRACTS, not implementation details:
//   `__cluster__:{level}:{id}`  built by getClusterNodeId, parsed by parseClusterNodeId
//   `__expand__:`               the expander-node prefix, shared with src-tauri/src/lib.rs
// Both encode/decode sides must agree, and the `__expand__:` prefix is also produced by
// the Rust backend. Never change these strings.

import type {
  ClusterPathItem,
  GraphCluster,
  GraphClusterLevel,
  GraphNode,
  NormalizedGraphData,
  NormalizedGraphLink,
} from '../types/graph.ts'
import { buildGraphCsr } from './csr.ts'
import { getEndpointId } from './normalize.ts'

export const EXPANDER_PREFIX = '__expand__:'

export function isExpanderNode(node: GraphNode) {
  return node.expansionKind === 'node' || node.id.startsWith(EXPANDER_PREFIX)
}

export function isClusterNode(node: GraphNode) {
  return node.expansionKind === 'cluster'
}

export function buildCommunityClusterLevels(graphData: NormalizedGraphData): GraphClusterLevel[] {
  if (graphData.clusterLevels?.length) return graphData.clusterLevels

  const communityIds = graphData.nodes.map(node => node.community)
  if (communityIds.some(id => id === undefined)) return []

  const counts = new Map<number, number>()
  communityIds.forEach(id => {
    if (id !== undefined) counts.set(id, (counts.get(id) || 0) + 1)
  })

  return [{
    level: 0,
    membership: communityIds.map(id => id ?? 0),
    clusters: [...counts.entries()].map(([clusterId, size]) => ({
      clusterId,
      label: `Community ${clusterId}`,
      size,
    })),
  }]
}

export function getClusterNodeId(level: number, clusterId: number) {
  return `__cluster__:${level}:${clusterId}`
}

export function parseClusterNodeId(nodeId: string): { level: number; clusterId: number } | null {
  const match = /^__cluster__:(\d+):(\d+)$/.exec(nodeId)
  if (!match) return null
  return {
    level: Number(match[1]),
    clusterId: Number(match[2]),
  }
}

/**
 * The two halves of an expander id: `__expand__:node:{parentId}:{offset}`, the format Rust's
 * `make_expander_node` builds (src-tauri/src/lib.rs). This is the decode side of that contract, and
 * it lives here with the other id-string parsers rather than next to its consumer (graph/genealogy).
 *
 * `parentId` is itself a `{tableId}:{rowid}` pair, so the id contains four colons, not three: the
 * offset is everything after the LAST one and the parent id is everything between the prefix and
 * it. Returns null for anything that is not an expander id at all.
 */
export function parseExpanderNodeId(nodeId: string): { parentId: string; offset: number } | null {
  const match = /^__expand__:node:(.+):(\d+)$/.exec(nodeId)
  if (!match) return null
  return { parentId: match[1], offset: Number(match[2]) }
}

export function getCoarsestClusterLevel(clusterLevels: GraphClusterLevel[]) {
  return clusterLevels.reduce<GraphClusterLevel | null>((coarsest, level) => (
    !coarsest || level.level > coarsest.level ? level : coarsest
  ), null)
}

export function getClusterLevel(clusterLevels: GraphClusterLevel[], level: number) {
  return clusterLevels.find(item => item.level === level) || null
}

export function nodeMatchesClusterPath(
  clusterLevels: GraphClusterLevel[],
  nodeIndex: number,
  clusterPath: ClusterPathItem[],
) {
  return clusterPath.every(pathItem => (
    getClusterLevel(clusterLevels, pathItem.level)?.membership[nodeIndex] === pathItem.clusterId
  ))
}

export function clusterBelongsToPath(cluster: GraphCluster, clusterPath: ClusterPathItem[]) {
  const parent = clusterPath[clusterPath.length - 1]
  return !parent || cluster.parentClusterId === parent.clusterId
}

export function getClusterPathForNode(
  graphData: NormalizedGraphData,
  clusterLevels: GraphClusterLevel[],
  nodeId: string,
): ClusterPathItem[] {
  const nodeIndex = graphData.nodes.findIndex(node => node.id === nodeId)
  if (nodeIndex < 0) return []

  return [...clusterLevels]
    .sort((a, b) => b.level - a.level)
    .map(level => ({ level: level.level, clusterId: level.membership[nodeIndex] }))
    .filter(item => item.clusterId !== undefined)
}

// The one path with no drill filter at all. A module-level constant so every ladder view
// hands the shared builder the SAME empty array rather than allocating one per call.
const EMPTY_CLUSTER_PATH: ClusterPathItem[] = []

// The whole cluster-view builder, with the level it is showing handed in rather than derived.
// `clusterPath` still restricts which nodes are eligible and which clusters may appear (a drill);
// `currentLevelNumber` says which level's clusters those are, and < 0 means "no clusters at all,
// show the real nodes". buildClusterDrillGraph and buildClusterLevelGraph are the two ways to
// choose that number — the body below is identical for both.
function buildClusterViewGraph(
  graphData: NormalizedGraphData,
  clusterLevels: GraphClusterLevel[],
  clusterPath: ClusterPathItem[],
  currentLevelNumber: number,
): NormalizedGraphData {
  const coarsestLevel = getCoarsestClusterLevel(clusterLevels)
  if (!coarsestLevel) return graphData

  const nodeIndex = new Map(graphData.nodes.map((node, index) => [node.id, index]))
  const eligibleNodeIndexes = new Set<number>()

  graphData.nodes.forEach((node, index) => {
    if (isExpanderNode(node)) return
    if (nodeMatchesClusterPath(clusterLevels, index, clusterPath)) {
      eligibleNodeIndexes.add(index)
    }
  })

  if (currentLevelNumber < 0) {
    const finestLevel = getClusterLevel(clusterLevels, 0)
    const nodes = graphData.nodes.filter((node, index) => {
      if (isExpanderNode(node)) {
        return graphData.links.some(link => (
          (link.source === node.id && eligibleNodeIndexes.has(nodeIndex.get(link.target) ?? -1))
          || (link.target === node.id && eligibleNodeIndexes.has(nodeIndex.get(link.source) ?? -1))
        ))
      }
      return eligibleNodeIndexes.has(index)
    }).map((node, index) => {
      if (isExpanderNode(node)) return node
      const sourceIndex = nodeIndex.get(node.id) ?? index
      const clusterId = finestLevel?.membership[sourceIndex]
      return clusterId === undefined
        ? node
        : { ...node, community: clusterId, colorKey: `cluster:0:${clusterId}` }
    })
    const visibleNodeIds = new Set(nodes.map(node => node.id))
    const links = graphData.links.filter(link => (
      visibleNodeIds.has(link.source) && visibleNodeIds.has(link.target)
    ))

    return {
      nodes,
      links,
      csr: buildGraphCsr({ nodes, links }),
      clusterLevels: graphData.clusterLevels,
      clusterDebug: graphData.clusterDebug,
    }
  }

  const currentLevel = getClusterLevel(clusterLevels, currentLevelNumber)
  if (!currentLevel) return graphData

  const clusterCounts = new Map<number, number>()
  eligibleNodeIndexes.forEach(index => {
    const clusterId = currentLevel.membership[index]
    clusterCounts.set(clusterId, (clusterCounts.get(clusterId) || 0) + 1)
  })

  const nodes: GraphNode[] = currentLevel.clusters
    .filter(cluster => clusterCounts.has(cluster.clusterId))
    .filter(cluster => clusterBelongsToPath(cluster, clusterPath))
    .sort((a, b) => b.size - a.size || a.clusterId - b.clusterId)
    .map(cluster => ({
      id: getClusterNodeId(currentLevel.level, cluster.clusterId),
      name: cluster.label || `Cluster ${cluster.clusterId}`,
      label: currentLevel.level === coarsestLevel.level ? 'Cluster' : `Cluster L${currentLevel.level}`,
      community: cluster.clusterId,
      colorKey: `cluster:${currentLevel.level}:${cluster.clusterId}`,
      expansionKind: 'cluster',
      hiddenCount: clusterCounts.get(cluster.clusterId) ?? cluster.size,
    }))
  const visibleClusterIds = new Set(nodes.map(node => node.community).filter(id => id !== undefined))
  const visibleNodeIds = new Set(nodes.map(node => node.id))
  const edgeCounts = new Map<string, { source: string; target: string; labels: Map<string, number>; count: number }>()

  graphData.links.forEach(link => {
    const sourceIndex = nodeIndex.get(link.source)
    const targetIndex = nodeIndex.get(link.target)
    if (sourceIndex === undefined || targetIndex === undefined) return
    if (!eligibleNodeIndexes.has(sourceIndex) || !eligibleNodeIndexes.has(targetIndex)) return

    const sourceCluster = currentLevel.membership[sourceIndex]
    const targetCluster = currentLevel.membership[targetIndex]
    if (sourceCluster === targetCluster) return
    if (!visibleClusterIds.has(sourceCluster) || !visibleClusterIds.has(targetCluster)) return

    const source = getClusterNodeId(currentLevel.level, sourceCluster)
    const target = getClusterNodeId(currentLevel.level, targetCluster)
    if (!visibleNodeIds.has(source) || !visibleNodeIds.has(target)) return

    const key = `${source}\t${target}`
    const record = edgeCounts.get(key) || { source, target, labels: new Map<string, number>(), count: 0 }
    record.count += 1
    record.labels.set(link.label, (record.labels.get(link.label) || 0) + 1)
    edgeCounts.set(key, record)
  })

  const links = [...edgeCounts.values()].map(record => ({
    source: record.source,
    target: record.target,
    label: record.count === 1 ? [...record.labels.keys()][0] || 'edge' : `${record.count} edges`,
  }))

  return {
    nodes,
    links,
    csr: buildGraphCsr({ nodes, links }),
    clusterLevels: graphData.clusterLevels,
    clusterDebug: graphData.clusterDebug,
  }
}

/**
 * The drill view: the clusters one level below whatever the path already names, restricted to the
 * children of the cluster being drilled into. An empty path shows the coarsest level; a path that
 * reaches past level 0 shows the real member nodes.
 */
export function buildClusterDrillGraph(
  graphData: NormalizedGraphData,
  clusterLevels: GraphClusterLevel[],
  clusterPath: ClusterPathItem[],
): NormalizedGraphData {
  const coarsestLevel = getCoarsestClusterLevel(clusterLevels)
  if (!coarsestLevel) return graphData

  const parent = clusterPath[clusterPath.length - 1]
  const currentLevelNumber = parent ? parent.level - 1 : coarsestLevel.level
  return buildClusterViewGraph(graphData, clusterLevels, clusterPath, currentLevelNumber)
}

/**
 * Options for the ladder view's PINNED-NODE feature (the Nature Sci Rep 2024
 * Voronoi visualization, docs/render-voronoi.md): the top-PageRank real nodes
 * stay on screen at every altitude, colour-coded by their community, instead
 * of hiding inside cluster discs until the leaf rung. Opt-in and inert without
 * `pageRank` data, so every existing caller and fixture is unchanged by
 * default.
 */
export interface ClusterLevelOptions {
  /** How many top-PageRank nodes to pin. 0 / undefined disables the feature. */
  pinnedNodeCount?: number
}

/**
 * The pinned-node half of a level view: the real nodes with the best PageRank
 * rank values, stamped with their community at `level` so they take the same
 * palette colour as their parent disc, plus (a) the original links between
 * pinned nodes and (b) one membership link per pinned node to its parent disc,
 * which is what keeps them placed in the force layout instead of drifting
 * free. Nodes without PageRank data or without a community at this level are
 * skipped silently.
 */
function buildPinnedNodes(
  graphData: NormalizedGraphData,
  clusterLevels: GraphClusterLevel[],
  level: number,
  levelView: NormalizedGraphData,
  options: ClusterLevelOptions,
): { nodes: GraphNode[]; links: NormalizedGraphLink[] } {
  const count = options.pinnedNodeCount ?? 0
  if (count <= 0 || level < 0) return { nodes: [], links: [] }
  const currentLevel = getClusterLevel(clusterLevels, level)
  if (!currentLevel) return { nodes: [], links: [] }

  const ranked = graphData.nodes
    .map((node, index) => ({ node, index }))
    .filter(({ node }) => !isExpanderNode(node) && node.pageRank !== undefined)
    .sort((a, b) => (a.node.pageRank ?? 0) - (b.node.pageRank ?? 0))
    .slice(0, count)
  if (ranked.length === 0) return { nodes: [], links: [] }

  const visibleIds = new Set(levelView.nodes.map(node => node.id))
  const nodes: GraphNode[] = []
  for (const { node, index } of ranked) {
    const community = currentLevel.membership[index]
    // A member of no visible community at this level has no colour and no
    // parent disc to hang from; skip rather than render an orphan.
    if (community === undefined || !visibleIds.has(getClusterNodeId(level, community))) continue
    nodes.push({
      ...node,
      community,
      colorKey: `cluster:${level}:${community}`,
    })
  }
  const keptIds = new Set(nodes.map(node => node.id))

  const links: NormalizedGraphLink[] = []
  graphData.links.forEach(link => {
    const source = getEndpointId(link.source)
    const target = getEndpointId(link.target)
    if (keptIds.has(source) && keptIds.has(target) && source !== target) {
      links.push({ source, target, label: link.label })
    }
  })
  // Membership ties: one link per pinned node to its parent disc.
  for (const node of nodes) {
    if (node.community === undefined) continue
    const parent = getClusterNodeId(level, node.community)
    links.push({ source: node.id, target: parent, label: '' })
  }
  return { nodes, links }
}

/**
 * The ladder view: ONE whole level, with no drill filter at all — every cluster at `level`, and
 * every inter-cluster edge aggregated per ordered pair, INCLUDING pairs whose parents differ
 * (which no drill view can ever show, because a drill only ever displays one parent's children).
 * `level < 0` is the leaf view: the real nodes, stamped with their level-0 cluster.
 *
 * With `options.pinnedNodeCount > 0`, the top-PageRank real nodes ride along at every altitude,
 * colour-coded by their community (see buildPinnedNodes). Bands do NOT carry pins — they are
 * transitional crossfades built from the raw two-level union, where a duplicate id would break
 * the union contract.
 *
 * At the coarsest level this returns exactly what `buildClusterDrillGraph(graphData, levels, [])`
 * returns — the root drill IS the coarsest whole level. That equivalence is what lets the zoom
 * ladder's base rung stay a no-op: App keeps calling the drill builder there and nothing changes.
 */
export function buildClusterLevelGraph(
  graphData: NormalizedGraphData,
  clusterLevels: GraphClusterLevel[],
  level: number,
  options: ClusterLevelOptions = {},
): NormalizedGraphData {
  const levelView = buildClusterViewGraph(graphData, clusterLevels, EMPTY_CLUSTER_PATH, level)
  const pins = buildPinnedNodes(graphData, clusterLevels, level, levelView, options)
  if (pins.nodes.length === 0) return levelView
  const nodes = [...levelView.nodes, ...pins.nodes]
  const links = [...levelView.links, ...pins.links]
  return {
    nodes,
    links,
    csr: buildGraphCsr({ nodes, links }),
    clusterLevels: graphData.clusterLevels,
    clusterDebug: graphData.clusterDebug,
  }
}

/**
 * The band view: TWO adjacent whole levels in one graph, for the continuous zoom crossfade.
 * `fromLevel` is the coarser side, `toLevel` the finer (or < 0 for the leaf), and the union is
 * exactly the concatenation of the two level views — every cluster of `fromLevel`, then every
 * node of `toLevel`, links likewise. Nothing here mixes the strata: there are no cross-level
 * links, and each half is byte-for-byte what buildClusterLevelGraph would return for it (the
 * renderer's presence channel is what fades one into the other; this builder only supplies both).
 *
 * ORDER IS LOAD-BEARING: sigma draws nodes in graph order, so putting the coarse half FIRST is
 * what paints the fine children on top of their half-dissolved parent discs rather than under
 * them. Tests pin this.
 *
 * If EITHER level is missing from the hierarchy there is no band to show; the input graph comes
 * back by reference, same as the level builder's own missing-level guard.
 */
export function buildClusterBandGraph(
  graphData: NormalizedGraphData,
  clusterLevels: GraphClusterLevel[],
  fromLevel: number,
  toLevel: number,
): NormalizedGraphData {
  const coarse = buildClusterViewGraph(graphData, clusterLevels, EMPTY_CLUSTER_PATH, fromLevel)
  const fine = buildClusterViewGraph(graphData, clusterLevels, EMPTY_CLUSTER_PATH, toLevel)
  if (coarse === graphData || fine === graphData) return graphData

  const nodes = [...coarse.nodes, ...fine.nodes]
  const links = [...coarse.links, ...fine.links]
  return {
    nodes,
    links,
    csr: buildGraphCsr({ nodes, links }),
    clusterLevels: graphData.clusterLevels,
    clusterDebug: graphData.clusterDebug,
  }
}

export function realNodeIds(nodes: GraphNode[]): Set<string> {
  return new Set(nodes.filter(node => !isExpanderNode(node) && !isClusterNode(node)).map(node => node.id))
}
