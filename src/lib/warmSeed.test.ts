import { describe, it, expect } from 'vitest'
import { BarnesHutKernel } from './sage/force/backends/ts/barnesHut.ts'
import type { ForceParams, GraphInput } from './sage/force/core/types.ts'
import { BIRTH_RING_FRACTION, GOLDEN_ANGLE, buildWarmSeed } from './warmSeed.ts'

const drawn = (entries: Array<[string, number, number]>) =>
  new Map(entries.map(([id, x, y]) => [id, { x, y }]))

describe('buildWarmSeed', () => {
  it('keeps every survivor exactly where it is being drawn', () => {
    const seed = buildWarmSeed({
      ids: ['a', 'b'],
      drawnById: drawn([['a', 3, -4], ['b', 100, 0.5]]),
      parentById: new Map(),
      ring: 6,
    })
    expect(seed.get('a')).toEqual({ x: 3, y: -4 })
    expect(seed.get('b')).toEqual({ x: 100, y: 0.5 })
  })

  it('copies the drawn position instead of aliasing the live attribute object', () => {
    const live = { x: 1, y: 2 }
    const seed = buildWarmSeed({ ids: ['a'], drawnById: new Map([['a', live]]), parentById: new Map(), ring: 6 })
    live.x = 999                                          // the frame loop moves on
    expect(seed.get('a')).toEqual({ x: 1, y: 2 })
  })

  it('fans children around their parent at the golden angle', () => {
    const seed = buildWarmSeed({
      ids: ['c0', 'c1', 'c2'],
      drawnById: drawn([['p', 10, 20]]),
      parentById: new Map([['c0', 'p'], ['c1', 'p'], ['c2', 'p']]),
      ring: 6,
    })
    for (let j = 0; j < 3; j++) {
      const point = seed.get(`c${j}`)!
      expect(point.x).toBeCloseTo(10 + 6 * Math.cos(j * GOLDEN_ANGLE), 10)
      expect(point.y).toBeCloseTo(20 + 6 * Math.sin(j * GOLDEN_ANGLE), 10)
      // On the ring, never ON the parent — coincident bodies are a permanent fixed point.
      expect(Math.hypot(point.x - 10, point.y - 20)).toBeCloseTo(6, 10)
    }
  })

  it('never places two children of one parent on the same point', () => {
    const ids = Array.from({ length: 40 }, (_, i) => `c${i}`)
    const seed = buildWarmSeed({
      ids,
      drawnById: drawn([['p', 0, 0]]),
      parentById: new Map(ids.map(id => [id, 'p'] as const)),
      ring: 6,
    })
    const points = ids.map(id => seed.get(id)!)
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        expect(Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y)).toBeGreaterThan(1e-6)
      }
    }
  })

  it('ranks children by id, so the same swap always seeds the same picture', () => {
    const input = {
      drawnById: drawn([['p', 0, 0]]),
      parentById: new Map([['b', 'p'], ['a', 'p']]),
      ring: 6,
    }
    const forwards = buildWarmSeed({ ...input, ids: ['a', 'b'] })
    const backwards = buildWarmSeed({ ...input, ids: ['b', 'a'] })
    expect(forwards.get('a')).toEqual(backwards.get('a'))
    expect(forwards.get('b')).toEqual(backwards.get('b'))
    // 'a' sorts first, so it gets ring slot 0 whichever order the caller iterated in.
    expect(forwards.get('a')!.x).toBeCloseTo(6, 10)
  })

  it('gives each parent its OWN ring, counted from 0', () => {
    const seed = buildWarmSeed({
      ids: ['a0', 'a1', 'b0', 'b1'],
      drawnById: drawn([['pa', -50, 0], ['pb', 50, 0]]),
      parentById: new Map([['a0', 'pa'], ['a1', 'pa'], ['b0', 'pb'], ['b1', 'pb']]),
      ring: 6,
    })
    // First-ranked child of each family sits at ring angle 0 of ITS parent.
    expect(seed.get('a0')!.x).toBeCloseTo(-50 + 6, 10)
    expect(seed.get('b0')!.x).toBeCloseTo(50 + 6, 10)
    expect(seed.get('a1')!.x).toBeCloseTo(-50 + 6 * Math.cos(GOLDEN_ANGLE), 10)
    expect(seed.get('b1')!.y).toBeCloseTo(6 * Math.sin(GOLDEN_ANGLE), 10)
  })

  it('places an ONLY child of a non-kernel parent exactly on it (the singleton refinement)', () => {
    // The parent is drawn but NOT entering the kernel (a dying disc, a coarse band node), so the
    // coincidence trap cannot bind — there is only one kernel body on the point — and the exact
    // position is where both the eye and the band's marriage lerp expect the child to start.
    const seed = buildWarmSeed({
      ids: ['only'],
      drawnById: drawn([['p', 7, -3]]),
      parentById: new Map([['only', 'p']]),
      ring: 6,
    })
    expect(seed.get('only')).toEqual({ x: 7, y: -3 })
  })

  it('still rings a singleton whose parent SURVIVES into the kernel (two bodies would coincide)', () => {
    // An expander-anchored birth: the expander is drawn AND entering, so child-on-parent would be
    // two coincident kernel bodies — the permanent fixed point the ring exists to prevent.
    const seed = buildWarmSeed({
      ids: ['p', 'only'],
      drawnById: drawn([['p', 7, -3]]),
      parentById: new Map([['only', 'p']]),
      ring: 6,
    })
    expect(seed.get('p')).toEqual({ x: 7, y: -3 })
    expect(seed.get('only')).toEqual({ x: 7 + 6, y: -3 })
    expect(Math.hypot(seed.get('only')!.x - 7, seed.get('only')!.y + 3)).toBeCloseTo(6, 10)
  })

  it('resolves the singleton the same way whatever order the caller iterated', () => {
    const input = {
      drawnById: drawn([['p', 1, 2], ['q', -8, 4]]),
      parentById: new Map([['solo', 'p'], ['x0', 'q'], ['x1', 'q']]),
      ring: 6,
    }
    const forwards = buildWarmSeed({ ...input, ids: ['solo', 'x0', 'x1'] })
    const backwards = buildWarmSeed({ ...input, ids: ['x1', 'x0', 'solo'] })
    expect(forwards.get('solo')).toEqual({ x: 1, y: 2 })
    expect(backwards.get('solo')).toEqual(forwards.get('solo'))
    expect(backwards.get('x0')).toEqual(forwards.get('x0'))
    expect(backwards.get('x1')).toEqual(forwards.get('x1'))
  })

  it('omits a newborn whose parent is not on screen, and anything it was not asked about', () => {
    const seed = buildWarmSeed({
      ids: ['orphan', 'unplaced'],
      drawnById: drawn([['p', 0, 0]]),
      parentById: new Map([['orphan', 'gone']]),
      ring: 6,
    })
    expect(seed.size).toBe(0)
    // …and a node that is only in the OUTGOING picture is not seeded either: it is a ghost, and
    // ghosts are not in the incoming kernel at all.
    expect(seed.has('p')).toBe(false)
  })

  it('sizes the ring off the view link distance', () => {
    expect(BIRTH_RING_FRACTION * 40).toBeCloseTo(6, 10)      // data view
    expect(BIRTH_RING_FRACTION * 150).toBeCloseTo(22.5, 10)  // schema view
  })
})

// --- the kernel contract the seed plan is built on -----------------------------------------
//
// The plan is applied as `pin(i, x, y, false)` immediately followed by `unpin(i, false)`. These
// tests are the reason that is a legal way to place a body from OUTSIDE the sim: they pin the exact
// semantics against the real BarnesHutKernel, so a future edit to the vendored backend that broke
// any of them fails here rather than as a mysterious jump on screen.

const PARAMS: ForceParams = {
  charge: -30, linkDistance: 30, linkStrength: 1,
  center: [0, 0], centerStrength: 0.05, velocityDecay: 0.4, dt: 1, theta: 0.9,
  alpha: 1, alphaDecay: 0.0228, alphaMin: 0.001, alphaTarget: 0,
}
const GRAPH: GraphInput = {
  nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
  edges: [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }],
}

function kernel(params: Partial<ForceParams> = {}, graph: GraphInput = GRAPH) {
  const k = new BarnesHutKernel()
  k.init(graph, { ...PARAMS, ...params }, 42)
  return k
}

function seedAt(k: BarnesHutKernel, id: string, x: number, y: number) {
  const i = k.indexOf(id)
  k.pin(i, x, y, false)
  k.unpin(i, false)
}

describe('the seed plan against a real kernel', () => {
  it('writes the position EXACTLY, to the float the caller asked for', () => {
    const k = kernel()
    seedAt(k, 'b', 12.5, -7.25)
    const i = k.indexOf('b')
    const pos = k.positions()
    expect(pos[2 * i]).toBe(12.5)
    expect(pos[2 * i + 1]).toBe(-7.25)
  })

  it('leaves alpha and isSettled untouched, so the seed carries no energy of its own', () => {
    const k = kernel()
    k.step(20)
    const alpha = k.alpha
    seedAt(k, 'a', 0, 0)
    expect(k.alpha).toBe(alpha)
    expect(k.isSettled).toBe(false)
  })

  it('does not wake a settled kernel', () => {
    const k = kernel({ alphaDecay: 0.5 })
    for (let i = 0; i < 100 && !k.isSettled; i++) k.step(1)
    expect(k.isSettled).toBe(true)
    seedAt(k, 'a', 5, 5)
    expect(k.isSettled).toBe(true)
  })

  it('leaves the seeded body with ZERO velocity (the control coasts, the seeded body does not)', () => {
    const control = kernel()
    const seeded = kernel()
    control.step(20)
    seeded.step(20)
    // Switch every force off, so the only thing that can move a body from here is its velocity.
    const inert = { charge: 0, linkStrength: 0, centerStrength: 0 }
    control.setParams(inert)
    seeded.setParams(inert)
    const i = seeded.indexOf('a')
    const before = seeded.positions()
    seedAt(seeded, 'a', before[2 * i], before[2 * i + 1])   // seed at its OWN position

    const controlBefore = control.positions()
    control.step(1)
    seeded.step(1)
    const controlAfter = control.positions()
    const seededAfter = seeded.positions()
    expect(Math.hypot(controlAfter[2 * i] - controlBefore[2 * i], controlAfter[2 * i + 1] - controlBefore[2 * i + 1]))
      .toBeGreaterThan(1e-4)
    expect(seededAfter[2 * i]).toBe(before[2 * i])
    expect(seededAfter[2 * i + 1]).toBe(before[2 * i + 1])
  })

  it('seeding a settled layout with its own positions does not move the picture', () => {
    // The survivor half of a swap, in the limit: same graph, same positions, re-warmed to a drill's
    // alpha. A settled layout is settled because alpha cooled below alphaMin, NOT because the net
    // force is zero, so re-warming does let it relax a little further — what must never happen is
    // the JUMP, and the first frame after the swap is where a jump would show.
    const settled = kernel()
    settled.step(400)
    const rest = settled.positions()
    const maxDelta = (pos: Float32Array) => {
      let worst = 0
      for (let i = 0; i < rest.length; i++) worst = Math.max(worst, Math.abs(pos[i] - rest[i]))
      return worst
    }

    const seedWarm = () => {
      const warm = kernel({ alpha: 0.3 })
      for (const id of ['a', 'b', 'c']) {
        const i = settled.indexOf(id)
        seedAt(warm, id, rest[2 * i], rest[2 * i + 1])
      }
      return warm
    }
    expect(maxDelta(seedWarm().positions())).toBe(0)          // frame 0: the same picture, exactly
    const oneStep = seedWarm(); oneStep.step(1)
    expect(maxDelta(oneStep.positions())).toBeLessThan(0.05)  // frame 1: sub-pixel
    const settledAgain = seedWarm(); settledAgain.step(200)
    expect(maxDelta(settledAgain.positions())).toBeLessThan(2)

    // For scale: the SAME graph built cold puts its bodies on the Halton lattice, which is ~42
    // units — most of the picture — away from where they are being drawn. That teleport, on every
    // swap, is the whole defect this seed exists to remove.
    expect(maxDelta(kernel().positions())).toBeGreaterThan(20 * maxDelta(settledAgain.positions()))
  })

  it('COINCIDENT seeds never separate, however long the sim runs', () => {
    // Why newborns go on a ring. Both pair forces multiply by the displacement between the two
    // bodies, which is exactly zero when they are on the same point: charge contributes
    // `fx += dx * w` and the link `f * dx / r`, so neither can ever push the pair apart.
    const pair: GraphInput = { nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ source: 'a', target: 'b' }] }
    const k = kernel({ alphaDecay: 0.0001 }, pair)
    seedAt(k, 'a', 4, 9)
    seedAt(k, 'b', 4, 9)
    k.step(2000)
    const pos = k.positions()
    const a = k.indexOf('a'), b = k.indexOf('b')
    expect(pos[2 * a]).toBe(pos[2 * b])
    expect(pos[2 * a + 1]).toBe(pos[2 * b + 1])
  })

  it('a body seeded onto the birth ring DOES separate from its parent', () => {
    const k = kernel()
    seedAt(k, 'a', 0, 0)
    seedAt(k, 'b', BIRTH_RING_FRACTION * 40, 0)
    k.step(60)
    const pos = k.positions()
    const a = k.indexOf('a'), b = k.indexOf('b')
    expect(Math.hypot(pos[2 * a] - pos[2 * b], pos[2 * a + 1] - pos[2 * b + 1])).toBeGreaterThan(6)
  })
})
