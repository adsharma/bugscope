import { describe, it, expect } from 'vitest'
import { BarnesHutKernel } from '../sage/force/backends/ts/barnesHut.ts'
import type { ForceParams, GraphInput } from '../sage/force/core/types.ts'
import { buildIndex } from '../sage/force/core/graph.ts'
import { ANTIGRAVITY_RING_DEFAULT, ANTIGRAVITY_SELF_S, buildAntigravityField, createAntigravityField } from './field.ts'
import { ORBIT_PAD_DEFAULT, buildParentOrbit, getMoreNodeId, type ParentOrbit } from './orbit.ts'
import type { DisclosureReader } from './disclosure.ts'

/** A fixed disclosure reading, for testing the field at a frozen q. */
const frozen = (qs: Record<string, number>, kicks: Record<string, number> = {}): DisclosureReader => ({
  q: (id: string) => qs[id] ?? 0,
  kick: (id: string) => kicks[id] ?? 0,
})

const ring = (parentId: string, ids: string[], capacity = 9): ParentOrbit =>
  buildParentOrbit({ parentId, ranking: ids, sizeOf: () => 1, capacity })

/** buildIndex order — LEXICAL, which is the contract this module is written against. */
const denseIndex = (ids: string[]) => buildIndex({ nodes: ids.map(id => ({ id })), edges: [] })

describe('buildAntigravityField', () => {
  it('writes in DENSE order, not orbit order', () => {
    // Lexically: c0 < c1 < p — so the parent is the LAST slot, not the first.
    const index = denseIndex(['p', 'c1', 'c0'])
    expect(index.ids).toEqual(['c0', 'c1', 'p'])
    const orbit = ring('p', ['c0', 'c1'])
    const field = buildAntigravityField({
      count: index.count, indexOf: index.indexOf, orbits: [orbit], state: frozen({ p: 1 }),
    })
    expect(field.radial.parentIndex[0]).toBe(2)
    expect(field.radial.parentIndex[1]).toBe(2)
    expect(field.radial.parentIndex[2]).toBe(-1)
    expect(field.collideMul[2]).toBeCloseTo(orbit.hostS, 5)
  })

  it('leaves every node the kernel defaults name nothing about', () => {
    const index = denseIndex(['lonely', 'p', 'c0'])
    const field = buildAntigravityField({
      count: index.count, indexOf: index.indexOf, orbits: [ring('p', ['c0'])], state: frozen({ p: 0.5 }),
    })
    const lonely = index.indexOf('lonely')
    expect(field.collideMul[lonely]).toBe(1)
    expect(field.chargeMul[lonely]).toBe(1)
    expect(field.radial.parentIndex[lonely]).toBe(-1)
    expect(field.radial.angle[lonely]).toBe(0)
  })

  it('makes a dormant child claim nothing and repel nobody', () => {
    const index = denseIndex(['p', 'c0', 'c1'])
    const field = buildAntigravityField({
      count: index.count, indexOf: index.indexOf, orbits: [ring('p', ['c0', 'c1'])], state: frozen({ p: 0 }),
    })
    for (const id of ['c0', 'c1']) {
      const slot = index.indexOf(id)
      expect(field.collideMul[slot]).toBe(0)
      expect(field.chargeMul[slot]).toBe(0)
      expect(field.radial.parentIndex[slot]).toBe(index.indexOf('p'))   // still has a ring slot
    }
    // A collapsed host is a unit disk — S_self, not its packed subtree.
    expect(field.collideMul[index.indexOf('p')]).toBe(ANTIGRAVITY_SELF_S)
  })

  it('lerps the host footprint from S_self to S_pack across q', () => {
    const index = denseIndex(['p', 'c0', 'c1', 'c2', 'c3'])
    const orbit = ring('p', ['c0', 'c1', 'c2', 'c3'])
    expect(orbit.hostS).toBeCloseTo(2 * ORBIT_PAD_DEFAULT, 12)         // sqrt(4)·pad
    for (const q of [0, 0.25, 0.5, 0.75, 1]) {
      const field = buildAntigravityField({
        count: index.count, indexOf: index.indexOf, orbits: [orbit], state: frozen({ p: q }),
      })
      expect(field.collideMul[index.indexOf('p')]).toBeCloseTo(1 + (orbit.hostS - 1) * q, 5)
      expect(field.collideMul[index.indexOf('c0')]).toBeCloseTo(q, 6)
      expect(field.chargeMul[index.indexOf('c0')]).toBeCloseTo(q, 6)
    }
  })

  it('turns the kick into the host charge multiplier, and only the host', () => {
    const index = denseIndex(['p', 'c0'])
    const field = buildAntigravityField({
      count: index.count,
      indexOf: index.indexOf,
      orbits: [ring('p', ['c0'])],
      state: frozen({ p: 1 }, { p: 0.75 }),
    })
    expect(field.chargeMul[index.indexOf('p')]).toBeCloseTo(1.75, 6)
    expect(field.chargeMul[index.indexOf('c0')]).toBeCloseTo(1, 6)
  })

  it('copies the seat angles through unchanged', () => {
    const index = denseIndex(['p', 'c0', 'c1', 'c2'])
    const orbit = ring('p', ['c0', 'c1', 'c2'])
    const field = buildAntigravityField({
      count: index.count, indexOf: index.indexOf, orbits: [orbit], state: frozen({ p: 1 }),
    })
    for (const seat of orbit.seats) {
      expect(field.radial.angle[index.indexOf(seat.id)]).toBeCloseTo(seat.angle, 5)
    }
  })

  it('COMPOSES: a disclosing child is gated by its parent AND grown by its own q', () => {
    const index = denseIndex(['p', 'mid', 'g0', 'g1'])
    const outer = ring('p', ['mid'])
    const inner = ring('mid', ['g0', 'g1'])
    const state = frozen({ p: 0.5, mid: 1 })
    const forward = buildAntigravityField({ count: index.count, indexOf: index.indexOf, orbits: [outer, inner], state })
    const mid = index.indexOf('mid')
    expect(forward.collideMul[mid]).toBeCloseTo(0.5 * inner.hostS, 5)
    expect(forward.chargeMul[mid]).toBeCloseTo(0.5, 5)
    expect(forward.collideMul[index.indexOf('g0')]).toBeCloseTo(1, 5)   // mid is fully open

    // Multiplicative, so visiting order cannot change the answer.
    const backward = buildAntigravityField({ count: index.count, indexOf: index.indexOf, orbits: [inner, outer], state })
    expect([...backward.collideMul]).toEqual([...forward.collideMul])
    expect([...backward.chargeMul]).toEqual([...forward.chargeMul])
  })

  it('skips a ring whose host the kernel does not hold', () => {
    const index = denseIndex(['c0', 'c1'])                            // the parent is not in the graph
    const field = buildAntigravityField({
      count: index.count, indexOf: index.indexOf, orbits: [ring('p', ['c0', 'c1'])], state: frozen({ p: 1 }),
    })
    expect([...field.collideMul]).toEqual([1, 1])
    expect([...field.radial.parentIndex]).toEqual([-1, -1])
  })

  it('skips a seat the kernel does not hold, keeping the rest of the ring', () => {
    const index = denseIndex(['p', 'c0'])
    const field = buildAntigravityField({
      count: index.count, indexOf: index.indexOf, orbits: [ring('p', ['c0', 'ghost'])], state: frozen({ p: 1 }),
    })
    expect(field.radial.parentIndex[index.indexOf('c0')]).toBe(index.indexOf('p'))
    expect(field.count).toBe(2)
  })

  it('gives the remainder body a slot like any other seat', () => {
    const ids = Array.from({ length: 30 }, (_, i) => `c${String(i).padStart(3, '0')}`)
    const orbit = ring('p', ids)
    const index = denseIndex(['p', ...ids, orbit.remainderId!])
    const field = buildAntigravityField({
      count: index.count, indexOf: index.indexOf, orbits: [orbit], state: frozen({ p: 1 }),
    })
    const remainder = index.indexOf(getMoreNodeId('p', 1))
    expect(field.radial.parentIndex[remainder]).toBe(index.indexOf('p'))
    expect(field.collideMul[remainder]).toBeCloseTo(1, 5)
    // A child NOT seated on this page is untouched: no ring slot, kernel defaults.
    const hidden = index.indexOf('c020')
    expect(field.radial.parentIndex[hidden]).toBe(-1)
    expect(field.collideMul[hidden]).toBe(1)
  })

  it('reuses its buffers, grows only, and keeps the radial object identity', () => {
    const field = createAntigravityField()
    const small = denseIndex(['p', 'c0'])
    const radial = field.radial
    buildAntigravityField({ count: small.count, indexOf: small.indexOf, orbits: [ring('p', ['c0'])], state: frozen({ p: 1 }) }, field)
    const firstArrays = field.collideMul
    buildAntigravityField({ count: small.count, indexOf: small.indexOf, orbits: [ring('p', ['c0'])], state: frozen({ p: 0.5 }) }, field)
    expect(field.collideMul).toBe(firstArrays)                        // steady state: no allocation
    expect(field.radial).toBe(radial)

    const big = denseIndex(['p', 'c0', 'c1', 'c2'])
    buildAntigravityField({ count: big.count, indexOf: big.indexOf, orbits: [ring('p', ['c0', 'c1', 'c2'])], state: frozen({ p: 1 }) }, field)
    expect(field.collideMul).not.toBe(firstArrays)                    // grew
    expect(field.radial).toBe(radial)                                 // ...without swapping the object
    expect(field.collideMul.length).toBeGreaterThanOrEqual(4)

    // Shrinking reuses the big buffers and only the first `count` slots are meaningful.
    buildAntigravityField({ count: small.count, indexOf: small.indexOf, orbits: [ring('p', ['c0'])], state: frozen({ p: 1 }) }, field)
    expect(field.count).toBe(2)
    expect(field.collideMul.length).toBeGreaterThan(field.count)
  })

  it('is a pure function of its inputs — same inputs, same arrays', () => {
    const index = denseIndex(['p', 'c0', 'c1'])
    const input = { count: index.count, indexOf: index.indexOf, orbits: [ring('p', ['c0', 'c1'])], state: frozen({ p: 0.4 }) }
    const a = buildAntigravityField(input)
    const b = buildAntigravityField(input)
    expect([...a.collideMul]).toEqual([...b.collideMul])
    expect([...a.chargeMul]).toEqual([...b.chargeMul])
    expect([...a.radial.angle]).toEqual([...b.radial.angle])
  })

  it('carries the radial scalars, defaults included', () => {
    const index = denseIndex(['p'])
    const plain = buildAntigravityField({ count: 1, indexOf: index.indexOf, orbits: [], state: frozen({}) })
    expect(plain.radial.ring).toBe(ANTIGRAVITY_RING_DEFAULT)
    expect(plain.radial.strength).toBeGreaterThan(0)
    const tuned = buildAntigravityField({ count: 1, indexOf: index.indexOf, orbits: [], state: frozen({}), strength: 0.2, ring: 1.9 })
    expect(tuned.radial.strength).toBe(0.2)
    expect(tuned.radial.ring).toBe(1.9)
  })

  it('matches the ForceParams shapes the kernel declares', () => {
    const index = denseIndex(['p', 'c0'])
    const field = buildAntigravityField({ count: index.count, indexOf: index.indexOf, orbits: [ring('p', ['c0'])], state: frozen({ p: 1 }) })
    const params: Partial<ForceParams> = {
      collideMul: field.collideMul,
      chargeMul: field.chargeMul,
      radial: field.radial,
    }
    expect(params.radial?.parentIndex).toBeInstanceOf(Int32Array)
    expect(params.radial?.angle).toBeInstanceOf(Float32Array)
    expect(params.collideMul).toBeInstanceOf(Float32Array)
  })
})

// THE CENTRAL CLAIM, against the real kernel (ts-bh, node, no browser): q alone — through nothing
// but collideMul / chargeMul / radial — moves nine children from ON their parent to a legible ring
// around it, at the radius applyRadial's own formula predicts.
describe('kernel integration', () => {
  const CHILDREN = Array.from({ length: 9 }, (_, i) => `c${i}`)
  const COLLIDE_RADIUS = 10
  const RING = 1.4
  const ORBIT = buildParentOrbit({ parentId: 'p', ranking: CHILDREN, sizeOf: () => 1, capacity: 9 })

  function settle(q: number, centerStrength: number, steps = 1200) {
    const graph: GraphInput = { nodes: [{ id: 'p' }, ...CHILDREN.map(id => ({ id }))], edges: [] }
    const kernel = new BarnesHutKernel()
    const params: ForceParams = {
      charge: -10, linkDistance: 30, linkStrength: 1, center: [0, 0], centerStrength,
      collideRadius: COLLIDE_RADIUS, velocityDecay: 0.4, dt: 1, theta: 0.9,
      alpha: 1, alphaDecay: 0.0228, alphaMin: 0.001, alphaTarget: 0.3,
    }
    kernel.init(graph, params, 1)
    const field = buildAntigravityField({
      count: kernel.count, indexOf: kernel.indexOf, orbits: [ORBIT], state: frozen({ p: q }),
      strength: 0.6, ring: RING,
    })
    params.collideMul = field.collideMul
    params.chargeMul = field.chargeMul
    params.radial = field.radial
    kernel.step(steps)
    return { kernel, params }
  }

  function measure(kernel: BarnesHutKernel) {
    const pos = kernel.positions()
    const pi = kernel.indexOf('p')
    const px = pos[2 * pi], py = pos[2 * pi + 1]
    const radii = CHILDREN.map(id => {
      const i = kernel.indexOf(id)
      return Math.hypot(pos[2 * i] - px, pos[2 * i + 1] - py)
    })
    let minChildGap = Infinity
    for (let a = 0; a < CHILDREN.length; a++) {
      for (let b = a + 1; b < CHILDREN.length; b++) {
        const ia = kernel.indexOf(CHILDREN[a]), ib = kernel.indexOf(CHILDREN[b])
        minChildGap = Math.min(minChildGap, Math.hypot(pos[2 * ia] - pos[2 * ib], pos[2 * ia + 1] - pos[2 * ib + 1]))
      }
    }
    const rMean = radii.reduce((sum, r) => sum + r, 0) / radii.length
    return { rMean, minChildGap, rSpread: Math.max(...radii) - Math.min(...radii) }
  }

  /** The radius applyRadial aims at: collideRadius · collideMul[parent] · ring. */
  const target = (q: number) => COLLIDE_RADIUS * (1 + (ORBIT.hostS - 1) * q) * RING

  it('tracks the ring formula across q, with the app default centering', () => {
    // Measured with centerStrength 0.05 (useForceLayout's DEFAULT_PARAMS): the centre spring pulls
    // the children very slightly INSIDE the ring the radial force aims at.
    const expected = [13.815, 24.451, 34.912, 45.319, 55.700]
    const qs = [0, 0.25, 0.5, 0.75, 1]
    qs.forEach((q, i) => {
      const { rMean, rSpread } = measure(settle(q, 0.05).kernel)
      expect(rMean).toBeCloseTo(expected[i], 1)
      expect(Math.abs(rMean / target(q) - 1)).toBeLessThan(0.06)
      expect(rSpread).toBeLessThan(0.5)                          // a RING, not a blob
    })
    // Strictly increasing: more disclosure, wider ring, every step of the way.
    const radii = qs.map(q => measure(settle(q, 0.05).kernel).rMean)
    for (let i = 1; i < radii.length; i++) expect(radii[i]).toBeGreaterThan(radii[i - 1])
    expect(radii[4] / radii[0]).toBeCloseTo(ORBIT.hostS, 0)      // the full lerp, 1 → S_pack
  })

  it('tracks it from the other side with no centering force at all', () => {
    // Without the centre spring the same ring settles just OUTSIDE the formula — the two
    // configurations bracket it, which is the honest statement of how tightly it holds.
    const expected = [14.897, 26.394, 37.716, 48.983, 60.226]
    ;[0, 0.25, 0.5, 0.75, 1].forEach((q, i) => {
      const { rMean } = measure(settle(q, 0).kernel)
      expect(rMean).toBeCloseTo(expected[i], 1)
      expect(rMean).toBeGreaterThan(target(q))
      expect(Math.abs(rMean / target(q) - 1)).toBeLessThan(0.07)
    })
  })

  it('keeps the children off each other with ~2× the margin collision alone demands', () => {
    const expected = [9.118, 16.518, 23.718, 30.861, 37.971]
    ;[0, 0.25, 0.5, 0.75, 1].forEach((q, i) => {
      const { minChildGap } = measure(settle(q, 0.05).kernel)
      expect(minChildGap).toBeCloseTo(expected[i], 1)
      // The floor the collision force alone would enforce: rad·mul[i] + rad·mul[j] = 2·R·q.
      expect(minChildGap).toBeGreaterThanOrEqual(2 * COLLIDE_RADIUS * q)
      if (q > 0) expect(minChildGap / (2 * COLLIDE_RADIUS * q)).toBeGreaterThan(1.8)
    })
  })

  it('holds still when warm: no jitter over 300 frames at alphaTarget 0.3', () => {
    for (const q of [0, 0.5, 1]) {
      const { kernel } = settle(q, 0.05)
      const before = kernel.positions()
      kernel.step(300)
      const after = kernel.positions()
      let maxMove = 0
      for (let i = 0; i < after.length; i += 2) {
        maxMove = Math.max(maxMove, Math.hypot(after[i] - before[i], after[i + 1] - before[i + 1]))
      }
      expect(kernel.alpha).toBeCloseTo(0.3, 6)                   // still warm, deliberately
      expect(maxMove).toBeLessThan(0.01 * target(q))             // measured: exactly 0
    }
  })

  it('FINDING: a dormant ring is nearly, but not entirely, invisible', () => {
    // Nine dormant children (q=0) are not charge SOURCES — chargeMul 0 — and claim no collision
    // disk of their own. They are still BODIES, though, and applyCollision separates a pair at
    // rad·mul[i] + rad·mul[j]: against a bystander of multiplier 1 that is 10, not 0. So a dormant
    // child cannot be shoved inside a neighbour's disk, and the neighbour feels it when it tries.
    // Measured below: a bystander sits 20.73 from the parent with a dormant ring present and 20.00
    // without — 3.7%, and the residual is that collision term (plus Barnes-Hut re-approximating a
    // tree with ten bodies in it instead of two). Pre-spawning is cheap, not free; A2 should not
    // read "dormant" as "absent from the sim".
    const withChildren: GraphInput = {
      nodes: [{ id: 'p' }, { id: 'z' }, ...CHILDREN.map(id => ({ id }))],
      edges: [],
    }
    const bare: GraphInput = { nodes: [{ id: 'p' }, { id: 'z' }], edges: [] }
    const run = (graph: GraphInput, orbits: ParentOrbit[]) => {
      const kernel = new BarnesHutKernel()
      const params: ForceParams = {
        charge: -10, linkDistance: 30, linkStrength: 1, center: [0, 0], centerStrength: 0.05,
        collideRadius: COLLIDE_RADIUS, velocityDecay: 0.4, dt: 1, theta: 0.9,
        alpha: 1, alphaDecay: 0.0228, alphaMin: 0.001, alphaTarget: 0.3,
      }
      kernel.init(graph, params, 1)
      const field = buildAntigravityField({
        count: kernel.count, indexOf: kernel.indexOf, orbits, state: frozen({ p: 0 }),
        strength: 0.6, ring: RING,
      })
      params.collideMul = field.collideMul
      params.chargeMul = field.chargeMul
      params.radial = field.radial
      kernel.step(800)
      const pos = kernel.positions()
      const zi = kernel.indexOf('z'), pi = kernel.indexOf('p')
      return Math.hypot(pos[2 * zi] - pos[2 * pi], pos[2 * zi + 1] - pos[2 * pi + 1])
    }
    const dormant = run(withChildren, [ORBIT])
    const absent = run(bare, [])
    expect(absent).toBeCloseTo(20.0, 1)
    expect(dormant).toBeCloseTo(20.73, 1)
    expect(Math.abs(dormant / absent - 1)).toBeLessThan(0.05)
  })
})
