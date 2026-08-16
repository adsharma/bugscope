// Characterization tests: these lock in what clusters.ts does TODAY.
// If one of these fails after a refactor, the refactor changed behavior.

import { describe, it, expect } from 'vitest'
import type { ClusterPathItem, GraphClusterLevel, NormalizedGraphData } from '../types/graph.ts'
import {
  buildClusterDrillGraph,
  buildCommunityClusterLevels,
  clusterBelongsToPath,
  getClusterLevel,
  getClusterNodeId,
  getClusterPathForNode,
  getCoarsestClusterLevel,
  isClusterNode,
  isExpanderNode,
  nodeMatchesClusterPath,
  parseClusterNodeId,
  realNodeIds,
} from './clusters.ts'
import { normalizeGraphData } from './normalize.ts'
import {
  FIXTURE_EXPANDER_ID,
  buildClusteredGraphFixture,
  buildCommunityGraphFixture,
} from '../fixtures/graphFixtures.ts'

function clusteredFixture(): NormalizedGraphData {
  return normalizeGraphData(buildClusteredGraphFixture())
}

function levelsOf(graph: NormalizedGraphData): GraphClusterLevel[] {
  return graph.clusterLevels ?? []
}

const ROOT: ClusterPathItem[] = []
const INTO_L1_C0: ClusterPathItem[] = [{ level: 1, clusterId: 0 }]
const INTO_L1_C1: ClusterPathItem[] = [{ level: 1, clusterId: 1 }]

describe('cluster node id encoding', () => {
  it('formats a cluster node id as __cluster__:{level}:{clusterId}', () => {
    expect(getClusterNodeId(1, 0)).toBe('__cluster__:1:0')
    expect(getClusterNodeId(0, 42)).toBe('__cluster__:0:42')
  })

  it('round-trips through parseClusterNodeId', () => {
    expect(parseClusterNodeId(getClusterNodeId(2, 7))).toEqual({ level: 2, clusterId: 7 })
  })

  it('returns null for anything that is not a well-formed cluster node id', () => {
    expect(parseClusterNodeId('1:0')).toBeNull()
    expect(parseClusterNodeId('__expand__:node:1:0:12')).toBeNull()
    expect(parseClusterNodeId('__cluster__:1')).toBeNull()
    expect(parseClusterNodeId('__cluster__:a:b')).toBeNull()
    expect(parseClusterNodeId('__cluster__:1:2:3')).toBeNull()
    // Negative levels/ids are rejected: the pattern only accepts digits.
    expect(parseClusterNodeId('__cluster__:-1:2')).toBeNull()
  })
})

describe('node kind predicates', () => {
  it('treats a node as an expander from either expansionKind or the __expand__: id prefix', () => {
    expect(isExpanderNode({ id: 'a', name: 'a', label: 'Bug', expansionKind: 'node' })).toBe(true)
    expect(isExpanderNode({ id: '__expand__:node:1:0:12', name: '+7', label: 'More' })).toBe(true)
    expect(isExpanderNode({ id: '1:0', name: 'a', label: 'Bug' })).toBe(false)
  })

  it('treats a node as a cluster only when expansionKind is "cluster"', () => {
    expect(isClusterNode({ id: '__cluster__:1:0', name: 'c', label: 'Cluster', expansionKind: 'cluster' })).toBe(true)
    // The __cluster__: id prefix alone is NOT enough — only expansionKind counts.
    expect(isClusterNode({ id: '__cluster__:1:0', name: 'c', label: 'Cluster' })).toBe(false)
  })

  it('realNodeIds keeps only nodes that are neither expanders nor clusters', () => {
    const graph = clusteredFixture()
    const ids = realNodeIds(graph.nodes)
    expect(ids.size).toBe(24)
    expect(ids.has('1:0')).toBe(true)
    expect(ids.has(FIXTURE_EXPANDER_ID)).toBe(false)
  })
})

describe('cluster level lookup', () => {
  it('getCoarsestClusterLevel picks the highest level number regardless of array order', () => {
    const levels: GraphClusterLevel[] = [
      { level: 0, membership: [], clusters: [] },
      { level: 3, membership: [], clusters: [] },
      { level: 1, membership: [], clusters: [] },
    ]
    expect(getCoarsestClusterLevel(levels)?.level).toBe(3)
  })

  it('getCoarsestClusterLevel returns null when there are no levels', () => {
    expect(getCoarsestClusterLevel([])).toBeNull()
  })

  it('getClusterLevel finds a level by its number and returns null when absent', () => {
    const levels = levelsOf(clusteredFixture())
    expect(getClusterLevel(levels, 1)?.level).toBe(1)
    expect(getClusterLevel(levels, 5)).toBeNull()
  })
})

describe('cluster path matching', () => {
  it('nodeMatchesClusterPath accepts every node when the path is empty', () => {
    const levels = levelsOf(clusteredFixture())
    expect(nodeMatchesClusterPath(levels, 0, [])).toBe(true)
    expect(nodeMatchesClusterPath(levels, 23, [])).toBe(true)
  })

  it('nodeMatchesClusterPath requires the node to match every level in the path', () => {
    const levels = levelsOf(clusteredFixture())
    // Node index 0 lives in level-0 cluster 0, which rolls up to level-1 cluster 0.
    expect(nodeMatchesClusterPath(levels, 0, [{ level: 1, clusterId: 0 }, { level: 0, clusterId: 0 }])).toBe(true)
    expect(nodeMatchesClusterPath(levels, 0, [{ level: 1, clusterId: 0 }, { level: 0, clusterId: 1 }])).toBe(false)
    expect(nodeMatchesClusterPath(levels, 23, [{ level: 1, clusterId: 0 }])).toBe(false)
  })

  it('nodeMatchesClusterPath rejects a path that names a level which does not exist', () => {
    const levels = levelsOf(clusteredFixture())
    expect(nodeMatchesClusterPath(levels, 0, [{ level: 9, clusterId: 0 }])).toBe(false)
  })

  it('clusterBelongsToPath accepts any cluster at the root (empty path)', () => {
    expect(clusterBelongsToPath({ clusterId: 4, label: 'x', size: 2, parentClusterId: 1 }, [])).toBe(true)
    expect(clusterBelongsToPath({ clusterId: 4, label: 'x', size: 2 }, [])).toBe(true)
  })

  it('clusterBelongsToPath compares parentClusterId against the LAST path entry only', () => {
    const cluster = { clusterId: 4, label: 'x', size: 2, parentClusterId: 1 }
    expect(clusterBelongsToPath(cluster, [{ level: 1, clusterId: 1 }])).toBe(true)
    expect(clusterBelongsToPath(cluster, [{ level: 1, clusterId: 0 }])).toBe(false)
    expect(clusterBelongsToPath(cluster, [{ level: 2, clusterId: 0 }, { level: 1, clusterId: 1 }])).toBe(true)
    // A cluster with no parent never belongs under a non-empty path.
    expect(clusterBelongsToPath({ clusterId: 4, label: 'x', size: 2 }, [{ level: 1, clusterId: 1 }])).toBe(false)
  })

  it('getClusterPathForNode returns every level coarsest-first', () => {
    const graph = clusteredFixture()
    expect(getClusterPathForNode(graph, levelsOf(graph), '1:0')).toEqual([
      { level: 1, clusterId: 0 },
      { level: 0, clusterId: 0 },
    ])
    expect(getClusterPathForNode(graph, levelsOf(graph), '3:5')).toEqual([
      { level: 1, clusterId: 1 },
      { level: 0, clusterId: 5 },
    ])
  })

  it('getClusterPathForNode returns an empty path for an unknown node id', () => {
    const graph = clusteredFixture()
    expect(getClusterPathForNode(graph, levelsOf(graph), 'nope')).toEqual([])
  })

  it('getClusterPathForNode does not reorder the clusterLevels array it was given', () => {
    const graph = clusteredFixture()
    const levels = levelsOf(graph)
    getClusterPathForNode(graph, levels, '1:0')
    expect(levels.map(level => level.level)).toEqual([0, 1])
  })
})

describe('buildCommunityClusterLevels', () => {
  it('passes existing clusterLevels straight through, by reference', () => {
    const graph = clusteredFixture()
    expect(buildCommunityClusterLevels(graph)).toBe(graph.clusterLevels)
  })

  it('synthesizes a single level 0 from per-node community ids', () => {
    const graph = normalizeGraphData(buildCommunityGraphFixture())
    const levels = buildCommunityClusterLevels(graph)

    expect(levels).toHaveLength(1)
    expect(levels[0].level).toBe(0)
    expect(levels[0].membership).toHaveLength(graph.nodes.length)
    expect(levels[0].clusters).toHaveLength(6)
    // Sizes count every node with that community, expander nodes included.
    expect(levels[0].clusters.find(cluster => cluster.clusterId === 0)?.size).toBe(7)
    expect(levels[0].clusters.find(cluster => cluster.clusterId === 5)?.size).toBe(2)
  })

  it('labels synthesized clusters "Community {id}"', () => {
    const graph = normalizeGraphData(buildCommunityGraphFixture())
    const levels = buildCommunityClusterLevels(graph)
    expect(levels[0].clusters.find(cluster => cluster.clusterId === 3)?.label).toBe('Community 3')
  })

  it('gives up entirely when even one node is missing a community', () => {
    const graph = normalizeGraphData(buildCommunityGraphFixture())
    delete graph.nodes[7].community
    expect(buildCommunityClusterLevels(graph)).toEqual([])
  })

  it('falls back to communities when clusterLevels is present but empty', () => {
    const graph = normalizeGraphData(buildCommunityGraphFixture())
    graph.clusterLevels = []
    expect(buildCommunityClusterLevels(graph)).toHaveLength(1)
  })
})

describe('buildClusterDrillGraph at the root', () => {
  it('returns the input graph untouched when there are no cluster levels', () => {
    const graph = clusteredFixture()
    expect(buildClusterDrillGraph(graph, [], ROOT)).toBe(graph)
  })

  it('shows exactly the clusters of the coarsest level', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), ROOT)

    expect(drilled.nodes.map(node => node.id)).toEqual(['__cluster__:1:0', '__cluster__:1:1'])
    expect(drilled.nodes.every(node => node.expansionKind === 'cluster')).toBe(true)
  })

  it('orders clusters by size descending, then by cluster id ascending', () => {
    const graph = clusteredFixture()
    // Level-1 cluster 0 has 15 members, cluster 1 has 10; the fixture lists them
    // in the opposite order, so this only passes if the sort really runs.
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), ROOT)
    expect(drilled.nodes.map(node => node.community)).toEqual([0, 1])

    // Level-0 clusters 3 and 4 both have 4 members: the tie breaks on cluster id.
    const tied = buildClusterDrillGraph(graph, levelsOf(graph), INTO_L1_C1)
    expect(tied.nodes.map(node => node.community)).toEqual([3, 4, 5])
  })

  it('labels coarsest-level cluster nodes "Cluster" and names them from the cluster label', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), ROOT)

    expect(drilled.nodes[0].label).toBe('Cluster')
    expect(drilled.nodes[0].name).toBe('Product defects')
    expect(drilled.nodes[0].colorKey).toBe('cluster:1:0')
  })

  it('sets hiddenCount from the live member count, not from the declared cluster size', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), ROOT)

    // Level-1 cluster 0 declares size 15 (its membership includes the expander),
    // but only the 14 real members are counted into hiddenCount.
    expect(drilled.nodes[0].hiddenCount).toBe(14)
    expect(drilled.nodes[1].hiddenCount).toBe(10)
  })

  it('collapses inter-cluster edges per ordered pair, counting direction separately', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), ROOT)

    expect(drilled.links).toEqual([
      { source: '__cluster__:1:0', target: '__cluster__:1:1', label: '2 edges' },
      { source: '__cluster__:1:1', target: '__cluster__:1:0', label: 'REPORTED' },
    ])
  })

  it('returns a csr consistent with the aggregated nodes and links', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), ROOT)

    expect(drilled.csr?.indptr).toEqual([0, 1, 2])
    expect(drilled.csr?.indices).toEqual([1, 0])
    expect(drilled.csr?.edgeIds).toEqual([0, 1])
  })

  it('passes clusterLevels and clusterDebug through untouched', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), ROOT)

    expect(drilled.clusterLevels).toBe(graph.clusterLevels)
    expect(drilled.clusterDebug).toBe(graph.clusterDebug)
    // The aggregated graph never carries Arrow IPC bytes forward.
    expect(drilled.csrArrowIpc).toBeUndefined()
  })
})

describe('buildClusterDrillGraph one level down', () => {
  it('shows only the child clusters of the cluster being drilled into', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), INTO_L1_C0)

    expect(drilled.nodes.map(node => node.id)).toEqual([
      '__cluster__:0:0',
      '__cluster__:0:1',
      '__cluster__:0:2',
    ])
  })

  it('labels non-coarsest cluster nodes "Cluster L{level}"', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), INTO_L1_C0)
    expect(drilled.nodes.every(node => node.label === 'Cluster L0')).toBe(true)
  })

  it('falls back to "Cluster {id}" when the backend label is blank', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), INTO_L1_C0)
    expect(drilled.nodes[2].name).toBe('Cluster 2')
  })

  it('counts only nodes inside the current path into hiddenCount', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), INTO_L1_C0)
    expect(drilled.nodes.map(node => node.hiddenCount)).toEqual([6, 5, 3])
  })

  it('keeps the label of a single inter-cluster edge and collapses the rest to "N edges"', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), INTO_L1_C0)

    expect(drilled.links).toEqual([
      { source: '__cluster__:0:0', target: '__cluster__:0:1', label: '2 edges' },
      { source: '__cluster__:0:1', target: '__cluster__:0:2', label: 'AFFECTS' },
    ])
  })

  it('drops edges that leave the drilled-into subtree', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), INTO_L1_C1)

    expect(drilled.links).toEqual([
      { source: '__cluster__:0:3', target: '__cluster__:0:4', label: 'OWNED_BY' },
      { source: '__cluster__:0:4', target: '__cluster__:0:5', label: 'WORKS_WITH' },
    ])
  })

  it('returns the input graph when the level below the path does not exist', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), [{ level: 3, clusterId: 0 }])
    expect(drilled).toBe(graph)
  })
})

describe('buildClusterDrillGraph at the leaf', () => {
  const leafPath: ClusterPathItem[] = [{ level: 1, clusterId: 0 }, { level: 0, clusterId: 0 }]

  it('returns the real member nodes instead of cluster nodes', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), leafPath)

    expect(drilled.nodes.map(node => node.id)).toEqual([
      '1:0', '1:1', '1:2', '1:3', '1:4', '1:5', FIXTURE_EXPANDER_ID,
    ])
  })

  it('stamps every real leaf node with its level-0 cluster as community and colorKey', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), leafPath)
    const realNodes = drilled.nodes.filter(node => !isExpanderNode(node))

    expect(realNodes.every(node => node.community === 0)).toBe(true)
    expect(realNodes.every(node => node.colorKey === 'cluster:0:0')).toBe(true)
  })

  it('leaves the expander node object exactly as it came in', () => {
    const graph = clusteredFixture()
    const expanderBefore = graph.nodes.find(node => node.id === FIXTURE_EXPANDER_ID)
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), leafPath)
    const expanderAfter = drilled.nodes.find(node => node.id === FIXTURE_EXPANDER_ID)

    expect(expanderAfter).toBe(expanderBefore)
    expect(expanderAfter?.colorKey).toBeUndefined()
    expect(expanderAfter?.community).toBeUndefined()
  })

  it('includes an expander only when it is wired to a node inside the path', () => {
    const graph = clusteredFixture()
    // The fixture's expander hangs off node 1:0, which lives in level-0 cluster 0.
    const otherLeaf = buildClusterDrillGraph(graph, levelsOf(graph), [
      { level: 1, clusterId: 0 },
      { level: 0, clusterId: 2 },
    ])

    expect(otherLeaf.nodes.map(node => node.id)).toEqual(['2:1', '2:2', '2:3'])
    expect(otherLeaf.nodes.some(node => node.id === FIXTURE_EXPANDER_ID)).toBe(false)
  })

  it('keeps only links whose both endpoints stayed visible', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), leafPath)
    const visible = new Set(drilled.nodes.map(node => node.id))

    expect(drilled.links).toHaveLength(6)
    expect(drilled.links.every(link => visible.has(link.source) && visible.has(link.target))).toBe(true)
    expect(drilled.links.some(link => link.target === FIXTURE_EXPANDER_ID && link.label === 'more')).toBe(true)
  })

  it('returns a csr that indexes into the returned node and link arrays', () => {
    const graph = clusteredFixture()
    const drilled = buildClusterDrillGraph(graph, levelsOf(graph), leafPath)

    expect(drilled.csr?.indptr).toHaveLength(drilled.nodes.length + 1)
    expect(drilled.csr?.indices).toHaveLength(drilled.links.length)
    expect(drilled.csr?.indptr).toEqual([0, 2, 3, 4, 5, 6, 6, 6])
    expect(drilled.csr?.indices).toEqual([1, 6, 2, 3, 4, 5])
  })
})
