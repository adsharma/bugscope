// Characterization tests for buildClusterLevelGraph — the ladder view, which shows ONE whole
// cluster level with no drill filter. Same style as clusters.test.ts: these lock in what the
// builder does TODAY, so a failure here means a refactor changed behavior.
//
// The thing to keep in view while reading: a drill can only ever show one parent's children, so
// the level view is the only thing that can produce an edge between two clusters with DIFFERENT
// parents. Those cross-parent aggregates are asserted explicitly below.

import { describe, it, expect } from 'vitest'
import type { GraphClusterLevel, NormalizedGraphData } from '../types/graph.ts'
import { buildClusterDrillGraph, buildClusterLevelGraph, isExpanderNode, parseClusterNodeId } from './clusters.ts'
import { normalizeGraphData } from './normalize.ts'
import { FIXTURE_EXPANDER_ID, buildClusteredGraphFixture } from '../fixtures/graphFixtures.ts'

function clusteredFixture(): NormalizedGraphData {
  return normalizeGraphData(buildClusteredGraphFixture())
}

function levelsOf(graph: NormalizedGraphData): GraphClusterLevel[] {
  return graph.clusterLevels ?? []
}

/** The fixture's level-0 membership, indexed by node position (expander included). */
function level0Membership(levels: GraphClusterLevel[]): number[] {
  return levels.find(level => level.level === 0)?.membership ?? []
}

describe('buildClusterLevelGraph at the coarsest level', () => {
  it('produces exactly what the root drill produces — the base rung is a no-op', () => {
    const graph = clusteredFixture()
    const levels = levelsOf(graph)

    expect(buildClusterLevelGraph(graph, levels, 1)).toEqual(buildClusterDrillGraph(graph, levels, []))
  })

  it('shows the clusters of the coarsest level, labelled "Cluster"', () => {
    const graph = clusteredFixture()
    const view = buildClusterLevelGraph(graph, levelsOf(graph), 1)

    expect(view.nodes.map(node => node.id)).toEqual(['__cluster__:1:0', '__cluster__:1:1'])
    expect(view.nodes.every(node => node.label === 'Cluster')).toBe(true)
  })
})

describe('buildClusterLevelGraph at a finer level', () => {
  it('shows EVERY cluster at that level, ordered by size descending then cluster id ascending', () => {
    const graph = clusteredFixture()
    const view = buildClusterLevelGraph(graph, levelsOf(graph), 0)

    // Declared sizes are 7, 5, 3, 4, 4, 2 for clusters 0..5; the 4/4 tie breaks on cluster id,
    // which is what puts 3 ahead of 4 and both ahead of the size-3 cluster 2.
    expect(view.nodes.map(node => node.id)).toEqual([
      '__cluster__:0:0',
      '__cluster__:0:1',
      '__cluster__:0:3',
      '__cluster__:0:4',
      '__cluster__:0:2',
      '__cluster__:0:5',
    ])
  })

  it('counts hiddenCount from live eligible members, so the expander never contributes', () => {
    const graph = clusteredFixture()
    const view = buildClusterLevelGraph(graph, levelsOf(graph), 0)

    // Cluster 0 declares size 7 (its membership includes the expander) but has 6 real members.
    expect(view.nodes.map(node => node.hiddenCount)).toEqual([6, 5, 4, 4, 3, 2])
  })

  it('labels non-coarsest cluster nodes "Cluster L{level}" and falls back to "Cluster {id}" on a blank name', () => {
    const graph = clusteredFixture()
    const view = buildClusterLevelGraph(graph, levelsOf(graph), 0)

    expect(view.nodes.every(node => node.label === 'Cluster L0')).toBe(true)
    expect(view.nodes.map(node => node.name)).toEqual([
      'Launch crashes',
      'Notification defects',
      'Platform components',
      'Core maintainers',
      'Cluster 2',
      'Systems veterans',
    ])
  })

  it('aggregates every inter-cluster edge per ordered pair, INCLUDING pairs no drill can show', () => {
    const graph = clusteredFixture()
    const levels = levelsOf(graph)
    const view = buildClusterLevelGraph(graph, levels, 0)

    expect(view.links).toEqual([
      { source: '__cluster__:0:0', target: '__cluster__:0:1', label: '2 edges' },
      { source: '__cluster__:0:1', target: '__cluster__:0:2', label: 'AFFECTS' },
      { source: '__cluster__:0:2', target: '__cluster__:0:3', label: 'DEPENDS_ON' },
      { source: '__cluster__:0:2', target: '__cluster__:0:4', label: 'OWNED_BY' },
      { source: '__cluster__:0:3', target: '__cluster__:0:4', label: 'OWNED_BY' },
      { source: '__cluster__:0:4', target: '__cluster__:0:5', label: 'WORKS_WITH' },
      { source: '__cluster__:0:4', target: '__cluster__:0:0', label: 'REPORTED' },
    ])
  })

  it('really does cross the level-1 parent boundary (the drill-impossible case, asserted on its own)', () => {
    const graph = clusteredFixture()
    const levels = levelsOf(graph)
    const view = buildClusterLevelGraph(graph, levels, 0)
    const parentOf = new Map(
      (levels.find(level => level.level === 0)?.clusters ?? []).map(cluster => [cluster.clusterId, cluster.parentClusterId]),
    )
    const parentAt = (nodeId: string) => parentOf.get(parseClusterNodeId(nodeId)?.clusterId ?? -1)

    const crossing = view.links.filter(link => parentAt(link.source) !== parentAt(link.target))
    expect(crossing.length).toBeGreaterThan(0)
    expect(crossing).toContainEqual(
      { source: '__cluster__:0:2', target: '__cluster__:0:3', label: 'DEPENDS_ON' },
    )
  })

  it('drops every link that touches the expander', () => {
    const graph = clusteredFixture()
    const view = buildClusterLevelGraph(graph, levelsOf(graph), 0)

    expect(view.links.some(link => (
      link.source === FIXTURE_EXPANDER_ID || link.target === FIXTURE_EXPANDER_ID
    ))).toBe(false)
    expect(view.nodes.some(node => node.id === FIXTURE_EXPANDER_ID)).toBe(false)
  })
})

describe('buildClusterLevelGraph at the leaf', () => {
  it('returns every input node, in input order, with every input link', () => {
    const graph = clusteredFixture()
    const view = buildClusterLevelGraph(graph, levelsOf(graph), -1)

    expect(view.nodes.map(node => node.id)).toEqual(graph.nodes.map(node => node.id))
    expect(view.links).toHaveLength(graph.links.length)
  })

  it('stamps each real node with its own level-0 cluster and leaves the expander untouched', () => {
    const graph = clusteredFixture()
    const membership = level0Membership(levelsOf(graph))
    const expanderBefore = graph.nodes.find(node => node.id === FIXTURE_EXPANDER_ID)
    const view = buildClusterLevelGraph(graph, levelsOf(graph), -1)

    view.nodes.forEach((node, index) => {
      if (isExpanderNode(node)) return
      expect(node.community).toBe(membership[index])
      expect(node.colorKey).toBe(`cluster:0:${membership[index]}`)
    })

    const expanderAfter = view.nodes.find(node => node.id === FIXTURE_EXPANDER_ID)
    expect(expanderAfter).toBe(expanderBefore)
    expect(expanderAfter?.colorKey).toBeUndefined()
  })

  it('returns a csr that indexes into the returned node and link arrays', () => {
    const graph = clusteredFixture()
    const view = buildClusterLevelGraph(graph, levelsOf(graph), -1)

    expect(view.csr?.indptr).toHaveLength(view.nodes.length + 1)
    expect(view.csr?.indices).toHaveLength(view.links.length)
  })
})

describe('buildClusterLevelGraph guards and invariants', () => {
  it('returns the input graph BY REFERENCE when there are no cluster levels or the level is missing', () => {
    const graph = clusteredFixture()

    expect(buildClusterLevelGraph(graph, [], 0)).toBe(graph)
    expect(buildClusterLevelGraph(graph, levelsOf(graph), 5)).toBe(graph)
  })

  it('treats any negative level as the leaf view', () => {
    const graph = clusteredFixture()
    const levels = levelsOf(graph)

    expect(buildClusterLevelGraph(graph, levels, -2)).toEqual(buildClusterLevelGraph(graph, levels, -1))
  })

  it('passes clusterLevels and clusterDebug through untouched and never carries Arrow IPC bytes', () => {
    const graph = clusteredFixture()
    const view = buildClusterLevelGraph(graph, levelsOf(graph), 0)

    expect(view.clusterLevels).toBe(graph.clusterLevels)
    expect(view.clusterDebug).toBe(graph.clusterDebug)
    expect(view.csrArrowIpc).toBeUndefined()
  })

  it('mutates nothing it was given: neither the level array order nor the input nodes', () => {
    const graph = clusteredFixture()
    const levels = levelsOf(graph)
    const nodesBefore = structuredClone(graph.nodes)
    const clusterOrderBefore = levels.map(level => level.clusters.map(cluster => cluster.clusterId))

    buildClusterLevelGraph(graph, levels, 1)
    buildClusterLevelGraph(graph, levels, 0)
    buildClusterLevelGraph(graph, levels, -1)

    expect(levels.map(level => level.level)).toEqual([0, 1])
    expect(levels.map(level => level.clusters.map(cluster => cluster.clusterId))).toEqual(clusterOrderBefore)
    expect(graph.nodes).toEqual(nodesBefore)
  })

  it('resolves each level that exists when the hierarchy has a gap, and refuses the missing one', () => {
    const graph = clusteredFixture()
    const levels = levelsOf(graph)
    // Same fixture hierarchy, renumbered so that level 1 does not exist at all.
    const gapped: GraphClusterLevel[] = [
      levels.find(level => level.level === 0)!,
      { ...levels.find(level => level.level === 1)!, level: 2 },
    ]

    expect(buildClusterLevelGraph(graph, gapped, 2).nodes.map(node => node.id))
      .toEqual(['__cluster__:2:0', '__cluster__:2:1'])
    expect(buildClusterLevelGraph(graph, gapped, 0).nodes.map(node => node.label))
      .toEqual(['Cluster L0', 'Cluster L0', 'Cluster L0', 'Cluster L0', 'Cluster L0', 'Cluster L0'])
    expect(buildClusterLevelGraph(graph, gapped, 1)).toBe(graph)
  })
})
