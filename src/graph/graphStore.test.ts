// GraphStore tests: Phase E2 container invariants — retention-by-reference, CSR-order edge
// iteration, sigma-structural compatibility.

import { describe, it, expect } from 'vitest'
import type { Attributes } from './graphStore.ts'
import { GraphStore } from './graphStore.ts'

/** The hand-crafted graph from csr.test.ts, in CSR form (nodes a,b,c,d; links a->b, a->c, b->c, d->a). */
interface Fixture {
  nodes: Array<{ key: string; attributes: Attributes }>
  edgeAttributes: Attributes[]
  edgeKeys: string[]
  csr: { indptr: number[]; indices: number[]; edgeIds: number[] }
}

function fixture(): Fixture {
  return {
    nodes: [
      { key: 'a', attributes: { x: 0, y: 0, n: 1 } },
      { key: 'b', attributes: { x: 10, y: 0, n: 2 } },
      { key: 'c', attributes: { x: 0, y: 10, n: 3 } },
      { key: 'd', attributes: { x: 10, y: 10, n: 4 } },
    ],
    // In LINK order (the perpendicular arrays edgeAttributes/edgeKeys are indexed by ORIGINAL edge id).
    edgeAttributes: [
      { size: 1, color: 'c0' },
      { size: 2, color: 'c1' },
      { size: 3, color: 'c2' },
      { size: 4, color: 'c3' },
    ],
    edgeKeys: ['a->b', 'a->c', 'b->c', 'd->a'],
    // Deep-copy the source fixture per test so a mutation in one test never leaks into another.
    csr: { indptr: [0, 2, 3, 3, 4], indices: [1, 2, 2, 0], edgeIds: [0, 1, 2, 3] },
  }
}

function build(overrides: Partial<Fixture> = {}, csrOverrides: Partial<Fixture['csr']> = {}) {
  const base = fixture()
  const merged = {
    nodes: overrides.nodes ?? base.nodes,
    edgeAttributes: overrides.edgeAttributes ?? base.edgeAttributes,
    edgeKeys: overrides.edgeKeys ?? base.edgeKeys,
    csr: { ...base.csr, ...csrOverrides },
  }
  return new GraphStore({
    directed: true,
    nodes: merged.nodes,
    csr: merged.csr,
    edgeAttributes: merged.edgeAttributes,
    edgeKeys: merged.edgeKeys,
  })
}

// ---------------------------------------------------------------------------
// order / size
// ---------------------------------------------------------------------------
describe('order / size', () => {
  it('reports order = node count and size = CSR edge count', () => {
    const graph = build()
    expect(graph.order).toBe(4)
    expect(graph.size).toBe(4) // four edges in the CSR
  })

  it('reflects an empty edge CSR (size 0) but keeps the node count', () => {
    const graph = build({}, { indptr: [0, 0, 0, 0, 0], indices: [], edgeIds: [] })
    expect(graph.order).toBe(4)
    expect(graph.size).toBe(0)
    expect(graph.edges()).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Invariant #1 — node attributes retained BY REFERENCE
// ---------------------------------------------------------------------------
describe('retention by reference (nodes)', () => {
  it('getNodeAttributes(id) === the exact object passed in', () => {
    const nodes = fixture().nodes
    const graph = build({ nodes })
    expect(graph.getNodeAttributes('a')).toBe(nodes[0].attributes)
    expect(graph.getNodeAttributes('b')).toBe(nodes[1].attributes)
  })

  it('in-place mutation of the passed-in object is read back through the store', () => {
    const nodes = fixture().nodes
    const graph = build({ nodes })
    ;(nodes[0].attributes as Record<string, unknown>).x = 999
    expect(graph.getNodeAttributes('a').x).toBe(999)
  })

  it('two GraphStores over the SAME node attribute objects return the SAME object (union reuseAttrs path)', () => {
    const nodes = fixture().nodes
    const graphA = new GraphStore({
      directed: true,
      nodes,
      csr: { indptr: [0, 2, 3, 3, 4], indices: [1, 2, 2, 0], edgeIds: [0, 1, 2, 3] },
      edgeAttributes: fixture().edgeAttributes,
      edgeKeys: fixture().edgeKeys,
    })
    // The union graph reuses the incoming graph's SAME node attribute objects.
    const graphB = new GraphStore({
      directed: true,
      nodes,
      csr: { indptr: [0, 2, 3, 3, 4], indices: [1, 2, 2, 0], edgeIds: [0, 1, 2, 3] },
      edgeAttributes: fixture().edgeAttributes,
      edgeKeys: fixture().edgeKeys,
    })
    expect(graphA.getNodeAttributes('c')).toBe(graphB.getNodeAttributes('c'))

    // In-place mutation through ONE store is visible through the other.
    ;(graphA.getNodeAttributes('c') as Record<string, unknown>).y = 777
    expect(graphB.getNodeAttributes('c').y).toBe(777)
    // It is the same object, so graphA sees it too (no re-retrieval surprised by aliasing).
    expect(graphA.getNodeAttributes('c').y).toBe(777)
  })

  it('forEachNode hands back the very attribute objects', () => {
    const nodes = fixture().nodes
    const graph = build({ nodes })
    const seen: Array<{ key: string; attrs: unknown }> = []
    graph.forEachNode((node, attrs) => seen.push({ key: node, attrs }))
    expect(seen.map(s => s.attrs)).toEqual(nodes.map(n => n.attributes))
  })
})

// ---------------------------------------------------------------------------
// Invariant #1 (edges) — edge attributes retained by reference
// ---------------------------------------------------------------------------
describe('retention by reference (edges)', () => {
  it('getEdgeAttributes(edge) === the exact object passed in', () => {
    const edgeAttributes = fixture().edgeAttributes
    const graph = build({ edgeAttributes })
    expect(graph.getEdgeAttributes('a->b')).toBe(edgeAttributes[0])
    expect(graph.getEdgeAttributes('d->a')).toBe(edgeAttributes[3])
  })

  it('a transition frame mutating an edge attribute in place is read back by the store', () => {
    const edgeAttributes = fixture().edgeAttributes
    const graph = build({ edgeAttributes })
    edgeAttributes[0].color = 'faded'
    expect(graph.getEdgeAttributes('a->b').color).toBe('faded')
  })

  it('edge attributes are indexed back through edgeIds to the ORIGINAL link-order object', () => {
    const edgeAttributes = fixture().edgeAttributes
    // Reverse the DIY CSR edge order: CSR position 0 now maps to ORIGINAL edge id 3 (d->a).
    const graph = build({ edgeAttributes }, { indices: [0, 1, 1, 2], edgeIds: [3, 0, 1, 2] })
    // CSR edge order is now [link3, link0, link1, link2] -> keys [d->a, a->b, a->c, b->c].
    expect(graph.edges()).toEqual(['d->a', 'a->b', 'a->c', 'b->c'])
    // Every CSR position resolves back to ITS OWN original link-order object, by reference.
    expect(graph.getEdgeAttributes('d->a')).toBe(edgeAttributes[3])
    expect(graph.getEdgeAttributes('a->b')).toBe(edgeAttributes[0])
    expect(graph.getEdgeAttributes('a->c')).toBe(edgeAttributes[1])
    expect(graph.getEdgeAttributes('b->c')).toBe(edgeAttributes[2])
  })
})

// ---------------------------------------------------------------------------
// Invariant #2 — CSR-order edge iteration (paint order == pick order)
// ---------------------------------------------------------------------------
describe('CSR-order edge iteration', () => {
  it('forEachEdge visits edges in CSR array order, grouped by source node', () => {
    const graph = build()
    const visited: string[] = []
    graph.forEachEdge(edge => visited.push(edge))
    // CSR order for indptr [0,2,3,3,4] / indices [1,2,2,0]: a->b, a->c, b->c, d->a.
    expect(visited).toEqual(['a->b', 'a->c', 'b->c', 'd->a'])
  })

  it('edges() returns the CSR (paint) order too', () => {
    const graph = build()
    expect(graph.edges()).toEqual(['a->b', 'a->c', 'b->c', 'd->a'])
  })

  it('edge iteration order is driven by edgeIds, not by the caller\'s link order', () => {
    // Original link order is [a->b, a->c, b->c]. Reordered CSR: pos0->link1, pos1->link0, pos2->link2.
    const graph = new GraphStore({
      directed: true,
      nodes: fixture().nodes.slice(0, 3),
      csr: { indptr: [0, 2, 3, 3], indices: [2, 1, 2], edgeIds: [1, 0, 2] },
      edgeAttributes: fixture().edgeAttributes.slice(0, 3),
      edgeKeys: ['a->b', 'a->c', 'b->c'],
    })
    const visited: string[] = []
    graph.forEachEdge(edge => visited.push(edge))
    expect(visited).toEqual(['a->c', 'a->b', 'b->c'])
    expect(graph.size).toBe(3)

    // source/target follow the CSR reorder too.
    expect(graph.source('a->c')).toBe('a')
    expect(graph.target('a->c')).toBe('c')
    expect(graph.source('a->b')).toBe('a')
    expect(graph.target('a->b')).toBe('b')
  })

  it('matches the fork IcebugSigmaGraph contract for the source graph', () => {
    // Same hand CSR the csr.test.ts suite and the fork's own builder produce.
    const graph = build()
    const pairs: Array<[string, string]> = []
    graph.forEachEdge((_edge, _attrs, source, target) => {
      pairs.push([source, target])
    })
    expect(pairs).toEqual([
      ['a', 'b'],
      ['a', 'c'],
      ['b', 'c'],
      ['d', 'a'],
    ])
  })

  it('forEachEdge supplies source/target attributes alongside the edge', () => {
    const graph = build()
    const records: Array<{ edge: string; so: string; ta: string; sa: number; taA: number }> = []
    graph.forEachEdge((edge, _attrs, source, target, sa, taA) => {
      records.push({ edge, so: source, ta: target, sa: sa.n as number, taA: taA.n as number })
    })
    expect(records[0]).toEqual({ edge: 'a->b', so: 'a', ta: 'b', sa: 1, taA: 2 })
    expect(records[2]).toEqual({ edge: 'b->c', so: 'b', ta: 'c', sa: 2, taA: 3 })
  })

  it('falls back to the CSR position as the edge id/attributes when edgeIds is absent', () => {
    const graph = new GraphStore({
      directed: true,
      nodes: fixture().nodes,
      csr: { indptr: [0, 2, 3, 3, 4], indices: [1, 2, 2, 0] }, // no edgeIds
      edgeAttributes: fixture().edgeAttributes,
      edgeKeys: fixture().edgeKeys,
    })
    expect(graph.edges()).toEqual(['a->b', 'a->c', 'b->c', 'd->a'])
    expect(graph.getEdgeAttributes('a->b').color).toBe('c0')
  })

  it('the four random-access reads answer exactly what forEachCsrEdge hands its callback', () => {
    // What the overlay's candidate-driven edge-label pass uses instead of a second full CSR walk:
    // given a position, everything the iteration would have supplied — same objects, by reference.
    const graph = build()
    graph.forEachCsrEdge((position, sourceIndex, targetIndex, key, attributes) => {
      expect(graph.edgeSourceIndexAt(position)).toBe(sourceIndex)
      expect(graph.edgeTargetIndexAt(position)).toBe(targetIndex)
      expect(graph.edgeKeyAt(position)).toBe(key)
      expect(graph.edgeAttributesAt(position)).toBe(attributes)
    })
  })

  it('edgeIndexOf is the inverse of edgeKeyAt, and -1 for an unknown key', () => {
    const graph = build()
    expect(graph.edgeIndexOf('b->c')).toBe(2)
    expect(graph.edgeKeyAt(graph.edgeIndexOf('d->a'))).toBe('d->a')
    expect(graph.edgeIndexOf('nope')).toBe(-1)
  })
})

// ---------------------------------------------------------------------------
// Parallel-edge keys (source->target#<pair-index>-<link-index>)
// ---------------------------------------------------------------------------
describe('parallel edges', () => {
  it('parallel source->target pairs get distinct keys via the k-index suffix', () => {
    const attrs = { color: 'c' }
    const graph = new GraphStore({
      directed: true,
      nodes: [
        { key: 'x', attributes: { x: 0, y: 0 } },
        { key: 'y', attributes: { x: 1, y: 1 } },
      ],
      csr: {
        indptr: [0, 3, 3], // three parallel edges x->y (self-loops absent; all same pair)
        indices: [1, 1, 1],
        edgeIds: [0, 1, 2],
      },
      edgeAttributes: [attrs, { ...attrs }, { ...attrs }],
      edgeKeys: ['x->y#0-0', 'x->y#1-1', 'x->y#2-2'],
    })
    const keys = graph.edges()
    expect(keys).toEqual(['x->y#0-0', 'x->y#1-1', 'x->y#2-2'])
    expect(new Set(keys).size).toBe(3)
    // All three resolve back to the same endpoint pair.
    for (const key of keys) expect(graph.extremities(key)).toEqual(['x', 'y'])
  })
})

// ---------------------------------------------------------------------------
// hasNode / hasEdge / source / target / extremities
// ---------------------------------------------------------------------------
describe('membership + endpoints', () => {
  it('hasNode / hasEdge answer for members and non-members', () => {
    const graph = build()
    expect(graph.hasNode('a')).toBe(true)
    expect(graph.hasNode('nope')).toBe(false)
    expect(graph.hasEdge('a->b')).toBe(true)
    expect(graph.hasEdge('nope')).toBe(false)
  })

  it('source / target / extremities resolve an edge to its endpoints', () => {
    const graph = build()
    expect(graph.source('b->c')).toBe('b')
    expect(graph.target('b->c')).toBe('c')
    expect(graph.extremities('b->c')).toEqual(['b', 'c'])
    expect(graph.extremities('d->a')).toEqual(['d', 'a'])
  })

  it('throws on an unknown edge', () => {
    const graph = build()
    expect(() => graph.source('ghost')).toThrow(/not found/)
    expect(() => graph.getEdgeAttributes('ghost')).toThrow(/not found/)
  })

  it('throws on an unknown node', () => {
    const graph = build()
    expect(() => graph.getNodeAttributes('ghost')).toThrow(/not found/)
    expect(() => graph.setNodeAttribute('ghost', 'x', 0)).toThrow(/not found/)
  })

  it('nodeIndexOf answers the NODE ORDER index the render path keys every array by', () => {
    const graph = build()
    // The same order forEachNode visits and the CSR edge pass indexes — which is what makes it
    // the key into the display cache (E4s2's overlay hover/edge-label passes).
    expect(graph.nodes().map(id => graph.nodeIndexOf(id))).toEqual([0, 1, 2, 3])
    expect(graph.nodeIndexOf('ghost')).toBe(-1)
  })
})

// ---------------------------------------------------------------------------
// nodes / forEachNode / getNodeAttribute / setNodeAttribute / filterNodes
// ---------------------------------------------------------------------------
describe('node surfaces', () => {
  it('nodes() returns a copy in insertion order', () => {
    const graph = build()
    expect(graph.nodes()).toEqual(['a', 'b', 'c', 'd'])
    // Mutating the returned array never touches the store.
    graph.nodes().push('e')
    expect(graph.nodes()).toEqual(['a', 'b', 'c', 'd'])
    expect(graph.order).toBe(4)
  })

  it('forEachNode walks nodes in insertion order with attributes', () => {
    const graph = build()
    const visited: string[] = []
    const ns: number[] = []
    graph.forEachNode((node, attrs) => {
      visited.push(node)
      ns.push(attrs.n as number)
    })
    expect(visited).toEqual(['a', 'b', 'c', 'd'])
    expect(ns).toEqual([1, 2, 3, 4])
  })

  it('getNodeAttribute reads a single field', () => {
    const graph = build()
    expect(graph.getNodeAttribute('a', 'x')).toBe(0)
    expect(graph.getNodeAttribute('d', 'n')).toBe(4)
  })

  it('setNodeAttribute writes a copied object', () => {
    const graph = build()
    const before = graph.getNodeAttributes('a')
    graph.setNodeAttribute('a', 'x', 123)
    expect(graph.getNodeAttribute('a', 'x')).toBe(123)
    expect(graph.getNodeAttribute('a', 'n')).toBe(1) // other fields preserved
    // It is a COPY, so the caller's original object is untouched and no longer aliased.
    expect(before.x).toBe(0)
    expect(graph.getNodeAttributes('a')).not.toBe(before)
  })

  it('filterNodes keeps only matching nodes in order', () => {
    const graph = build()
    expect(graph.filterNodes((_node, attrs) => (attrs.n as number) % 2 === 0)).toEqual(['b', 'd'])
  })
})

// ---------------------------------------------------------------------------
// degree / neighbors
// ---------------------------------------------------------------------------
describe('degree / neighbors', () => {
  it('computes out-degree and neighbor lists from the CSR', () => {
    const graph = build()
    expect(graph.degree('a')).toBe(2)
    expect(graph.degree('c')).toBe(0)
    expect(graph.neighbors('a')).toEqual(['b', 'c'])
    expect(graph.neighbors('c')).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// sigma-structural compatibility
// ---------------------------------------------------------------------------
describe('sigma structural compatibility', () => {
  const REQUIRED = [
    'nodes', 'edges', 'forEachNode', 'forEachEdge', 'filterNodes',
    'hasNode', 'hasEdge', 'source', 'target', 'extremities',
    'getNodeAttributes', 'getNodeAttribute', 'setNodeAttribute', 'getEdgeAttributes',
  ]

  it('exposes every method sigma\'s SigmaGraph interface (and validateGraph) requires', () => {
    const graph = build() as unknown as Record<string, unknown>
    for (const method of REQUIRED) {
      expect(typeof graph[method], `${method} is a function`).toBe('function')
    }
  })

  it('exposes order / size and optional attributes', () => {
    const graph = build()
    expect(typeof (graph as unknown as Record<string, unknown>).order).toBe('number')
    expect(typeof (graph as unknown as Record<string, unknown>).size).toBe('number')
  })

  it('satisfies validateGraph: every node carries finite numeric x/y', () => {
    // validateGraph iterates forEachNode and throws unless x/y are finite. All fixture nodes do.
    const graph = build()
    let threw: Error | null = null
    try {
      graph.forEachNode((node, attrs) => {
        if (!Number.isFinite(attrs.x) || !Number.isFinite(attrs.y)) {
          throw new Error(`Coordinates of node ${node} are invalid.`)
        }
      })
    } catch (err) {
      threw = err as Error
    }
    expect(threw).toBeNull()
  })

  it('is NOT an emitter: the inert on / removeListener stubs died with the fork in E6', () => {
    const graph = build() as unknown as Record<string, unknown>
    expect(graph.on).toBeUndefined()
    expect(graph.removeListener).toBeUndefined()
    expect(graph.emit).toBeUndefined()
  })
})