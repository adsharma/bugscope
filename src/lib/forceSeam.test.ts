import { describe, it, expect } from 'vitest'
import {
  bboxCovers,
  cloneBBox,
  positionsBBox,
  toBandForceInput,
  toForceGraphInput,
  writeBBoxFromExtent,
  writePositions,
  type MutablePosition,
} from './forceSeam.ts'
import { BarnesHutKernel } from './sage/force/backends/ts/barnesHut.ts'
import { buildIndex, buildCSR } from './sage/force/core/graph.ts'
import type { ForceParams } from './sage/force/core/types.ts'
import type { GraphNode, NormalizedGraphData } from '../types/graph.ts'

// NOTE: nothing here may import 'sigma' (or GraphView, which does). The sigma root entry
// evaluates WebGL2RenderingContext at module scope and throws in a node environment.

const PARAMS: ForceParams = {
  charge: -30, linkDistance: 40, linkStrength: 1,
  center: [0, 0], centerStrength: 0.05, velocityDecay: 0.4, dt: 1, theta: 0.9,
}

function node(id: string): GraphNode {
  return { id, name: id, label: 'Row' }
}

function graph(ids: string[], links: Array<[string, string]>): NormalizedGraphData {
  return {
    nodes: ids.map(node),
    links: links.map(([source, target]) => ({ source, target, label: 'rel' })),
  }
}

describe('toForceGraphInput', () => {
  it('projects nodes and links one for one, in bugscope insertion order', () => {
    const input = toForceGraphInput(graph(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]))

    expect(input.nodes).toEqual([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
    expect(input.edges).toEqual([
      { source: 'a', target: 'b' },
      { source: 'b', target: 'c' },
    ])
  })

  it('leaves weight unset so every edge takes the kernel default of 1', () => {
    const input = toForceGraphInput(graph(['a', 'b'], [['a', 'b']]))
    expect(input.edges[0].weight).toBeUndefined()

    const csr = buildCSR(input, buildIndex(input))
    expect(Array.from(csr.weights)).toEqual([1, 1])   // one entry per direction
  })

  // The builder deliberately does NOT pre-filter. Each of these asserts the KERNEL's handling,
  // which is the thing the builder is trusting.
  it('passes self-loops through, and the kernel drops them', () => {
    const input = toForceGraphInput(graph(['a', 'b'], [['a', 'a'], ['a', 'b']]))
    expect(input.edges).toHaveLength(2)

    const csr = buildCSR(input, buildIndex(input))
    expect(csr.edgeCount).toBe(1)
    expect(Array.from(csr.degree)).toEqual([1, 1])
  })

  it('passes parallel edges through, and the kernel collapses them with summed weight', () => {
    const input = toForceGraphInput(graph(['a', 'b'], [['a', 'b'], ['a', 'b'], ['b', 'a']]))
    expect(input.edges).toHaveLength(3)

    const csr = buildCSR(input, buildIndex(input))
    expect(csr.edgeCount).toBe(1)
    expect(Array.from(csr.weights)).toEqual([3, 3])   // 1 + 1 + 1, both directions
  })

  it('passes dangling endpoints through, and the kernel drops them', () => {
    const input = toForceGraphInput(graph(['a', 'b'], [['a', 'ghost'], ['a', 'b']]))
    expect(input.edges).toHaveLength(2)

    const csr = buildCSR(input, buildIndex(input))
    expect(csr.edgeCount).toBe(1)
  })

  it('passes duplicate node ids through, and the kernel collapses them to one dense slot', () => {
    const input = toForceGraphInput(graph(['a', 'b', 'a'], []))
    expect(input.nodes).toHaveLength(3)

    const index = buildIndex(input)
    expect(index.count).toBe(2)
    expect(index.ids).toEqual(['a', 'b'])
  })

  it('builds a kernel that steps, straight off the projection', () => {
    const input = toForceGraphInput(graph(['a', 'b', 'c'], [['a', 'b'], ['b', 'c'], ['c', 'a']]))
    const kernel = new BarnesHutKernel()
    kernel.init(input, PARAMS, 42)

    expect(kernel.count).toBe(3)
    const before = Array.from(kernel.positions())
    kernel.step(1)
    expect(Array.from(kernel.positions())).not.toEqual(before)
  })
})

describe('toBandForceInput', () => {
  // A band graph in miniature: two coarse discs, three fine nodes, one expander, with the
  // aggregate coarse edges alongside the fine ones.
  const band = graph(
    ['C0', 'C1', 'a', 'b', 'c', '__x'],
    [['C0', 'C1'], ['a', 'b'], ['b', 'c'], ['a', '__x']],
  )
  const isCoarse = (id: string) => id.startsWith('C')

  it('drops the coarse nodes and every link that touches one (their aggregates)', () => {
    const input = toBandForceInput(band, isCoarse)

    expect(input.nodes).toEqual([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: '__x' }])
    expect(input.edges.every(edge => !isCoarse(edge.source) && !isCoarse(edge.target))).toBe(true)
  })

  it('keeps fine-fine links and expander links intact', () => {
    const input = toBandForceInput(band, isCoarse)

    expect(input.edges).toEqual([
      { source: 'a', target: 'b' },
      { source: 'b', target: 'c' },
      { source: 'a', target: '__x' },
    ])
  })

  it('is a plain passthrough when the predicate never fires', () => {
    const data = graph(['a', 'b'], [['a', 'b']])
    expect(toBandForceInput(data, () => false)).toEqual(toForceGraphInput(data))
  })
})

// The port's single most dangerous seam: kernel arrays are in LEXICAL id order, sigma iterates
// in INSERTION order. This fixture's insertion order deliberately disagrees with both the
// lexical order and (via the uppercase 'A') with a case-insensitive reading of it.
const SCRAMBLED_IDS = ['b', 'a', 'c', 'A']

describe('id <-> dense index seam', () => {
  it('orders dense indices lexically, not by insertion', () => {
    const input = toForceGraphInput(graph(SCRAMBLED_IDS, []))
    const { ids } = buildIndex(input)

    expect(ids).not.toEqual(SCRAMBLED_IDS)
    expect(ids).toEqual(['A', 'a', 'b', 'c'])              // uppercase sorts first
    expect(ids).toEqual([...ids].sort())
  })

  it('round-trips every id through indexOf', () => {
    const input = toForceGraphInput(graph(SCRAMBLED_IDS, [['b', 'a'], ['c', 'A']]))
    const { ids, indexOf } = buildIndex(input)

    for (const id of SCRAMBLED_IDS) {
      expect(ids[indexOf(id)]).toBe(id)
    }
    expect(indexOf('nope')).toBe(-1)
  })

  it('agrees with the kernel that the graph was built from', () => {
    const input = toForceGraphInput(graph(SCRAMBLED_IDS, [['b', 'a'], ['c', 'A']]))
    const { ids } = buildIndex(input)
    const kernel = new BarnesHutKernel()
    kernel.init(input, PARAMS, 42)

    // The hook derives `ids` by calling buildIndex itself; that is only sound because the
    // kernel used the very same deterministic function internally.
    expect(kernel.count).toBe(ids.length)
    for (let i = 0; i < ids.length; i++) {
      expect(kernel.indexOf(ids[i])).toBe(i)
    }
  })

  it('writes positions back onto the node the id names, not the node in that slot', () => {
    const input = toForceGraphInput(graph(SCRAMBLED_IDS, [['b', 'a'], ['c', 'A'], ['a', 'c']]))
    const { ids } = buildIndex(input)
    const kernel = new BarnesHutKernel()
    kernel.init(input, PARAMS, 42)
    kernel.step(1)

    const positions = kernel.positions()
    const byId = new Map<string, MutablePosition>(SCRAMBLED_IDS.map(id => [id, { x: 0, y: 0 }]))
    writePositions(positions, ids, byId)

    // Every node landed on ITS OWN dense slot.
    for (const id of SCRAMBLED_IDS) {
      const slot = kernel.indexOf(id)
      expect(byId.get(id)).toEqual({ x: positions[2 * slot], y: positions[2 * slot + 1] })
    }

    // And the mapping is genuinely by id: reading dense order as insertion order would have
    // put slot 0 ('A') onto 'b'. Assert that did NOT happen.
    expect(byId.get('b')).not.toEqual({ x: positions[0], y: positions[1] })
    expect(byId.get('A')).toEqual({ x: positions[0], y: positions[1] })
  })

  it('skips dense slots with no matching node instead of writing past the map', () => {
    const ids = ['a', 'b', 'c']
    const byId = new Map<string, MutablePosition>([['b', { x: -1, y: -1 }]])
    writePositions(Float32Array.from([1, 2, 3, 4, 5, 6]), ids, byId)

    expect(byId.size).toBe(1)
    expect(byId.get('b')).toEqual({ x: 3, y: 4 })
  })

  it('keeps a pinned node exactly where it was pinned across a step', () => {
    const input = toForceGraphInput(graph(SCRAMBLED_IDS, [['b', 'a'], ['c', 'A']]))
    const { ids } = buildIndex(input)
    const kernel = new BarnesHutKernel()
    kernel.init(input, PARAMS, 42)

    kernel.pin(kernel.indexOf('c'), 12.5, -7.25)
    kernel.step(1)

    const byId = new Map<string, MutablePosition>(SCRAMBLED_IDS.map(id => [id, { x: 0, y: 0 }]))
    writePositions(kernel.positions(), ids, byId)
    expect(byId.get('c')).toEqual({ x: 12.5, y: -7.25 })
  })
})

describe('positionsBBox', () => {
  it('scales the extent about its own center', () => {
    const bbox = positionsBBox(Float32Array.from([0, 0, 10, 20]), 2)
    expect(bbox).toEqual({ x: [-5, 15], y: [-10, 30] })
  })

  it('returns the plain extent at padding 1', () => {
    expect(positionsBBox(Float32Array.from([-4, 2, 6, 12]), 1)).toEqual({ x: [-4, 6], y: [2, 12] })
  })

  it('never returns a collapsed axis', () => {
    // One node, and a row of nodes sharing a y — both would make sigma's normalization divide
    // by zero if the box were taken literally.
    expect(positionsBBox(Float32Array.from([5, 5]), 1)).toEqual({ x: [4, 6], y: [4, 6] })
    expect(positionsBBox(Float32Array.from([0, 3, 10, 3]), 1)).toEqual({ x: [0, 10], y: [2, 4] })
  })

  it('falls back to a unit box for an empty graph', () => {
    expect(positionsBBox(new Float32Array(0), 2)).toEqual({ x: [-1, 1], y: [-1, 1] })
  })
})

describe('writeBBoxFromExtent — the pin arithmetic, without a scan', () => {
  const extentOf = (positions: number[]) => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, count = 0
    for (let i = 0; i + 1 < positions.length; i += 2) {
      minX = Math.min(minX, positions[i]); maxX = Math.max(maxX, positions[i])
      minY = Math.min(minY, positions[i + 1]); maxY = Math.max(maxY, positions[i + 1])
      count += 1
    }
    return { minX, maxX, minY, maxY, count }
  }

  it('agrees with positionsBBox over the same points, at several paddings', () => {
    // The frame's assembly accumulates the extent while it places nodes; this is the oracle that the
    // arithmetic on top of it is the SAME box the old per-frame scan produced.
    const cases = [[0, 0, 10, 20], [-4, 2, 6, 12], [5, 5], [0, 3, 10, 3], []]
    for (const points of cases) {
      for (const padding of [1, 1.05, 2]) {
        const scanned = positionsBBox(Float32Array.from(points), padding)
        const written = writeBBoxFromExtent(extentOf(points), padding, { x: [0, 0], y: [0, 0] })
        expect(written).toEqual(scanned)
      }
    }
  })

  it('writes into the caller\'s box and returns it (zero-alloc for the coverage test)', () => {
    const out = { x: [0, 0] as [number, number], y: [0, 0] as [number, number] }
    const returned = writeBBoxFromExtent(extentOf([0, 0, 10, 20]), 1, out)
    expect(returned).toBe(out)
    expect(out).toEqual({ x: [0, 10], y: [0, 20] })
    // Re-used for a second padding without allocating a thing.
    writeBBoxFromExtent(extentOf([0, 0, 10, 20]), 2, out)
    expect(out).toEqual({ x: [-5, 15], y: [-10, 30] })
  })

  it('falls back to the unit box for count 0 — a frame with no honest extent must not pin one', () => {
    expect(writeBBoxFromExtent({ minX: 0, maxX: 0, minY: 0, maxY: 0, count: 0 }, 2, { x: [0, 0], y: [0, 0] }))
      .toEqual({ x: [-1, 1], y: [-1, 1] })
  })
})

describe('cloneBBox', () => {
  it('copies the numbers into a fresh object — a PINNED box may never be scratch', () => {
    // The renderer stores a pinned bbox BY REFERENCE (setViewFrame), so the frame clones its scratch
    // before pinning; a later scratch write must not move the pinned frame.
    const scratch = { x: [0, 10] as [number, number], y: [0, 20] as [number, number] }
    const pinned = cloneBBox(scratch)
    expect(pinned).toEqual(scratch)
    expect(pinned).not.toBe(scratch)
    scratch.x[0] = -999
    expect(pinned.x[0]).toBe(0)
  })
})

describe('bboxCovers', () => {
  const outer = { x: [-10, 10] as [number, number], y: [-10, 10] as [number, number] }

  it('accepts a box inside, and a box exactly on the edge', () => {
    expect(bboxCovers(outer, { x: [-5, 5], y: [-5, 5] })).toBe(true)
    expect(bboxCovers(outer, outer)).toBe(true)
  })

  it('rejects an overflow on any single side', () => {
    expect(bboxCovers(outer, { x: [-11, 5], y: [-5, 5] })).toBe(false)
    expect(bboxCovers(outer, { x: [-5, 11], y: [-5, 5] })).toBe(false)
    expect(bboxCovers(outer, { x: [-5, 5], y: [-11, 5] })).toBe(false)
    expect(bboxCovers(outer, { x: [-5, 5], y: [-5, 11] })).toBe(false)
  })

  it('is what keeps the pinned frame grow-only as a layout relaxes', () => {
    // A settling layout expands well past its initial extent, so the initial pin is re-checked
    // every frame and only widened when the nodes would otherwise be drawn outside the frame.
    const start = Float32Array.from([-1, -1, 1, 1])
    const grown = Float32Array.from([-40, -40, 40, 40])
    const pinned = positionsBBox(start, 2)

    expect(bboxCovers(pinned, positionsBBox(start, 1))).toBe(true)
    expect(bboxCovers(pinned, positionsBBox(grown, 1))).toBe(false)
    expect(bboxCovers(positionsBBox(grown, 1.5), positionsBBox(grown, 1))).toBe(true)
  })
})
