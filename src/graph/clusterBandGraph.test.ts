// Characterization tests for buildClusterBandGraph — the band view, which shows TWO adjacent
// whole levels concatenated into one graph so the renderer can crossfade between them. Same style
// as clusterLevelGraph.test.ts: these lock in what the builder does TODAY.
//
// The two invariants worth keeping in view: the coarse half comes FIRST (sigma draws in graph
// order, so the fine children paint on top of their dissolving parents), and each half is exactly
// the corresponding buildClusterLevelGraph — the band builder adds nothing and mixes nothing, in
// particular no cross-level links.

import { describe, it, expect } from 'vitest'
import type { GraphClusterLevel, NormalizedGraphData } from '../types/graph.ts'
import {
  buildClusterBandGraph,
  buildClusterLevelGraph,
  isExpanderNode,
  parseClusterNodeId,
} from './clusters.ts'
import { normalizeGraphData } from './normalize.ts'
import { FIXTURE_EXPANDER_ID, buildClusteredGraphFixture } from '../fixtures/graphFixtures.ts'

function clusteredFixture(): NormalizedGraphData {
  return normalizeGraphData(buildClusteredGraphFixture())
}

function levelsOf(graph: NormalizedGraphData): GraphClusterLevel[] {
  return graph.clusterLevels ?? []
}

/** Which stratum a band node belongs to: its cluster level, or the leaf for a real/expander id. */
function strataOf(nodeId: string): number {
  return parseClusterNodeId(nodeId)?.level ?? -1
}

describe('buildClusterBandGraph node order', () => {
  it('is exactly the coarse level view followed by the fine level view', () => {
    const graph = clusteredFixture()
    const levels = levelsOf(graph)
    const band = buildClusterBandGraph(graph, levels, 1, 0)

    expect(band.nodes.map(node => node.id)).toEqual([
      ...buildClusterLevelGraph(graph, levels, 1).nodes.map(node => node.id),
      ...buildClusterLevelGraph(graph, levels, 0).nodes.map(node => node.id),
    ])
    // …and concretely, for the fixture: the two level-1 clusters, then the six level-0 ones.
    expect(band.nodes.map(node => node.id)).toEqual([
      '__cluster__:1:0',
      '__cluster__:1:1',
      '__cluster__:0:0',
      '__cluster__:0:1',
      '__cluster__:0:3',
      '__cluster__:0:4',
      '__cluster__:0:2',
      '__cluster__:0:5',
    ])
  })

  it('orders links coarse-first too', () => {
    const graph = clusteredFixture()
    const levels = levelsOf(graph)
    const band = buildClusterBandGraph(graph, levels, 1, 0)

    expect(band.links).toEqual([
      ...buildClusterLevelGraph(graph, levels, 1).links,
      ...buildClusterLevelGraph(graph, levels, 0).links,
    ])
  })
})

describe('buildClusterBandGraph edges', () => {
  it('carries both levels aggregate edges, including a cross-parent pair no drill can show', () => {
    const graph = clusteredFixture()
    const band = buildClusterBandGraph(graph, levelsOf(graph), 1, 0)

    // The coarse half's aggregates…
    expect(band.links).toContainEqual(
      { source: '__cluster__:1:0', target: '__cluster__:1:1', label: '2 edges' },
    )
    // …and the fine half's cross-parent aggregate (clusters 2 and 3 have different level-1
    // parents), which only a whole-level view can produce.
    expect(band.links).toContainEqual(
      { source: '__cluster__:0:2', target: '__cluster__:0:3', label: 'DEPENDS_ON' },
    )
  })

  it('never links across the two strata', () => {
    const graph = clusteredFixture()
    const levels = levelsOf(graph)
    for (const [from, to] of [[1, 0], [0, -1]] as const) {
      const band = buildClusterBandGraph(graph, levels, from, to)
      for (const link of band.links) {
        expect(strataOf(link.source)).toBe(strataOf(link.target))
      }
    }
  })
})

describe('buildClusterBandGraph at the leaf band', () => {
  it('includes the expander in the fine half and stamps real nodes with their level-0 cluster', () => {
    const graph = clusteredFixture()
    const levels = levelsOf(graph)
    const band = buildClusterBandGraph(graph, levels, 0, -1)
    const membership = levels.find(level => level.level === 0)?.membership ?? []

    expect(band.nodes.some(node => node.id === FIXTURE_EXPANDER_ID)).toBe(true)

    const fineStart = buildClusterLevelGraph(graph, levels, 0).nodes.length
    band.nodes.slice(fineStart).forEach((node, index) => {
      if (isExpanderNode(node)) return
      expect(node.community).toBe(membership[index])
      expect(node.colorKey).toBe(`cluster:0:${membership[index]}`)
    })
  })
})

describe('buildClusterBandGraph restriction equivalence', () => {
  it('filtered to one stratum, IS that stratum level view (nodes and links alike)', () => {
    const graph = clusteredFixture()
    const levels = levelsOf(graph)
    for (const [from, to] of [[1, 0], [0, -1]] as const) {
      const band = buildClusterBandGraph(graph, levels, from, to)
      for (const level of [from, to]) {
        const view = buildClusterLevelGraph(graph, levels, level)
        expect(band.nodes.filter(node => strataOf(node.id) === (level < 0 ? -1 : level)))
          .toEqual(view.nodes)
        expect(band.links.filter(link => strataOf(link.source) === (level < 0 ? -1 : level)))
          .toEqual(view.links)
      }
    }
  })
})

describe('buildClusterBandGraph guards and invariants', () => {
  it('returns a csr that indexes into the union node and link arrays', () => {
    const graph = clusteredFixture()
    const band = buildClusterBandGraph(graph, levelsOf(graph), 1, 0)

    expect(band.csr?.indptr).toHaveLength(band.nodes.length + 1)
    expect(band.csr?.indices).toHaveLength(band.links.length)
  })

  it('mutates nothing it was given', () => {
    const graph = clusteredFixture()
    const levels = levelsOf(graph)
    const nodesBefore = structuredClone(graph.nodes)
    const linksBefore = structuredClone(graph.links)
    const clusterOrderBefore = levels.map(level => level.clusters.map(cluster => cluster.clusterId))

    buildClusterBandGraph(graph, levels, 1, 0)
    buildClusterBandGraph(graph, levels, 0, -1)

    expect(graph.nodes).toEqual(nodesBefore)
    expect(graph.links).toEqual(linksBefore)
    expect(levels.map(level => level.clusters.map(cluster => cluster.clusterId))).toEqual(clusterOrderBefore)
  })

  it('returns the input graph BY REFERENCE when either level is missing (or there are no levels)', () => {
    const graph = clusteredFixture()
    const levels = levelsOf(graph)

    expect(buildClusterBandGraph(graph, [], 1, 0)).toBe(graph)
    expect(buildClusterBandGraph(graph, levels, 5, 0)).toBe(graph)     // coarse side missing
    expect(buildClusterBandGraph(graph, levels, 1, 7)).toBe(graph)     // fine side missing
  })

  it('passes clusterLevels and clusterDebug through untouched and never carries Arrow IPC bytes', () => {
    const graph = clusteredFixture()
    const band = buildClusterBandGraph(graph, levelsOf(graph), 0, -1)

    expect(band.clusterLevels).toBe(graph.clusterLevels)
    expect(band.clusterDebug).toBe(graph.clusterDebug)
    expect(band.csrArrowIpc).toBeUndefined()
  })
})
