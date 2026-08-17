import { describe, it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { initForceWasm } from './sage/force-wasm/index.ts'
import { stageAndInit, stageAndSeed, readPositions } from './sage/force/backends/wasm/driver.ts'
import { allocLayout } from './sage/force/core/layout.ts'
import { initPositions } from './sage/force/core/init.ts'
import { BarnesHutKernel } from './sage/force/backends/ts/barnesHut.ts'
import type { ForceParams, GraphInput } from './sage/force/core/types.ts'
import { buildSyntheticGraphFixture } from '../fixtures/syntheticGraphs.ts'
import { normalizeGraphData } from '../graph/normalize.ts'
import { toForceGraphInput } from './forceSeam.ts'

// BUGSCOPE'S HALF OF THE PARITY PROOF.
//
// It lives HERE, outside src/lib/sage/**, on purpose: everything under that tree is vendored and
// must stay re-vendorable by overwrite. This test imports bugscope's fixtures and its own
// normalize -> toForceGraphInput seam, so it is bugscope's code and belongs in bugscope's space.
//
// src/lib/sage/force/backends/wasm/parity.test.ts is unstoppable's suite, vendored (modulo import paths) — it proves the wasm
// solver tracks the TS *oracle* on synthetic random graphs. This file proves the thing bugscope
// actually cares about, which is a different claim in two ways:
//
//   1. the comparison is against BarnesHutKernel — the backend the app ships BELOW the threshold —
//      not against the naive oracle. What must hold is that a user switching between Medium and
//      Large gets the same picture out of two different solvers, not that either matches a
//      reference implementation neither of them runs.
//   2. the graph is a REAL fixture from the ladder — 500 nodes with a community structure, a
//      power-law-ish degree distribution and an expander node — pushed through the app's own
//      normalize -> toForceGraphInput seam, not a uniform random graph.
//
// METHODOLOGY, inherited from upstream and for the same reason: NOT bit-exactness. The Rust solver
// is pure f32; the TS kernels keep intermediates (and the quadtree's centres of mass) in f64 and
// round to f32 only on store. The two therefore diverge in the last bits on step one and, being a
// chaotic n-body, in the visible digits by step four hundred. So the assertions are the two things
// that are actually observable in the picture: per-node agreement after ONE integrated step
// (scaled RMS + worst single node), and agreement of the overall EXTENT after a long horizon.
// Determinism is asserted separately and IS exact — the same input must give the same bytes twice.

const HAVE_WASM = (() => {
  try {
    return existsSync(fileURLToPath(new URL('./sage/force-wasm/force.wasm', import.meta.url)))
  } catch {
    return false
  }
})()

// useForceLayout's DEFAULT_PARAMS, minus the alpha fields the raw ABI path does not need — these
// are the numbers the app runs, so this is parity at the app's operating point.
const PARAMS: ForceParams = {
  charge: -30, linkDistance: 30, linkStrength: 1,
  center: [0, 0], centerStrength: 0.05, velocityDecay: 0.4, dt: 1, theta: 0.9,
}

const SEED = 1   // GraphView's FORCE_SEED

function mediumGraphInput(): GraphInput {
  return toForceGraphInput(normalizeGraphData(buildSyntheticGraphFixture('medium')))
}

async function runWasm(g: GraphInput, steps: number, params: ForceParams = PARAMS): Promise<Float32Array> {
  const w = await initForceWasm()
  const L = allocLayout(g)
  initPositions(L.count, SEED, L.x, L.y)   // the identical seeded start every backend gets
  stageAndInit(
    w, L.count, L.csrTargets.length,
    { x: L.x, y: L.y, mass: L.mass, fixed: L.fixed, offsets: L.csrOffsets, targets: L.csrTargets, weights: L.csrWeights },
    params,
  )
  w.fg_step(steps)
  return readPositions(w, L.count)
}

function runBarnesHut(g: GraphInput, steps: number): Float32Array {
  const k = new BarnesHutKernel()
  k.init(g, PARAMS, SEED)
  k.step(steps)
  return k.positions()
}

/** RMS radius about the centroid — the layout's overall size. */
function scaleOf(p: Float32Array, n: number): number {
  let cx = 0, cy = 0
  for (let i = 0; i < n; i++) { cx += p[2 * i]; cy += p[2 * i + 1] }
  cx /= n; cy /= n
  let ss = 0
  for (let i = 0; i < n; i++) { const dx = p[2 * i] - cx, dy = p[2 * i + 1] - cy; ss += dx * dx + dy * dy }
  return Math.sqrt(ss / n)
}

describe.skipIf(!HAVE_WASM)('wasm vs BarnesHut on the fixture ladder (headless)', () => {
  it('agrees per node after one integrated step on the medium fixture', async () => {
    const g = mediumGraphInput()
    const n = g.nodes.length
    const bh = runBarnesHut(g, 1)
    const wasm = await runWasm(g, 1)

    expect(wasm.length).toBe(bh.length)
    const scale = scaleOf(bh, n)
    let sumSq = 0, worst = 0
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(bh[2 * i] - wasm[2 * i], bh[2 * i + 1] - wasm[2 * i + 1])
      sumSq += d * d
      if (d > worst) worst = d
    }
    // MEASURED on this fixture (501 nodes, 1,210 edges, layout radius 301.5): scaled RMS 5.5e-8,
    // worst single node 6.1e-5 in absolute units — six orders of magnitude inside the bound, and
    // 552 of the 1,002 floats are bit-identical. In other words the two BarnesHut solvers agree to
    // f32 rounding on the app's own data; the gap upstream measures against the NAIVE oracle
    // (0.74% RMS) is the theta approximation, which both of these share. The loose bounds are
    // inherited from upstream deliberately: they exist to catch a solver DIVERGENCE (a wrong sign,
    // a dropped force term, a CSR mismatch), not to pin the last bits of an f32 accumulation.
    expect(Math.sqrt(sumSq / n) / scale).toBeLessThan(0.03)
    expect(worst / scale).toBeLessThan(0.05)
  })

  it('settles the medium fixture to the same overall extent over a long horizon', async () => {
    const g = mediumGraphInput()
    const n = g.nodes.length
    const bh = runBarnesHut(g, 400)
    const wasm = await runWasm(g, 400)
    const ratio = scaleOf(wasm, n) / scaleOf(bh, n)
    // Four hundred steps of a chaotic n-body: individual nodes have long since gone their own way
    // between the two solvers, and the picture is still the same picture. Extent is what a person
    // sees, and it is what the camera fit reads. Measured ratio: 0.99960.
    expect(ratio).toBeGreaterThan(0.95)
    expect(ratio).toBeLessThan(1.05)
  })

  it('is deterministic on the fixture — same graph, same seed, same bytes', async () => {
    const g = mediumGraphInput()
    const a = await runWasm(g, 60)
    const b = await runWasm(g, 60)
    expect(Array.from(a)).toEqual(Array.from(b))
  })

  it('warm-starts the fixture through seedPositions: a settled layout seeded back does not move', async () => {
    // THE SEAM K1 BUILT, on bugscope's own data and through bugscope's own seed path: take a
    // settled layout out of the main-thread kernel, hand it to a COLD wasm sim together with the
    // energy it settled at, and the first step must move nothing at all. That is the warm start's
    // whole contract — no jump to hide, no cross-fade to fake — and it is what the hook's
    // applySeedPlan relies on when the backend on the far side of a database switch is a worker.
    const g = mediumGraphInput()
    const settled = new BarnesHutKernel()
    settled.init(g, PARAMS, SEED)
    settled.step(2000)
    expect(settled.isSettled).toBe(true)
    const P = settled.positions()

    const w = await initForceWasm()
    const L = allocLayout(g)
    initPositions(L.count, SEED, L.x, L.y)
    stageAndInit(
      w, L.count, L.csrTargets.length,
      { x: L.x, y: L.y, mass: L.mass, fixed: L.fixed, offsets: L.csrOffsets, targets: L.csrTargets, weights: L.csrWeights },
      PARAMS,
    )
    stageAndSeed(w, P, settled.alpha)
    w.fg_step(1)
    expect(Array.from(readPositions(w, L.count))).toEqual(Array.from(P))
  })
})
