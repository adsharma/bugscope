// The edge grid is an ACCELERATOR, never an authority: its only contract is that the candidate
// set it hands `pickEdgeAt` is a superset of every edge that could hit, so the grid-accelerated
// answer is identical to the full linear scan's. The full scan is therefore the oracle here, and
// the headline test is a randomized agreement sweep against it at a realistic scale.

import { describe, it, expect } from 'vitest'
import { buildEdgeGrid, queryEdgeGrid, TARGET_EDGES_PER_CELL } from './edgeGrid.ts'
import { pickEdgeAt, MIN_EDGE_THICKNESS } from './cpuPicking.ts'
import type { PickEdgeSpec } from './cpuPicking.ts'
import { ZOOM_TO_SIZE_RATIO } from '../render/settings.ts'
import type { ViewportAffine } from './labelFlex.ts'

const IDENTITY: ViewportAffine = { k: 1, tx: 0, ty: 0, ySign: 1 }

/** A deterministic LCG — the fixtures must be reproducible, and the house rule is no snapshots. */
function rng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

/**
 * A scale model of the app's picture: nodes scattered over a world box, ~5% hidden, plus edges.
 *
 * `linkSpan` decides HOW the edges connect. `Infinity` links uniformly random pairs — physically
 * unrealistic (a force layout pulls linked nodes to within roughly `linkDistance` of each other, so
 * drawn edges are SHORT) but the worst case for a spatial index, and therefore the fixture the
 * parity sweep runs on. A finite span links each node to another within that many world units,
 * which is what a settled layout actually looks like and what the candidate-size measurement has
 * to be taken against.
 */
function world(nodeCount: number, edgeCount: number, seed = 7, linkSpan = Infinity) {
  const random = rng(seed)
  const positions = new Float32Array(nodeCount * 2)
  const sizes = new Float32Array(nodeCount)
  for (let i = 0; i < nodeCount; i++) {
    positions[2 * i] = (random() - 0.5) * 2000
    positions[2 * i + 1] = (random() - 0.5) * 2000
    sizes[i] = random() < 0.05 ? 0 : 4 + random() * 12   // ~5% hidden
  }
  // Bucket the nodes by `linkSpan` so a "nearby" target is a lookup, not a scan.
  const buckets = new Map<string, number[]>()
  if (Number.isFinite(linkSpan)) {
    for (let i = 0; i < nodeCount; i++) {
      const key = `${Math.floor(positions[2 * i] / linkSpan)}:${Math.floor(positions[2 * i + 1] / linkSpan)}`
      const bucket = buckets.get(key)
      if (bucket) bucket.push(i)
      else buckets.set(key, [i])
    }
  }
  const edges: PickEdgeSpec[] = []
  for (let e = 0; e < edgeCount; e++) {
    const source = Math.floor(random() * nodeCount)
    let target = Math.floor(random() * nodeCount)
    if (Number.isFinite(linkSpan)) {
      const key = `${Math.floor(positions[2 * source] / linkSpan)}:${Math.floor(positions[2 * source + 1] / linkSpan)}`
      const bucket = buckets.get(key)
      if (bucket && bucket.length > 0) target = bucket[Math.floor(random() * bucket.length)]
    }
    edges.push({ key: `e${e}`, source, target, size: 1 + random() * 3 })
  }
  return { positions, sizes, edges, nodeCount }
}

function maxHalfWidth(edges: readonly PickEdgeSpec[], ratio: number): number {
  let maxSize = 1
  for (const edge of edges) if (edge.size > maxSize) maxSize = edge.size
  return Math.max(maxSize / ZOOM_TO_SIZE_RATIO(ratio), MIN_EDGE_THICKNESS)
}

describe('buildEdgeGrid / queryEdgeGrid', () => {
  it('agrees with the full linear scan on every random probe (the parity oracle)', () => {
    const { positions, sizes, edges, nodeCount } = world(600, 1800)
    const grid = buildEdgeGrid({ edges, positions, nodeCount })
    expect(grid).not.toBeNull()
    if (!grid) return
    const candidates = new Int32Array(grid.items.length)
    const radius = maxHalfWidth(edges, 1) / IDENTITY.k
    const random = rng(99)
    for (let probe = 0; probe < 500; probe++) {
      // Half the probes land anywhere in the world, half land ON an edge's midpoint — the answers
      // that actually exercise the hit maths.
      let px: number
      let py: number
      if (probe % 2 === 0) {
        px = (random() - 0.5) * 2200
        py = (random() - 0.5) * 2200
      } else {
        const edge = edges[Math.floor(random() * edges.length)]
        px = (positions[2 * edge.source] + positions[2 * edge.target]) / 2
        py = (positions[2 * edge.source + 1] + positions[2 * edge.target + 1]) / 2
      }
      const full = pickEdgeAt({ px, py, positions, edges, sizes, affine: IDENTITY, ratio: 1 })
      const n = queryEdgeGrid(grid, px, py, radius, candidates)
      const indexed = pickEdgeAt({
        px, py, positions, edges, sizes, affine: IDENTITY, ratio: 1,
        candidates, candidateCount: n,
      })
      expect(indexed).toBe(full)
    }
  })

  it('narrows the candidate set by orders of magnitude at fixture scale', () => {
    // 15k nodes / 43k edges is the "thicc" fixture the flame chart was taken at.
    const { positions, sizes, edges, nodeCount } = world(15_000, 43_000, 21, 60)
    const grid = buildEdgeGrid({ edges, positions, nodeCount })
    expect(grid).not.toBeNull()
    if (!grid) return
    const candidates = new Int32Array(grid.items.length)
    const radius = maxHalfWidth(edges, 1)
    const random = rng(5)
    let total = 0
    let worst = 0
    const probes = 400
    for (let probe = 0; probe < probes; probe++) {
      const px = (random() - 0.5) * 2000
      const py = (random() - 0.5) * 2000
      const n = queryEdgeGrid(grid, px, py, radius, candidates)
      total += n
      if (n > worst) worst = n
      // Spot-check parity while we are here — the accelerator must not change any answer.
      if (probe % 40 === 0) {
        expect(pickEdgeAt({
          px, py, positions, edges, sizes, affine: IDENTITY, ratio: 1,
          candidates, candidateCount: n,
        })).toBe(pickEdgeAt({ px, py, positions, edges, sizes, affine: IDENTITY, ratio: 1 }))
      }
    }
    const mean = total / probes
    // MEASURED on this fixture: mean 363, worst 570 candidates out of 43,000 edges — a 118x
    // narrowing — from 76,146 stamps, i.e. 1.77 cells per edge, which is the DDA rasterization
    // earning its keep (an AABB stamp on the same fixture measured a mean of 7,093).
    // The bounds below are the measurement with headroom, not a restatement of it.
    expect(mean).toBeLessThan(TARGET_EDGES_PER_CELL * 40)
    expect(worst).toBeLessThan(edges.length / 40)
    expect(grid.items.length).toBeLessThan(edges.length * 4)
    expect(sizes.length).toBe(nodeCount)
  })

  it('a long edge is found from anywhere along it, not just near its endpoints', () => {
    // The DDA rasterization is what makes this work: a segment crossing the world is stamped into
    // every cell it passes through, so a probe in the middle of it still sees it. (An endpoint-only
    // index — the naive thing — would answer null for every probe here but the two outermost.)
    const positions = Float32Array.from([-500, 0, 500, 0])
    const sizes = Float32Array.from([5, 5])
    const edges: PickEdgeSpec[] = [{ key: 'long', source: 0, target: 1, size: 4 }]
    const grid = buildEdgeGrid({ edges, positions, nodeCount: 2, targetPerCell: 1 })
    expect(grid).not.toBeNull()
    if (!grid) return
    const candidates = new Int32Array(grid.items.length)
    for (const x of [-450, -200, 0, 200, 450]) {
      const n = queryEdgeGrid(grid, x, 0, 4, candidates)
      expect(pickEdgeAt({
        px: x, py: 0, positions, edges, sizes, affine: IDENTITY, ratio: 1,
        candidates, candidateCount: n,
      })).toBe('long')
    }
  })

  it('degenerate inputs answer null instead of building nonsense', () => {
    expect(buildEdgeGrid({ edges: [], positions: new Float32Array(0), nodeCount: 0 })).toBeNull()
    expect(buildEdgeGrid({
      edges: [{ key: 'e', source: 0, target: 1, size: 1 }],
      positions: new Float32Array(4),
      nodeCount: 0,
    })).toBeNull()
    // Every node stacked on one point: a zero extent must still produce a usable single cell.
    const grid = buildEdgeGrid({
      edges: [{ key: 'e', source: 0, target: 1, size: 1 }],
      positions: Float32Array.from([3, 3, 3, 3]),
      nodeCount: 2,
    })
    expect(grid).not.toBeNull()
    if (!grid) return
    const out = new Int32Array(8)
    expect(queryEdgeGrid(grid, 3, 3, 2, out)).toBeGreaterThan(0)
  })

  it('an out-of-range endpoint index is skipped rather than corrupting the lattice', () => {
    const grid = buildEdgeGrid({
      edges: [
        { key: 'ok', source: 0, target: 1, size: 1 },
        { key: 'dangling', source: 0, target: 99, size: 1 },
      ],
      positions: Float32Array.from([0, 0, 10, 0]),
      nodeCount: 2,
    })
    expect(grid).not.toBeNull()
    if (!grid) return
    const out = new Int32Array(16)
    const n = queryEdgeGrid(grid, 5, 0, 2, out)
    for (let i = 0; i < n; i++) expect(out[i]).toBe(0)
  })

  it('a full output buffer truncates instead of overflowing', () => {
    const { positions, edges, nodeCount } = world(200, 900, 3)
    const grid = buildEdgeGrid({ edges, positions, nodeCount })
    expect(grid).not.toBeNull()
    if (!grid) return
    const tiny = new Int32Array(4)
    expect(queryEdgeGrid(grid, 0, 0, 200, tiny)).toBeLessThanOrEqual(4)
  })
})
