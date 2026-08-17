// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.
import { describe, it, expect } from 'vitest'
import { BarnesHutKernel } from './sage/force/backends/ts/barnesHut.ts'
import type { ForceParams, GraphInput } from './sage/force/core/types.ts'
import type { BBox } from './forceSeam.ts'
import { bboxCovers, positionsBBox } from './forceSeam.ts'
import { createDragMapping, correctionRatioFor, normalizationOf, sameCameraState } from './dragMapping.ts'
import type { CameraStateLike, DimensionsLike } from './dragMapping.ts'

// ---------------------------------------------------------------------------------------------
// THE ORACLE: sigma's own viewportToGraph, transcribed literally from the fork rather than
// derived. utils/matrices.ts (identity/scale/rotate/translate/multiply/multiplyVec2),
// utils/coordinates.ts (matrixFromCamera, inverse branch), sigma.ts:2249 (viewportToFramedGraph)
// and utils/normalization.ts (inverse). Float32Array matrices, exactly like sigma — which is why
// the comparisons below carry a small tolerance: dragMapping computes the same chain in closed
// form at f64, so the two agree to sigma's own f32 matrix rounding and no further.
// ---------------------------------------------------------------------------------------------
function identity(): Float32Array {
  return Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1)
}
function mScale(m: Float32Array, x: number, y?: number): Float32Array {
  m[0] = x
  m[4] = typeof y === 'number' ? y : x
  return m
}
function mRotate(m: Float32Array, r: number): Float32Array {
  const s = Math.sin(r), c = Math.cos(r)
  m[0] = c; m[1] = s; m[3] = -s; m[4] = c
  return m
}
function mTranslate(m: Float32Array, x: number, y: number): Float32Array {
  m[6] = x; m[7] = y
  return m
}
function mMultiply(a: Float32Array, b: Float32Array): Float32Array {
  const a00 = a[0], a01 = a[1], a02 = a[2]
  const a10 = a[3], a11 = a[4], a12 = a[5]
  const a20 = a[6], a21 = a[7], a22 = a[8]
  const b00 = b[0], b01 = b[1], b02 = b[2]
  const b10 = b[3], b11 = b[4], b12 = b[5]
  const b20 = b[6], b21 = b[7], b22 = b[8]
  a[0] = b00 * a00 + b01 * a10 + b02 * a20
  a[1] = b00 * a01 + b01 * a11 + b02 * a21
  a[2] = b00 * a02 + b01 * a12 + b02 * a22
  a[3] = b10 * a00 + b11 * a10 + b12 * a20
  a[4] = b10 * a01 + b11 * a11 + b12 * a21
  a[5] = b10 * a02 + b11 * a12 + b12 * a22
  a[6] = b20 * a00 + b21 * a10 + b22 * a20
  a[7] = b20 * a01 + b21 * a11 + b22 * a21
  a[8] = b20 * a02 + b21 * a12 + b22 * a22
  return a
}
function mMultiplyVec2(a: Float32Array, b: { x: number; y: number }, z = 1) {
  return { x: b.x * a[0] + b.y * a[3] + a[6] * z, y: b.x * a[1] + b.y * a[4] + a[7] * z }
}
function oracleCorrectionRatio(viewport: DimensionsLike, graph: DimensionsLike): number {
  const viewportRatio = viewport.height / viewport.width
  const graphRatio = graph.height / graph.width
  if ((viewportRatio < 1 && graphRatio > 1) || (viewportRatio > 1 && graphRatio < 1)) return 1
  return Math.min(Math.max(graphRatio, 1 / graphRatio), Math.max(1 / viewportRatio, viewportRatio))
}
function oracleInverseMatrix(
  state: CameraStateLike, viewport: DimensionsLike, graph: DimensionsLike, padding: number,
): Float32Array {
  const { angle, ratio, x, y } = state
  const { width, height } = viewport
  const matrix = identity()
  const smallestDimension = Math.min(width, height) - 2 * padding
  const cr = oracleCorrectionRatio(viewport, graph)
  mMultiply(matrix, mTranslate(identity(), x, y))
  mMultiply(matrix, mScale(identity(), ratio))
  mMultiply(matrix, mRotate(identity(), angle))
  mMultiply(matrix, mScale(identity(), width / smallestDimension / 2 / cr, height / smallestDimension / 2 / cr))
  return matrix
}
/** sigma.ts:2284 — normalizationFunction.inverse ∘ viewportToFramedGraph, no overrides. */
function oracleViewportToGraph(
  point: { x: number; y: number },
  snapshot: { bbox: BBox; camera: CameraStateLike; dimensions: DimensionsLike; padding: number },
) {
  const { bbox, camera, dimensions, padding } = snapshot
  const graphDimensions = {
    width: bbox.x[1] - bbox.x[0] || 1,
    height: bbox.y[1] - bbox.y[0] || 1,
  }
  const invMatrix = oracleInverseMatrix(camera, dimensions, graphDimensions, padding)
  const res = mMultiplyVec2(invMatrix, {
    x: (point.x / dimensions.width) * 2 - 1,
    y: 1 - (point.y / dimensions.height) * 2,
  })
  if (isNaN(res.x)) res.x = 0
  if (isNaN(res.y)) res.y = 0
  // createNormalizationFunction(bbox).inverse
  let ratio = Math.max(bbox.x[1] - bbox.x[0], bbox.y[1] - bbox.y[0])
  const dX = (bbox.x[1] + bbox.x[0]) / 2
  const dY = (bbox.y[1] + bbox.y[0]) / 2
  if (ratio === 0 || Math.abs(ratio) === Infinity || isNaN(ratio)) ratio = 1
  return { x: dX + ratio * (res.x - 0.5), y: dY + ratio * (res.y - 0.5) }
}

const HOME: CameraStateLike = { x: 0.5, y: 0.5, ratio: 1, angle: 0 }
const DIMS: DimensionsLike = { width: 1200, height: 800 }
const PADDING = 30
const BOX: BBox = { x: [-200, 240], y: [-120, 180] }

describe('createDragMapping', () => {
  it('reproduces sigma\'s own viewportToGraph for the snapshot state', () => {
    const cameras: CameraStateLike[] = [
      HOME,
      { x: 0.5, y: 0.5, ratio: 0.35, angle: 0 },      // zoomed in
      { x: 0.82, y: 0.14, ratio: 2.4, angle: 0 },     // panned and zoomed out
      { x: 0.31, y: 0.77, ratio: 1, angle: 0.6 },     // rotated (the app never does, the math does)
    ]
    const points = [{ x: 0, y: 0 }, { x: 600, y: 400 }, { x: 1199, y: 799 }, { x: -80, y: 950 }]
    for (const camera of cameras) {
      const snapshot = { bbox: BOX, camera, dimensions: DIMS, padding: PADDING }
      const map = createDragMapping(snapshot)
      for (const point of points) {
        const want = oracleViewportToGraph(point, snapshot)
        const got = map(point)
        // Tolerance is sigma's f32 matrix rounding carried through the normalization span.
        const slack = Math.max(bboxSpanOf(BOX) * 1e-5, 1e-6)
        expect(Math.abs(got.x - want.x)).toBeLessThan(slack)
        expect(Math.abs(got.y - want.y)).toBeLessThan(slack)
      }
    }
  })

  it('sends the stage centre to the bbox centre and the stage to the bbox, at the fit camera', () => {
    const map = createDragMapping({ bbox: BOX, camera: HOME, dimensions: DIMS, padding: PADDING })
    const centre = map({ x: DIMS.width / 2, y: DIMS.height / 2 })
    expect(centre.x).toBeCloseTo((BOX.x[0] + BOX.x[1]) / 2, 6)
    expect(centre.y).toBeCloseTo((BOX.y[0] + BOX.y[1]) / 2, 6)
    // y is flipped: a pixel BELOW the centre is a SMALLER world y.
    expect(map({ x: 600, y: 500 }).y).toBeLessThan(centre.y)
    expect(map({ x: 700, y: 400 }).x).toBeGreaterThan(centre.x)
  })

  it('is frame-invariant by construction: the same snapshot always answers the same', () => {
    const snapshot = { bbox: BOX, camera: HOME, dimensions: DIMS, padding: PADDING }
    const a = createDragMapping(snapshot)({ x: 1180, y: 400 })
    const b = createDragMapping(snapshot)({ x: 1180, y: 400 })
    expect(a).toEqual(b)
  })

  it('refuses to emit NaN for a degenerate container, the way sigma zeroes its own', () => {
    const map = createDragMapping({ bbox: BOX, camera: HOME, dimensions: { width: 0, height: 0 }, padding: PADDING })
    const world = map({ x: 10, y: 10 })
    expect(Number.isFinite(world.x)).toBe(true)
    expect(Number.isFinite(world.y)).toBe(true)
  })
})

describe('the pieces of sigma the mapping mirrors', () => {
  it('correctionRatioFor matches the fork for both aspect orders', () => {
    for (const graph of [{ width: 400, height: 400 }, { width: 900, height: 200 }, { width: 100, height: 700 }]) {
      for (const viewport of [DIMS, { width: 600, height: 900 }, { width: 500, height: 500 }]) {
        expect(correctionRatioFor(viewport, graph)).toBeCloseTo(oracleCorrectionRatio(viewport, graph), 12)
      }
    }
  })

  it('normalizationOf keeps the fork\'s degenerate guards (a collapsed box never divides by zero)', () => {
    expect(normalizationOf({ x: [5, 5], y: [5, 5] })).toEqual({ span: 1, cx: 5, cy: 5 })
    expect(normalizationOf(BOX).span).toBe(440)
  })
})

describe('sameCameraState', () => {
  it('is true only when all four components match', () => {
    expect(sameCameraState(HOME, { ...HOME })).toBe(true)
    expect(sameCameraState(HOME, { ...HOME, ratio: 1.0001 })).toBe(false)
    expect(sameCameraState(HOME, { ...HOME, x: 0.500001 })).toBe(false)
    expect(sameCameraState(HOME, { ...HOME, angle: 0.1 })).toBe(false)
  })
})

// ---------------------------------------------------------------------------------------------
// THE LOCKING TEST. A real kernel, a real settled layout, a STATIONARY pointer parked past the
// graph outline, and the two policies side by side:
//
//   'live'   — what the view used to do: invert through whatever bbox is pinned right now, and
//              let the grow-only re-pin fire while the drag is in flight.
//   'frozen' — what it does now: one snapshot at drag start, and no re-pin until the drag ends.
//
// The precondition is the one that exists after every settle: the pinned bbox EXACTLY hugs the
// node extent, so the very first pin outside the outline forces a re-pin.
// ---------------------------------------------------------------------------------------------
const PARAMS: ForceParams = {
  charge: -30, linkDistance: 30, linkStrength: 1,
  center: [0, 0], centerStrength: 0.05, velocityDecay: 0.4, dt: 1, theta: 0.9,
  alpha: 1, alphaDecay: 0.0228, alphaMin: 0.001, alphaTarget: 0,
}

function bboxSpanOf(bbox: BBox): number {
  return Math.max(bbox.x[1] - bbox.x[0], bbox.y[1] - bbox.y[0])
}

/** A deterministic 25-node ring with chords — the shape of the flat fixture. */
function ringGraph(n = 25): GraphInput {
  const nodes = Array.from({ length: n }, (_, i) => ({ id: `n${i}` }))
  const edges: { source: string; target: string }[] = []
  for (let i = 0; i < n; i++) edges.push({ source: `n${i}`, target: `n${(i + 1) % n}` })
  for (let i = 0; i < n; i += 3) edges.push({ source: `n${i}`, target: `n${(i + 7) % n}` })
  return { nodes, edges }
}

function settledKernel() {
  const kernel = new BarnesHutKernel()
  kernel.init(ringGraph(), { ...PARAMS }, 42)
  kernel.step(400)                                    // past alphaMin: the layout is at rest
  return kernel
}

interface DragRun {
  spanGrowth: number
  worldDrift: number
  finalSpan: number
}

function runDrag(policy: 'live' | 'frozen', events: number): DragRun {
  const kernel = settledKernel()
  const index = kernel.indexOf('n7')
  // The settle-time pin: the frame hugs the extent exactly. This is the state every drag starts in.
  let bbox = positionsBBox(kernel.positions(), 1)
  const seedSpan = bboxSpanOf(bbox)
  const snapshot = { bbox, camera: HOME, dimensions: DIMS, padding: PADDING }
  const frozenMap = createDragMapping(snapshot)
  // Parked near the right edge of the stage — past the graph outline, and never moved again.
  const pointer = { x: 1180, y: 400 }

  let first: { x: number; y: number } | null = null
  let worldDrift = 0
  for (let e = 0; e < events; e++) {
    const map = policy === 'frozen'
      ? frozenMap
      : createDragMapping({ bbox, camera: HOME, dimensions: DIMS, padding: PADDING })
    const world = map(pointer)
    if (!first) first = world
    worldDrift = Math.max(worldDrift, Math.hypot(world.x - first.x, world.y - first.y))
    kernel.pin(index, world.x, world.y, policy === 'live' || e === 0)
    kernel.step(1)
    if (policy === 'live') {
      // The unguarded grow-only re-pin: the other half of the loop.
      const extent = positionsBBox(kernel.positions(), 1)
      if (!bboxCovers(bbox, extent)) bbox = positionsBBox(kernel.positions(), 1.5)
    }
  }
  return { spanGrowth: bboxSpanOf(bbox) / seedSpan, worldDrift, finalSpan: bboxSpanOf(bbox) }
}

describe('THE DRAG RUNAWAY', () => {
  it('reproduces with the old policy: a stationary pointer walks the frame away on its own', () => {
    const run = runDrag('live', 200)
    // Measured in the browser as 10x span in ~95 frames and 1e13 in three seconds; the shape is
    // what matters — the frame explodes with the pointer perfectly still.
    expect(run.spanGrowth).toBeGreaterThan(5)
    expect(run.worldDrift).toBeGreaterThan(run.finalSpan / 10)
  })

  it('is gone with the frozen snapshot: 200+ events, the frame does not move and neither does the pin', () => {
    const run = runDrag('frozen', 240)
    expect(run.spanGrowth).toBeLessThan(1.05)
    expect(run.worldDrift).toBeLessThan(1e-6)
  })
})
