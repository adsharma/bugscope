// Characterization tests: these lock in what initialLayout.ts does TODAY.

import { describe, it, expect } from 'vitest'
import type { NormalizedGraphData } from '../types/graph.ts'
import { createInitialLayout } from './initialLayout.ts'
import { normalizeGraphData } from './normalize.ts'
import { buildClusteredGraphFixture } from '../fixtures/graphFixtures.ts'

/** A star: `hub` is the only node with degree above 1. */
function starGraph(): NormalizedGraphData {
  return {
    nodes: [
      { id: 'leaf-a', name: 'leaf-a', label: 'N' },
      { id: 'hub', name: 'hub', label: 'N' },
      { id: 'leaf-b', name: 'leaf-b', label: 'N' },
      { id: 'leaf-c', name: 'leaf-c', label: 'N' },
      { id: 'island', name: 'island', label: 'N' },
    ],
    links: [
      { source: 'hub', target: 'leaf-a', label: 'e' },
      { source: 'hub', target: 'leaf-b', label: 'e' },
      { source: 'hub', target: 'leaf-c', label: 'e' },
    ],
  }
}

function distanceFromOrigin(position: { x: number; y: number }) {
  return Math.hypot(position.x, position.y)
}

describe('createInitialLayout', () => {
  it('is deterministic: the same graph always lays out identically', () => {
    const graph = normalizeGraphData(buildClusteredGraphFixture())

    expect(createInitialLayout(graph)).toEqual(createInitialLayout(graph))
  })

  it('places exactly one position per node', () => {
    const graph = normalizeGraphData(buildClusteredGraphFixture())
    const { positions } = createInitialLayout(graph)

    expect(Object.keys(positions)).toHaveLength(graph.nodes.length)
    graph.nodes.forEach(node => expect(positions[node.id]).toBeDefined())
  })

  it('counts degree over both endpoints of every link', () => {
    const { degrees } = createInitialLayout(starGraph())

    expect(degrees.hub).toBe(3)
    expect(degrees['leaf-a']).toBe(1)
    expect(degrees.island).toBe(0)
  })

  it('invents degree entries for link endpoints that are not nodes', () => {
    const graph = starGraph()
    graph.links.push({ source: 'hub', target: 'ghost', label: 'e' })
    const { degrees, positions } = createInitialLayout(graph)

    expect(degrees.ghost).toBe(1)
    expect(positions.ghost).toBeUndefined()
  })

  it('puts the highest-degree node closest to the centre', () => {
    const { positions } = createInitialLayout(starGraph())
    const nearest = Object.entries(positions)
      .sort((a, b) => distanceFromOrigin(a[1]) - distanceFromOrigin(b[1]))[0][0]

    expect(nearest).toBe('hub')
  })

  it('orders nodes outward by descending degree', () => {
    const { positions } = createInitialLayout(starGraph())
    const byDistance = Object.entries(positions)
      .sort((a, b) => distanceFromOrigin(a[1]) - distanceFromOrigin(b[1]))
      .map(([id]) => id)

    // The three leaves tie at degree 1 and keep their input order; the isolated
    // node sorts last because its degree is 0.
    expect(byDistance).toEqual(['hub', 'leaf-a', 'leaf-b', 'leaf-c', 'island'])
  })

  it('keeps every node inside the radius derived from the node count', () => {
    const graph = normalizeGraphData(buildClusteredGraphFixture())
    const radius = Math.max(4, Math.sqrt(graph.nodes.length) * 2.4)
    const { positions } = createInitialLayout(graph)

    Object.values(positions).forEach(position => {
      expect(distanceFromOrigin(position)).toBeLessThanOrEqual(radius)
    })
  })

  it('uses a floor radius of 4 for tiny graphs', () => {
    const graph: NormalizedGraphData = {
      nodes: [{ id: 'only', name: 'only', label: 'N' }],
      links: [],
    }
    const { positions } = createInitialLayout(graph)

    // The single node sits at ring = 4 * sqrt(0.5), not at the origin.
    expect(distanceFromOrigin(positions.only)).toBeCloseTo(4 * Math.sqrt(0.5), 10)
  })

  it('returns empty maps for an empty graph', () => {
    const { degrees, positions } = createInitialLayout({ nodes: [], links: [] })

    expect(degrees).toEqual({})
    expect(positions).toEqual({})
  })
})
