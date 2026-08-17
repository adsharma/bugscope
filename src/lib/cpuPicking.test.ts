import { describe, it, expect } from 'vitest'
import { MIN_EDGE_THICKNESS, nearestNodeAt, pickEdgeAt, pickNodeAt } from './cpuPicking.ts'
import type { PickEdgeSpec } from './cpuPicking.ts'
import type { ViewportAffine } from './labelFlex.ts'

// The identity-ish affine most tests use: world == viewport, no y flip. Sigma's real affine has
// ySign -1; the flip tests cover that explicitly.
const IDENTITY: ViewportAffine = { k: 1, tx: 0, ty: 0, ySign: 1 }

function nodes(...positions: [number, number][]): { positions: Float32Array; ids: string[] } {
  const out = new Float32Array(positions.length * 2)
  const ids: string[] = []
  positions.forEach(([x, y], i) => {
    out[2 * i] = x
    out[2 * i + 1] = y
    ids.push(`n${i}`)
  })
  return { positions: out, ids }
}

/** Dense size mirror: what the frame writes and both scans index. */
const sizeAll = (size: number, n = 8) => Float32Array.from({ length: n }, () => size)
const sizesOf = (...sizes: number[]) => Float32Array.from(sizes)

describe('nearestNodeAt — antigravity\'s "what did that wheel mean?"', () => {
  it('reaches past a disc by the slop and no further', () => {
    const { positions, ids } = nodes([0, 0])
    const base = { positions, ids, sizes: sizeAll(10), affine: IDENTITY, ratio: 1, slopPx: 24 }
    expect(nearestNodeAt({ ...base, px: 30, py: 0 })).toBe('n0')       // 20px outside a 10px disc
    expect(nearestNodeAt({ ...base, px: 34, py: 0 })).toBe('n0')       // exactly on the slop edge
    expect(nearestNodeAt({ ...base, px: 34.001, py: 0 })).toBeNull()
  })

  it('slop 0 answers nothing at all — the mode\'s "off" setting', () => {
    const { positions, ids } = nodes([0, 0])
    expect(nearestNodeAt({
      px: 0, py: 0, positions, ids, sizes: sizeAll(10), affine: IDENTITY, ratio: 1, slopPx: 0,
    })).toBeNull()
  })

  it('measures to the disc EDGE, so a small near node beats a big far one', () => {
    // n0: radius 20 centred at 0 (edge 20px from the origin side); n1: radius 2 at x=25 (edge at 23).
    const { positions, ids } = nodes([0, 0], [25, 0])
    const base = { positions, ids, sizes: sizesOf(20, 2), affine: IDENTITY, ratio: 1, slopPx: 24 }
    // At x=40: n0's edge is 20px away, n1's is 13px away.
    expect(nearestNodeAt({ ...base, px: 40, py: 0 })).toBe('n1')
  })

  it('skips hidden nodes and breaks ties the way pickNodeAt does (last drawn wins)', () => {
    const { positions, ids } = nodes([0, 0], [0, 0])
    expect(nearestNodeAt({
      px: 40, py: 0, positions, ids, sizes: sizesOf(10, 0), affine: IDENTITY, ratio: 1, slopPx: 40,
    })).toBe('n0')
    expect(nearestNodeAt({
      px: 40, py: 0, positions, ids, sizes: sizesOf(10, 10), affine: IDENTITY, ratio: 1, slopPx: 40,
    })).toBe('n1')
  })

  it('respects the live count, so a stale mirror tail is never consulted', () => {
    const { positions, ids } = nodes([0, 0], [5, 0])
    const base = { positions, ids, sizes: sizeAll(4), affine: IDENTITY, ratio: 1, slopPx: 24 }
    expect(nearestNodeAt({ ...base, px: 5, py: 0 })).toBe('n1')
    expect(nearestNodeAt({ ...base, px: 5, py: 0, count: 1 })).toBe('n0')
  })

  // THE CANDIDACY FILTER GOES INSIDE THE SCAN. Antigravity's wheel over a FORMING ring sits on peeking
  // seats: drawn, pickable, and not wheel targets. Taking the nearest body and then rejecting it is the
  // same as having no fallback — the gesture goes inert exactly when the user is aiming at the thing
  // they just opened. Searching among candidates finds the host a few px further out instead.
  describe('the accept predicate', () => {
    // n0 is a 2px "seat" right under the pointer; n1 is a 10px "host" further away.
    const { positions, ids } = nodes([0, 0], [40, 0])
    const base = { positions, ids, sizes: sizesOf(2, 10), affine: IDENTITY, ratio: 1, slopPx: 60 }

    it('finds the nearest ACCEPTED node, not the nearest node that is then rejected', () => {
      expect(nearestNodeAt({ ...base, px: 0, py: 0 })).toBe('n0')                     // unfiltered
      expect(nearestNodeAt({ ...base, px: 0, py: 0, accept: id => id === 'n1' })).toBe('n1')
    })

    it('answers null when nothing in reach is accepted', () => {
      expect(nearestNodeAt({ ...base, px: 0, py: 0, accept: () => false })).toBeNull()
    })

    it('is a no-op when it accepts everything', () => {
      expect(nearestNodeAt({ ...base, px: 0, py: 0, accept: () => true })).toBe('n0')
    })

    it('still respects the slop: an accepted node out of reach is not dragged in', () => {
      expect(nearestNodeAt({ ...base, px: 0, py: 0, slopPx: 5, accept: id => id === 'n1' })).toBeNull()
    })
  })
})

describe('pickNodeAt', () => {
  it('hits exactly at the drawn radius boundary and misses just outside', () => {
    const { positions, ids } = nodes([0, 0])
    const base = { positions, ids, sizes: sizeAll(10), affine: IDENTITY, ratio: 1 }
    // ratio 1: radius = 10 / sqrt(1) = 10 px.
    expect(pickNodeAt({ ...base, px: 10, py: 0 })).toBe('n0')       // on the boundary: hit
    expect(pickNodeAt({ ...base, px: 10.001, py: 0 })).toBeNull()   // just outside: miss
    expect(pickNodeAt({ ...base, px: 7.07, py: 7.07 })).toBe('n0')  // diagonal inside
  })

  it('respects per-node radii', () => {
    const { positions, ids } = nodes([0, 0], [30, 0])
    const sizes = sizesOf(4, 12)
    const base = { positions, ids, sizes, affine: IDENTITY, ratio: 1 }
    expect(pickNodeAt({ ...base, px: 5, py: 0 })).toBeNull()   // outside n0's 4px disc
    expect(pickNodeAt({ ...base, px: 3, py: 0 })).toBe('n0')
    expect(pickNodeAt({ ...base, px: 20, py: 0 })).toBe('n1')  // inside n1's 12px disc
  })

  it('last hit in paint order wins an overlap (the picking buffer draws it on top)', () => {
    const { positions, ids } = nodes([0, 0], [2, 0])
    const base = { positions, ids, sizes: sizeAll(10), affine: IDENTITY, ratio: 1 }
    // Both discs cover the origin; n1 was drawn later.
    expect(pickNodeAt({ ...base, px: 0, py: 0 })).toBe('n1')
    // A point only n0 covers still answers n0.
    expect(pickNodeAt({ ...base, px: -9, py: 0 })).toBe('n0')
  })

  it('hidden nodes (size <= 0) never hit, even when drawn on top', () => {
    const { positions, ids } = nodes([0, 0], [0, 0])
    const sizes = sizesOf(10, 0)
    expect(pickNodeAt({ px: 0, py: 0, positions, ids, sizes, affine: IDENTITY, ratio: 1 })).toBe('n0')
    expect(pickNodeAt({ px: 0, py: 0, positions, ids, sizes: sizeAll(0), affine: IDENTITY, ratio: 1 })).toBeNull()
  })

  it('applies the affine: scale, translation, and the ySign flip', () => {
    const { positions, ids } = nodes([10, 10])
    const affine: ViewportAffine = { k: 2, tx: 100, ty: 300, ySign: -1 }
    // Screen position: sx = 10*2 + 100 = 120; sy = 10*(-1)*2 + 300 = 280.
    const base = { positions, ids, sizes: sizeAll(5), affine, ratio: 1 }
    expect(pickNodeAt({ ...base, px: 120, py: 280 })).toBe('n0')
    // The UNFLIPPED position must miss — proof ySign participates.
    expect(pickNodeAt({ ...base, px: 120, py: 320 })).toBeNull()
  })

  it('scales the hit radius with the camera ratio (size / sqrt(ratio))', () => {
    const { positions, ids } = nodes([0, 0])
    const base = { positions, ids, sizes: sizeAll(10), affine: IDENTITY }
    // ratio 4: radius = 10 / 2 = 5 px. The same layout, different zoom.
    expect(pickNodeAt({ ...base, ratio: 4, px: 5, py: 0 })).toBe('n0')
    expect(pickNodeAt({ ...base, ratio: 4, px: 6, py: 0 })).toBeNull()
    // ratio 0.25 (zoomed in): radius = 10 / 0.5 = 20 px.
    expect(pickNodeAt({ ...base, ratio: 0.25, px: 19, py: 0 })).toBe('n0')
  })

  it('an empty surface answers null', () => {
    expect(pickNodeAt({
      px: 0, py: 0, positions: new Float32Array(0), ids: [], sizes: sizeAll(10),
      affine: IDENTITY, ratio: 1,
    })).toBeNull()
  })
})

describe('pickEdgeAt', () => {
  // One horizontal edge from (0,0) to (100,0), thickness attr 4 => half-width 4px at ratio 1
  // (above the 1.7 floor).
  function edgeFixture() {
    const { positions, ids } = nodes([0, 0], [100, 0])
    const edges: PickEdgeSpec[] = [{ key: 'e0', source: 0, target: 1, size: 4 }]
    return { positions, ids, edges, sizes: sizeAll(10), affine: IDENTITY, ratio: 1 }
  }

  it('hits within the drawn half-width perpendicular to the segment, misses outside', () => {
    const base = edgeFixture()
    expect(pickEdgeAt({ ...base, px: 50, py: 4 })).toBe('e0')      // on the boundary
    expect(pickEdgeAt({ ...base, px: 50, py: -4 })).toBe('e0')     // symmetric
    expect(pickEdgeAt({ ...base, px: 50, py: 4.001 })).toBeNull()  // just outside
  })

  it('handles endpoints and beyond-segment queries via clamped parameterization', () => {
    const base = edgeFixture()
    expect(pickEdgeAt({ ...base, px: 0, py: 0 })).toBe('e0')        // exactly on an endpoint
    expect(pickEdgeAt({ ...base, px: 100, py: 3 })).toBe('e0')      // at the far endpoint
    expect(pickEdgeAt({ ...base, px: -3, py: 0 })).toBe('e0')       // 3px beyond the start: within half-width of the endpoint
    expect(pickEdgeAt({ ...base, px: -5, py: 0 })).toBeNull()       // 5px beyond: out
    expect(pickEdgeAt({ ...base, px: 110, py: 0 })).toBeNull()      // far beyond the end
  })

  it('a hidden endpoint takes the edge out of picking (the edge program skips it)', () => {
    const base = edgeFixture()
    const sizes = sizesOf(10, 0)
    expect(pickEdgeAt({ ...base, sizes, px: 50, py: 0 })).toBeNull()
  })

  it('enforces the fork minimum-thickness floor when zoomed out', () => {
    const base = edgeFixture()
    // ratio 100: size/sqrt(ratio) = 0.4px, floored at MIN_EDGE_THICKNESS = 1.7px.
    expect(pickEdgeAt({ ...base, ratio: 100, px: 50, py: 1.7 })).toBe('e0')
    expect(pickEdgeAt({ ...base, ratio: 100, px: 50, py: 1.8 })).toBeNull()
    expect(MIN_EDGE_THICKNESS).toBe(1.7)
  })

  it('last hit in paint order wins overlapping edges', () => {
    const { positions, ids } = nodes([0, 0], [100, 0], [0, 1], [100, 1])
    const edges: PickEdgeSpec[] = [
      { key: 'under', source: 0, target: 1, size: 4 },
      { key: 'over', source: 2, target: 3, size: 4 },
    ]
    const base = { positions, ids, edges, sizes: sizeAll(10), affine: IDENTITY, ratio: 1 }
    expect(pickEdgeAt({ ...base, px: 50, py: 0.5 })).toBe('over')   // both cover; later wins
    expect(pickEdgeAt({ ...base, px: 50, py: -3.5 })).toBe('under') // only the first covers
  })

  it('a zero-length edge degenerates to a disc around the coincident endpoints', () => {
    const { positions, ids } = nodes([10, 10], [10, 10])
    const edges: PickEdgeSpec[] = [{ key: 'loop', source: 0, target: 1, size: 4 }]
    const base = { positions, ids, edges, sizes: sizeAll(10), affine: IDENTITY, ratio: 1 }
    expect(pickEdgeAt({ ...base, px: 13, py: 10 })).toBe('loop')
    expect(pickEdgeAt({ ...base, px: 15, py: 10 })).toBeNull()
  })

  it('applies the affine (ySign flip) to both endpoints', () => {
    const { positions, ids } = nodes([0, 10], [100, 10])
    const edges: PickEdgeSpec[] = [{ key: 'e0', source: 0, target: 1, size: 4 }]
    const affine: ViewportAffine = { k: 1, tx: 0, ty: 0, ySign: -1 }
    const base = { positions, ids, edges, sizes: sizeAll(10), affine, ratio: 1 }
    expect(pickEdgeAt({ ...base, px: 50, py: -10 })).toBe('e0')  // flipped y
    expect(pickEdgeAt({ ...base, px: 50, py: 10 })).toBeNull()   // unflipped misses
  })

  it('a candidate set restricted to a subset still answers by paint order, not arrival order', () => {
    const { positions } = nodes([0, 0], [100, 0], [0, 1], [100, 1])
    const edges: PickEdgeSpec[] = [
      { key: 'under', source: 0, target: 1, size: 4 },
      { key: 'over', source: 2, target: 3, size: 4 },
    ]
    const base = { positions, edges, sizes: sizeAll(10), affine: IDENTITY, ratio: 1 }
    // Both edges cover (50, 0.5). Handed in REVERSE paint order, the later-drawn one must still
    // win — the grid emits candidates cell by cell, in no particular order.
    expect(pickEdgeAt({
      ...base, px: 50, py: 0.5, candidates: Int32Array.from([1, 0]), candidateCount: 2,
    })).toBe('over')
    // Only the first edge offered: the answer is that edge, not the globally-last one.
    expect(pickEdgeAt({
      ...base, px: 50, py: 0.5, candidates: Int32Array.from([0]), candidateCount: 1,
    })).toBe('under')
    // A repeated candidate (an edge stamped into two visited cells) is idempotent.
    expect(pickEdgeAt({
      ...base, px: 50, py: 0.5, candidates: Int32Array.from([1, 1, 0, 1]), candidateCount: 4,
    })).toBe('over')
  })

  it('count truncates a grow-only mirror tail', () => {
    const { positions } = nodes([0, 0], [100, 0])
    // A mirror sized for four nodes but describing two: the stale tail must not be scanned.
    const wide = new Float32Array(8)
    wide.set(positions)
    const ids = ['n0', 'n1', 'stale', 'stale']
    const sizes = Float32Array.from([10, 10, 10, 10])
    expect(pickNodeAt({ px: 0, py: 0, positions: wide, ids, sizes, affine: IDENTITY, ratio: 1, count: 2 }))
      .toBe('n0')
    // Without the count the stale zeroed tail wins the origin.
    expect(pickNodeAt({ px: 0, py: 0, positions: wide, ids, sizes, affine: IDENTITY, ratio: 1 }))
      .toBe('stale')
  })

  it('no edges answers null', () => {
    const { positions } = nodes([0, 0])
    expect(pickEdgeAt({
      px: 0, py: 0, positions, edges: [], sizes: sizeAll(10), affine: IDENTITY, ratio: 1,
    })).toBeNull()
  })
})
