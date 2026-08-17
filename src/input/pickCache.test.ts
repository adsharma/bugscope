// Parity tests for the E3 pickCache — extracted from GraphView's computePickAt/cachedPickAt.
// Focus: the one-frame freshness window + generation clock, the commit-window hasNode guard, and
// CSR paint-order edge iteration. Projections are derived from the real viewportAffine so the
// assertions follow the actual math rather than guessed-pixel assumptions.

import { describe, it, expect } from 'vitest'
import { PickCache } from './pickCache.ts'
import type { PickCacheGraph } from './pickCache.ts'
import { viewportAffine } from '../render/viewTransform.ts'
import type { ViewFrame } from '../render/viewTransform.ts'
import { STAGE_PADDING } from '../render/settings.ts'

function simpleFrame(): ViewFrame {
  return {
    bbox: { x: [0, 10] as [number, number], y: [0, 10] as [number, number] },
    camera: { x: 0, y: 0, ratio: 1, angle: 0 },
    dimensions: { width: 100, height: 500 },
    padding: STAGE_PADDING,
  }
}

// nodes n1..n3 in paint order; edges in CSR order.
const NODES = [
  { id: 'n1', attrs: { x: 1, y: 1 } },
  { id: 'n2', attrs: { x: 2, y: 1 } },
  { id: 'n3', attrs: { x: 3, y: 1 } },
]

/** world -> viewport px via the real affine */
function proj(x: number, y: number): { px: number; py: number } {
  const a = viewportAffine(simpleFrame())!
  return { px: x * a.k + a.tx, py: y * a.ySign * a.k + a.ty }
}

function makeGraph(ids = NODES.map((n) => n.id)) {
  const set = new Set(ids)
  const order = ids.slice()
  return {
    forEachEdge: (cb: (edge: string, attrs: { size?: number }, source: string, target: string) => void) => {
      cb('e1', { size: 1 }, order[0], order[1])
      cb('e0', { size: 1 }, order[0], order[1])
      cb('e2', { size: 1 }, order[1], order[2])
    },
    hasNode: (id: string) => set.has(id),
  } satisfies PickCacheGraph
}

function makeCache(opts: { graph?: PickCacheGraph; sizeOf?: (id: string) => number; surfaceIds?: string[] } = {}) {
  const graph = opts.graph ?? makeGraph()
  const ids = opts.surfaceIds ?? NODES.map((n) => n.id)
  return new PickCache({
    getSurface: () => ({ ids, attrsById: new Map(NODES.map((n) => [n.id, { x: n.attrs.x, y: n.attrs.y }])) }),
    sizeOf: opts.sizeOf ?? (() => 1),
    getFrame: simpleFrame,
    getGraph: () => graph,
    epsilon: 1,
  })
}

describe('PickCache.nearestNodeWithin — antigravity\'s wheel-over-the-stage query', () => {
  it('reaches a node the pick misses, without disturbing the held answer', () => {
    const cache = makeCache()
    cache.bump()
    const { px, py } = proj(2, 1)                       // on n2
    expect(cache.nodeAt(px, py)).toBe('n2')
    const miss = proj(5, 5)
    expect(cache.nodeAt(miss.px, miss.py)).toBeNull()   // nothing under the pointer…
    // …but n3 is the nearest thing to it, and a generous slop finds it. Crucially the HELD answer is
    // untouched: this query answers a different question and must not poison the hover machine's.
    const held = cache.current()
    expect(cache.nearestNodeWithin(miss.px, miss.py, 400)).toBe('n3')
    expect(cache.current()).toBe(held)
  })

  it('answers nothing at slop 0, and nothing outside the slop', () => {
    const cache = makeCache()
    cache.bump()
    const on = proj(1, 1)
    expect(cache.nearestNodeWithin(on.px, on.py, 0)).toBeNull()
    const far = proj(9, 9)
    expect(cache.nearestNodeWithin(far.px, far.py, 1)).toBeNull()
  })

  it('applies the commit-window guard — an id the renderer\'s graph does not hold is not an answer', () => {
    const cache = makeCache({ graph: makeGraph(['n1', 'n2']) })
    cache.bump()
    const at = proj(3, 1)                               // exactly on n3, which the graph lacks
    expect(cache.nearestNodeWithin(at.px, at.py, 400)).not.toBe('n3')
  })

  // The candidacy filter reaches all the way down into the scan (cpuPicking nearestNodeAt `accept`):
  // the nearest ACCEPTED node, not the nearest node subsequently rejected.
  it('carries a candidacy predicate into the scan', () => {
    const cache = makeCache()
    cache.bump()
    const at = proj(3, 1)                               // exactly on n3
    expect(cache.nearestNodeWithin(at.px, at.py, 400)).toBe('n3')
    expect(cache.nearestNodeWithin(at.px, at.py, 400, id => id === 'n1')).toBe('n1')
    expect(cache.nearestNodeWithin(at.px, at.py, 400, () => false)).toBeNull()
  })
})

describe('PickCache — the once-per-frame generation + freshness window', () => {
  it('answers under a live frame: hits an on-node pixel, misses an empty one', () => {
    const cache = makeCache()
    cache.bump()
    const { px, py } = proj(1, 1) // on n1
    expect(cache.nodeAt(px, py)).toBe('n1')
    const miss = proj(5, 5) // visits a node-free region
    expect(cache.nodeAt(miss.px, miss.py)).toBeNull()
  })

  it('a second query within epsilon and the same/previous generation answers from cache', () => {
    const cache = makeCache()
    cache.bump()
    const { px, py } = proj(2, 1) // on n2
    expect(cache.nodeAt(px, py)).toBe('n2')
    // Offset below epsilon -> still answered (no recompute), and still correct.
    expect(cache.nodeAt(px + 0.5, py)).toBe('n2')
  })

  it('a stale generation (> 1 behind) forces recomputation — the pick-behind-previous-frame rule', () => {
    const cache = makeCache()
    cache.bump() // gen 1, cache aimed at it
    cache.nodeAt(proj(1, 1).px, proj(1, 1).py)
    cache.bump() // gen 2 (still within 1)
    cache.bump() // gen 3 (>1 behind) -> stale
    expect(cache.nodeAt(proj(2, 1).px, proj(2, 1).py)).toBe('n2')
    // bump() is a no-op on correctness: a fresh, on-node query still answers.
    cache.bump()
    expect(cache.nodeAt(proj(3, 1).px, proj(3, 1).py)).toBe('n3')
  })

  it('invalidate() drops the held answer without touching the generation clock', () => {
    // A surface re-aim (GraphView.setFlexSurface) can retire the very id the cache holds, so
    // the answer must go even though the generation has not moved. The clock itself must NOT be
    // disturbed: the frame owns it, one bump per tick.
    let ids = ['n1', 'n2', 'n3']
    const cache = new PickCache({
      getSurface: () => ({ ids, attrsById: new Map(NODES.map((n) => [n.id, { x: n.attrs.x, y: n.attrs.y }])) }),
      sizeOf: () => 1,
      getFrame: simpleFrame,
      getGraph: () => makeGraph(ids),
      epsilon: 1,
    })
    cache.bump()
    const { px, py } = proj(1, 1)
    expect(cache.nodeAt(px, py)).toBe('n1')
    // Without the invalidation the retired id would still be served: same generation, same pixel.
    ids = ['n2', 'n3']
    expect(cache.nodeAt(px, py)).toBe('n1')
    cache.invalidate()
    expect(cache.nodeAt(px, py)).toBeNull()
    // And the clock is untouched — a fresh query still answers from the current generation.
    expect(cache.nodeAt(proj(2, 1).px, proj(2, 1).py)).toBe('n2')
  })

  it('edgeAt is distinct from nodeAt and resolves the named edge', () => {
    const cache = makeCache()
    cache.bump()
    // A point ON the n1->n2 segment but clear of both discs.
    const a = proj(1, 1)
    const b = proj(2, 1)
    const edge = cache.edgeAt((a.px + b.px) / 2, (a.py + b.py) / 2)
    expect(['e0', 'e1']).toContain(edge)
  })

  it('a node hit skips the edge scan outright — node beats edge in every consumer', () => {
    // The old shape computed BOTH on every pick and threw the edge away whenever a node won: 43k
    // segment tests per pick at fixture scale, for an answer nothing reads. Now a node hit short-
    // circuits, and the cached edge under it is null by construction.
    const cache = makeCache()
    cache.bump()
    const { px, py } = proj(2, 1) // squarely on n2
    const result = cache.pick(px, py)
    expect(result.node).toBe('n2')
    expect(result.edge).toBeNull()
    expect(cache.lastEdgeCandidates).toBe(0)
  })
})

describe('PickCache — the frame mirrors and the edge grid', () => {
  it('pick() answers identically whether the mirror was frame-filled or filled on demand', () => {
    const onDemand = makeCache()
    onDemand.bump()
    const { px, py } = proj(3, 1)
    const lazy = onDemand.pick(px, py)

    const framed = makeCache()
    framed.bump()
    framed.fillMirror(true)
    expect(framed.pick(px, py)).toEqual(lazy)
  })

  it('a still world builds the edge grid and narrows the candidate set; a moving world does not', () => {
    const cache = makeCache()
    cache.bump()
    const a = proj(1, 1)
    const b = proj(2, 1)
    const mx = (a.px + b.px) / 2
    const my = (a.py + b.py) / 2

    // A frame that moved a coordinate: no index, the full linear scan, every edge a candidate.
    cache.fillMirror(true)
    const moving = cache.pick(mx, my)
    expect(cache.lastEdgeCandidates).toBe(3)

    // A frame that moved nothing: the next pick builds the grid and tests a subset — and answers
    // exactly the same edge (the grid never decides a hit, only what is worth testing).
    cache.bump()
    cache.fillMirror(false)
    // (Three edges in one cell cannot be narrowed — the narrowing is measured at fixture scale in
    // edgeGrid.test.ts. What matters here is the wiring: the index is consulted and it agrees.)
    const still = cache.pick(mx, my)
    expect(still.edge).toBe(moving.edge)
  })

  it('adoptMirror — the P1 O(1) steady path — aliases the cache and answers identically to the O(n) fill', () => {
    // getSurface must return a STABLE surface object for adoption to hold (in the app it is
    // flexSurfaceRef.current, a stable ref); a fresh literal per call would look like a swap.
    const surface = { ids: ['n1', 'n2', 'n3'], attrsById: new Map() as Map<string, { x: number; y: number }> }
    const cache = new PickCache({
      getSurface: () => surface,
      sizeOf: () => 1,
      getFrame: simpleFrame,
      getGraph: () => makeGraph(),
      epsilon: 1,
    })
    cache.bump()
    const positions = new Float32Array([1, 1, 2, 1, 3, 1]) // n1,n2,n3 world coords
    const pickSizes = new Float32Array([1, 1, 1])
    cache.adoptMirror(surface, positions, pickSizes, 3, false)
    expect(cache.mirror.positions).toBe(positions) // aliased, not copied — O(1)
    expect(cache.mirror.sizes).toBe(pickSizes)
    expect(cache.mirror.filled).toBe(true)
    expect(cache.mirror.sizesFilled).toBe(true)
    const { px, py } = proj(2, 1) // on n2
    expect(cache.pick(px, py).node).toBe('n2')
    // Same answer as the O(n) refill path, so the O(1) adoption is a drop-in.
    const refilled = makeCache()
    refilled.bump()
    expect(cache.pick(px, py)).toEqual(refilled.pick(px, py))
  })

  it('adoptMirror honours hidden-zeroed pickSizes: a hidden node is never hit at its own position', () => {
    const surface = { ids: ['n1', 'n2', 'n3'], attrsById: new Map() as Map<string, { x: number; y: number }> }
    const cache = new PickCache({ getSurface: () => surface, sizeOf: () => 1, getFrame: simpleFrame, getGraph: () => makeGraph(), epsilon: 1 })
    cache.bump()
    // n2 parked far from n1/n3 and hidden (pickSizes 0).
    const positions = new Float32Array([1, 1, 100, 100, 200, 200])
    const pickSizes = new Float32Array([1, 0, 1])
    cache.adoptMirror(surface, positions, pickSizes, 3, false)
    const { px, py } = proj(100, 100)
    expect(cache.pick(px, py).node).toBeNull()
  })

  it('a size-less fill still answers: the pick fills the sizes on demand, once', () => {
    const cache = makeCache()
    cache.bump()
    cache.fillMirror(false, false)          // the no-pointer frame
    expect(cache.mirror.sizesFilled).toBe(false)
    const { px, py } = proj(2, 1)
    expect(cache.pick(px, py).node).toBe('n2')
    expect(cache.mirror.sizesFilled).toBe(true)
  })

  it('invalidate() drops the mirrors and the index with the answer', () => {
    const cache = makeCache()
    cache.bump()
    cache.fillMirror(false)
    expect(cache.mirror.filled).toBe(true)
    cache.invalidate()
    expect(cache.mirror.filled).toBe(false)
    expect(cache.mirror.count).toBe(0)
  })
})

describe('PickCache — commit-window hasNode guard', () => {
  it('a pick naming an id the live graph does not contain is dropped', () => {
    const graph = makeGraph(['n1', 'n2']) // live graph LACKS n3, though the surface names it
    const cache = makeCache({ graph })
    cache.bump()
    const { px, py } = proj(2, 1) // on n2, present in both — hits cleanly
    expect(cache.nodeAt(px, py)).toBe('n2')
    // even when the surface is larger than the graph, a query can never return an id the graph
    // does not contain
    const { px: px2, py: py2 } = proj(3, 1) // n3 is in the surface but not the graph
    const hit = cache.nodeAt(px2, py2)
    expect(hit === null || ['n1', 'n2'].includes(hit)).toBe(true)
  })
})

describe('PickCache — CSR paint-order edge iteration', () => {
  it('last-drawn edge wins for a contested midpoint (paint order = pick order)', () => {
    const cache = makeCache()
    cache.bump()
    const a = proj(1, 1) // n1
    const b = proj(2, 1) // n2
    const mx = (a.px + b.px) / 2
    const my = (a.py + b.py) / 2
    // Both parallel edges e1 (drawn first) and e0 (drawn last) span n1->n2; last hit wins => e0.
    expect(cache.edgeAt(mx, my)).toBe('e0')
  })

  it('edges with a hidden endpoint are excluded from picking', () => {
    // Hide n2 -> the n1->n2 edges and n2->n3 must not be pickable; only nothing remains in the
    // default mock (n1-n3 share no edge), so expect null on the segments and on the viable path.
    const cache = makeCache({ sizeOf: (id) => (id === 'n2' ? 0 : 1) })
    cache.bump()
    const a = proj(1, 1)
    const b = proj(2, 1)
    const mx = (a.px + b.px) / 2
    const my = (a.py + b.py) / 2
    expect(cache.edgeAt(mx, my)).toBeNull()
  })
})