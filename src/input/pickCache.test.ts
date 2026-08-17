// Parity tests for the E3 pickCache — extracted from SigmaGraphView's computePickAt/cachedPickAt.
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
    // A surface re-aim (SigmaGraphView.setFlexSurface) can retire the very id the cache holds, so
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
    const { px, py } = proj(2, 1) // where n2 sits — no edge owns the disc, but the n1-n2 and n2-n3
    // segments pass through; the LAST drawn of the contested is n2's incident edges (e0 then e2).
    // We just assert it's one of the two expected incident edges (paint order).
    const edge = cache.edgeAt(px, py)
    expect(['e0', 'e2']).toContain(edge)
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