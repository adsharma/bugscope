// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.
import { describe, it, expect } from 'vitest'
import {
  createViewportToWorldMapping,
  framedGraphToViewport,
  getBoundedRatio,
  getCorrectionRatio,
  getMatrixImpact,
  getViewportZoomedState,
  graphDimensionsOf,
  graphToViewport,
  matrixFromCamera,
  multiplyVec2,
  normalizationOf,
  scaleSize,
  viewportAffine,
  viewportToFramedGraph,
  viewportToGraph,
} from './viewTransform.ts'
import type { CameraStateLike, DimensionsLike, Point, ViewFrame } from './viewTransform.ts'
import { affineFromProbes } from '../lib/labelFlex.ts'
import { MAX_CAMERA_RATIO, MIN_CAMERA_RATIO } from './settings.ts'

// ---------------------------------------------------------------------------------------------
// THE ORACLE: the fork's matrix pipeline, transcribed literally — utils/matrices.ts
// (identity/scale/rotate/translate/multiply/multiplyVec2) + utils/coordinates.ts
// (matrixFromCamera, both branches). Float32Array matrices exactly like sigma, which is why
// every comparison carries the fork's own f32 rounding tolerance rather than exact equality.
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
function oracleMatrixFromCamera(
  state: CameraStateLike,
  viewport: DimensionsLike,
  graph: DimensionsLike,
  padding: number,
  inverse?: boolean,
): Float32Array {
  const { angle, ratio, x, y } = state
  const { width, height } = viewport
  const matrix = identity()
  const smallestDimension = Math.min(width, height) - 2 * padding
  const cr = oracleCorrectionRatio(viewport, graph)
  if (!inverse) {
    mMultiply(matrix, mScale(identity(), 2 * (smallestDimension / width) * cr, 2 * (smallestDimension / height) * cr))
    mMultiply(matrix, mRotate(identity(), -angle))
    mMultiply(matrix, mScale(identity(), 1 / ratio))
    mMultiply(matrix, mTranslate(identity(), -x, -y))
  } else {
    mMultiply(matrix, mTranslate(identity(), x, y))
    mMultiply(matrix, mScale(identity(), ratio))
    mMultiply(matrix, mRotate(identity(), angle))
    mMultiply(matrix, mScale(identity(), width / smallestDimension / 2 / cr, height / smallestDimension / 2 / cr))
  }
  return matrix
}
function oracleCorrectionRatio(viewport: DimensionsLike, graph: DimensionsLike): number {
  const viewportRatio = viewport.height / viewport.width
  const graphRatio = graph.height / graph.width
  if ((viewportRatio < 1 && graphRatio > 1) || (viewportRatio > 1 && graphRatio < 1)) return 1
  return Math.min(Math.max(graphRatio, 1 / graphRatio), Math.max(1 / viewportRatio, viewportRatio))
}

// A frame + oracle for the fixed fixture used across the file.
const BOX: { x: [number, number]; y: [number, number] } = { x: [-200, 240], y: [-120, 180] }
const DIMS: DimensionsLike = { width: 1200, height: 800 }
const PADDING = 30
const HOME: CameraStateLike = { x: 0.5, y: 0.5, ratio: 1, angle: 0 }
const frame = (camera: CameraStateLike = HOME): ViewFrame => ({ bbox: BOX, camera, dimensions: DIMS, padding: PADDING })

function f32Close(got: number, want: number, digits = 6): void {
  expect(got).toBeCloseTo(want, digits)
}

// ---------------------------------------------------------------------------------------------
// matrixFromCamera / getMatrixImpact — ported, oracle-tested against the fork transcription
// ---------------------------------------------------------------------------------------------
describe('matrixFromCamera', () => {
  const states: CameraStateLike[] = [
    HOME,
    { x: 0.5, y: 0.5, ratio: 0.35, angle: 0 },
    { x: 0.82, y: 0.14, ratio: 2.4, angle: 0 },
    { x: 0.31, y: 0.77, ratio: 1, angle: 0.6 },
    { x: 0.9, y: 0.1, ratio: 12, angle: -0.3 },
  ]
  const graphs: DimensionsLike[] = [
    { width: 440, height: 300 },
    { width: 900, height: 200 },
    { width: 100, height: 700 },
    { width: 400, height: 400 },
  ]

  it('equals the oracle\'s identity/scale/rotate/translate composition, forward branch', () => {
    for (const state of states) {
      for (const graph of graphs) {
        const got = matrixFromCamera(state, DIMS, graph, PADDING)
        const want = oracleMatrixFromCamera(state, DIMS, graph, PADDING)
        for (let i = 0; i < 9; i++) f32Close(got[i], want[i])
      }
    }
  })

  it('equals the oracle, inverse branch', () => {
    for (const state of states) {
      for (const graph of graphs) {
        const got = matrixFromCamera(state, DIMS, graph, PADDING, true)
        const want = oracleMatrixFromCamera(state, DIMS, graph, PADDING, true)
        for (let i = 0; i < 9; i++) f32Close(got[i], want[i])
      }
    }
  })

  it('maps the framed bbox centre to the stage centre at the home camera', () => {
    const M = matrixFromCamera(HOME, DIMS, { width: 440, height: 300 }, PADDING)
    const clip = multiplyVec2(M, { x: 0.5, y: 0.5 })
    f32Close(clip.x, 0, 5)
    f32Close(clip.y, 0, 5)
  })

  it('is a true inverse of the forward matrix (round trip through both branches)', () => {
    for (const state of states) {
      const M = matrixFromCamera(state, DIMS, { width: 440, height: 300 }, PADDING)
      const inv = matrixFromCamera(state, DIMS, { width: 440, height: 300 }, PADDING, true)
      for (const p of [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 0.2, y: 0.9 }, { x: 1, y: 1 }]) {
        const back = multiplyVec2(inv, multiplyVec2(M, p))
        f32Close(back.x, p.x, 4)
        f32Close(back.y, p.y, 4)
      }
    }
  })
})

describe('getMatrixImpact', () => {
  it('equals the oracle\'s 1 / |M·(cosθ, sinθ)| / width over camera states', () => {
    for (const state of [{ ...HOME }, { x: 0.3, y: 0.7, ratio: 2.5, angle: 0.4 }, { x: 0.9, y: 0.1, ratio: 0.2, angle: -0.8 }]) {
      const M = matrixFromCamera(state, DIMS, { width: 440, height: 300 }, PADDING)
      const got = getMatrixImpact(M, state, DIMS)
      const v = multiplyVec2(M, { x: Math.cos(state.angle), y: Math.sin(state.angle) }, 0)
      const want = 1 / Math.sqrt(v.x * v.x + v.y * v.y) / DIMS.width
      f32Close(got, want, 6)
    }
  })
})

// ---------------------------------------------------------------------------------------------
// Framed graph ↔ viewport — the fork's sigma.ts:2218-2271 conversions
// ---------------------------------------------------------------------------------------------
describe('framedGraphToViewport / viewportToFramedGraph', () => {
  const framed = [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 0.25, y: 0.75 }, { x: 1, y: 1 }]

  it('round-trips through the frame (viewpoint-faithful)', () => {
    for (const state of [HOME, { x: 0.82, y: 0.14, ratio: 2.4, angle: 0 }, { x: 0.31, y: 0.77, ratio: 1, angle: 0.6 }]) {
      const f = frame(state)
      for (const p of framed) {
        const vp = framedGraphToViewport(p, f)
        const back = viewportToFramedGraph(vp, f)
        f32Close(back.x, p.x, 4)
        f32Close(back.y, p.y, 4)
      }
    }
  })

  it('zeroes a NaN component the way sigma does (degenerate container)', () => {
    const degenerate: ViewFrame = { bbox: BOX, camera: HOME, dimensions: { width: 0, height: 0 }, padding: PADDING }
    const res = viewportToFramedGraph({ x: 10, y: 10 }, degenerate)
    expect(Number.isFinite(res.x)).toBe(true)
    expect(Number.isFinite(res.y)).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------
// World ↔ viewport — graphToViewport/viewportToGraph, the plan's worldToViewport/viewportToWorld
// ---------------------------------------------------------------------------------------------
describe('graphToViewport / viewportToGraph', () => {
  const worldPoints = [{ x: 0, y: 0 }, { x: 55, y: -30 }, { x: -120, y: 87.5 }, { x: 231, y: 12 }, { x: -400, y: 300 }]
  const states: CameraStateLike[] = [HOME, { x: 0.5, y: 0.5, ratio: 0.35, angle: 0 }, { x: 0.82, y: 0.14, ratio: 2.4, angle: 0 }]

  /** sigma.ts:2298 — normalizationFunction(graphPoint) then framedGraphToViewport, transcribed
   *  by hand from the fork rather than read from the module under test. */
  function oracleGraphToViewport(world: Point, f: ViewFrame): Point {
    const { span, cx, cy } = normalizationOf(f.bbox)
    const framedPoint = { x: 0.5 + (world.x - cx) / span, y: 0.5 + (world.y - cy) / span }
    const M = oracleMatrixFromCamera(f.camera, f.dimensions, graphDimensionsOf(f.bbox), f.padding)
    const clip = multiplyVec2(M, framedPoint)
    return { x: ((1 + clip.x) * f.dimensions.width) / 2, y: ((1 - clip.y) * f.dimensions.height) / 2 }
  }

  it('parity with the fork transcription (the dragMapping.test oracle, forward direction)', () => {
    for (const state of states) {
      const f = frame(state)
      for (const w of worldPoints) {
        const got = graphToViewport(w, f)
        const want = oracleGraphToViewport(w, f)
        // f32 matrix rounding, spans ~1200px.
        f32Close(got.x, want.x, 4)
        f32Close(got.y, want.y, 4)
      }
    }
  })

  it('round-trips world -> viewport -> world', () => {
    for (const state of states) {
      const f = frame(state)
      for (const w of worldPoints) {
        const back = viewportToGraph(graphToViewport(w, f), f)
        const slack = Math.max(440 * 1e-5, 1e-6)  // the dragMapping.test slack: f32 rounding across the span
        expect(Math.abs(back.x - w.x)).toBeLessThan(slack)
        expect(Math.abs(back.y - w.y)).toBeLessThan(slack)
      }
    }
  })

  it('sends the stage centre to the bbox centre at the fit camera (dragMapping parity)', () => {
    const f = frame(HOME)
    const centre = viewportToGraph({ x: DIMS.width / 2, y: DIMS.height / 2 }, f)
    f32Close(centre.x, 20, 6)   // (BOX.x[0] + BOX.x[1]) / 2
    f32Close(centre.y, 30, 6)   // (BOX.y[0] + BOX.y[1]) / 2
    // y is flipped: a pixel BELOW the centre is a SMALLER world y.
    expect(viewportToGraph({ x: 600, y: 500 }, f).y).toBeLessThan(centre.y)
    expect(viewportToGraph({ x: 700, y: 400 }, f).x).toBeGreaterThan(centre.x)
  })
})

// ---------------------------------------------------------------------------------------------
// viewportAffine — the closed form that replaced the three graphToViewport probes
// ---------------------------------------------------------------------------------------------
describe('viewportAffine', () => {
  // An independent f64 transcription of the world->viewport map (angle 0, camera at home):
  //   framed = 0.5 + (world - centre)/span
  //   clip   = ((framed - 0.5)/ratio) * 2·(sd/W)·cr
  //   x      = (1 + clipX)·W/2,   y = (1 - clipY)·H/2
  function sigmaProject(world: Point, opts: { span: number; centre: [number, number]; width: number; height: number; ratio: number; padding: number; cr: number }) {
    const { span, centre, width, height, ratio, padding, cr } = opts
    const sd = Math.min(width, height) - 2 * padding
    const framedX = 0.5 + (world.x - centre[0]) / span
    const framedY = 0.5 + (world.y - centre[1]) / span
    const clipX = ((framedX - 0.5) / ratio) * 2 * (sd / width) * cr
    const clipY = ((framedY - 0.5) / ratio) * 2 * (sd / height) * cr
    return { x: ((1 + clipX) * width) / 2, y: ((1 - clipY) * height) / 2 }
  }

  const VIEW = { span: 200, centre: [10, -5] as [number, number], width: 1200, height: 800, ratio: 1, padding: 30, cr: 1 }
  const frameOf = (ratio: number): ViewFrame => ({
    bbox: { x: [VIEW.centre[0] - VIEW.span / 2, VIEW.centre[0] + VIEW.span / 2], y: [VIEW.centre[1] - VIEW.span / 2, VIEW.centre[1] + VIEW.span / 2] },
    camera: { x: 0.5, y: 0.5, ratio, angle: 0 },
    dimensions: { width: VIEW.width, height: VIEW.height },
    padding: VIEW.padding,
  })

  const affineOf = (ratio: number) => {
    const { origin, unitX, unitY } = {
      origin: sigmaProject({ x: 0, y: 0 }, { ...VIEW, ratio }),
      unitX: sigmaProject({ x: 1, y: 0 }, { ...VIEW, ratio }),
      unitY: sigmaProject({ x: 0, y: 1 }, { ...VIEW, ratio }),
    }
    return affineFromProbes(origin, unitX, unitY)!
  }

  it('equals the 3-probe recovery within 1e-9 at several zooms (the closed form is f64-exact)', () => {
    for (const ratio of [1, 0.4, 2.5, 5]) {
      const closed = viewportAffine(frameOf(ratio))!
      const probed = affineOf(ratio)
      expect(Math.abs(closed.k - probed.k)).toBeLessThan(1e-9)
      expect(Math.abs(closed.tx - probed.tx)).toBeLessThan(1e-9)
      expect(Math.abs(closed.ty - probed.ty)).toBeLessThan(1e-9)
      expect(Math.abs(closed.ySign - probed.ySign)).toBeLessThan(1e-9)
    }
  })

  it('agrees with the f32 matrix pipeline the old probes ran (within f32 rounding)', () => {
    const f = frame(HOME)
    const closed = viewportAffine(f)!
    const probes = {
      origin: graphToViewport({ x: 0, y: 0 }, f),
      unitX: graphToViewport({ x: 1, y: 0 }, f),
      unitY: graphToViewport({ x: 0, y: 1 }, f),
    }
    const probed = affineFromProbes(probes.origin, probes.unitX, probes.unitY)!
    expect(Math.abs(closed.k - probed.k)).toBeLessThan(1e-3)
    expect(Math.abs(closed.tx - probed.tx)).toBeLessThan(1e-3)
    expect(Math.abs(closed.ty - probed.ty)).toBeLessThan(1e-3)
    expect(closed.ySign).toBe(-1)
  })

  it('projects arbitrary world points exactly like the fork\'s own conversion', () => {
    const closed = viewportAffine(frameOf(1))!
    for (const w of [{ x: 0, y: 0 }, { x: 55, y: -30 }, { x: -120, y: 87.5 }]) {
      const expected = sigmaProject(w, VIEW)
      expect(w.x * closed.k + closed.tx).toBeCloseTo(expected.x, 9)
      expect(w.y * closed.ySign * closed.k + closed.ty).toBeCloseTo(expected.y, 9)
    }
  })

  it('refuses a rotated camera and a degenerate container', () => {
    expect(viewportAffine({ ...frame(), camera: { ...HOME, angle: 0.3 } })).toBeNull()
    expect(viewportAffine({ ...frame(), dimensions: { width: 0, height: 0 } })).toBeNull()
  })
})

// ---------------------------------------------------------------------------------------------
// createViewportToWorldMapping — the closed-form viewport→world used by dragMapping
// ---------------------------------------------------------------------------------------------
describe('createViewportToWorldMapping', () => {
  it('parity with viewportToGraph through the f32 pipeline (within f32 rounding)', () => {
    const f = frame(HOME)
    const map = createViewportToWorldMapping(f)
    for (const p of [{ x: 0, y: 0 }, { x: 600, y: 400 }, { x: 1180, y: 700 }, { x: -80, y: 950 }]) {
      const want = viewportToGraph(p, f)
      const got = map(p)
      const slack = Math.max(440 * 1e-5, 1e-6)
      expect(Math.abs(got.x - want.x)).toBeLessThan(slack)
      expect(Math.abs(got.y - want.y)).toBeLessThan(slack)
    }
  })

  it('parity with viewportToGraph for a rotated camera (the oracle exercises the math)', () => {
    const f = frame({ x: 0.31, y: 0.77, ratio: 1, angle: 0.6 })
    const map = createViewportToWorldMapping(f)
    for (const p of [{ x: 0, y: 0 }, { x: 600, y: 400 }, { x: 1180, y: 700 }]) {
      const want = viewportToGraph(p, f)
      const got = map(p)
      const slack = Math.max(440 * 1e-5, 1e-6)
      expect(Math.abs(got.x - want.x)).toBeLessThan(slack)
      expect(Math.abs(got.y - want.y)).toBeLessThan(slack)
    }
  })

  it('sends the stage centre to the bbox centre at the fit camera', () => {
    const map = createViewportToWorldMapping(frame(HOME))
    const centre = map({ x: DIMS.width / 2, y: DIMS.height / 2 })
    f32Close(centre.x, 20, 6)
    f32Close(centre.y, 30, 6)
  })

  it('is frame-invariant by construction: the same snapshot always answers the same', () => {
    const f = frame(HOME)
    const a = createViewportToWorldMapping(f)
    const b = createViewportToWorldMapping(f)
    expect(a({ x: 1180, y: 400 })).toEqual(b({ x: 1180, y: 400 }))
  })

  it('refuses to emit NaN for a degenerate container, the way sigma zeroes its own', () => {
    const map = createViewportToWorldMapping({ bbox: BOX, camera: HOME, dimensions: { width: 0, height: 0 }, padding: PADDING })
    const world = map({ x: 10, y: 10 })
    expect(Number.isFinite(world.x)).toBe(true)
    expect(Number.isFinite(world.y)).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------
// getViewportZoomedState — the cursor-anchored zoom the wheel/double-click paths use
// ---------------------------------------------------------------------------------------------
describe('getViewportZoomedState', () => {
  it('clamps the requested ratio to the pinned min/max camera ratios', () => {
    const zoomed = getViewportZoomedState({ x: 300, y: 200 }, 0.0001, frame())
    expect(zoomed.ratio).toBe(MIN_CAMERA_RATIO)
    const zoomedOut = getViewportZoomedState({ x: 300, y: 200 }, 999, frame())
    expect(zoomedOut.ratio).toBe(MAX_CAMERA_RATIO)
    const plain = getViewportZoomedState({ x: 300, y: 200 }, 2.5, frame())
    expect(plain.ratio).toBe(2.5)
  })

  it('keeps the graph point under the cursor stationary while zooming', () => {
    const target = { x: 300, y: 200 }
    const f = frame(HOME)
    const worldBefore = viewportToGraph(target, f)
    for (const newRatio of [2.5, 0.4, 12]) {
      const state = getViewportZoomedState(target, newRatio, f)
      const worldAfter = viewportToGraph(target, { ...f, camera: state })
      const slack = Math.max(440 * 1e-5, 1e-6)
      expect(Math.abs(worldAfter.x - worldBefore.x)).toBeLessThan(slack)
      expect(Math.abs(worldAfter.y - worldBefore.y)).toBeLessThan(slack)
    }
  })

  it('is pure: the same inputs give the same camera state', () => {
    const a = getViewportZoomedState({ x: 100, y: 100 }, 3, frame())
    const b = getViewportZoomedState({ x: 100, y: 100 }, 3, frame())
    expect(a).toEqual(b)
  })
})

// ---------------------------------------------------------------------------------------------
// getBoundedRatio, scaleSize, normalizationOf, graphDimensionsOf, getCorrectionRatio
// ---------------------------------------------------------------------------------------------
describe('getBoundedRatio', () => {
  it('clamps to the pinned camera ratio boundaries by default', () => {
    expect(getBoundedRatio(0.001)).toBe(MIN_CAMERA_RATIO)
    expect(getBoundedRatio(100)).toBe(MAX_CAMERA_RATIO)
    expect(getBoundedRatio(1)).toBe(1)
    expect(getBoundedRatio(MIN_CAMERA_RATIO)).toBe(MIN_CAMERA_RATIO)
    expect(getBoundedRatio(MAX_CAMERA_RATIO)).toBe(MAX_CAMERA_RATIO)
  })

  it('respects explicit bounds', () => {
    expect(getBoundedRatio(5, 2, 4)).toBe(4)
    expect(getBoundedRatio(1, 2, 4)).toBe(2)
  })
})

describe('scaleSize', () => {
  it('is size / sqrt(ratio) — the app\'s "screen" reference mode (sigma.ts:2425-2434)', () => {
    expect(scaleSize(10, 1)).toBe(10)
    expect(scaleSize(10, 4)).toBe(5)
    expect(scaleSize(10, 0.25)).toBe(20)
    expect(scaleSize(1.7, 1)).toBe(1.7)
    expect(scaleSize(8, 2)).toBeCloseTo(8 / Math.sqrt(2), 12)
  })
})

describe('normalizationOf / graphDimensionsOf / getCorrectionRatio', () => {
  it('normalizationOf keeps the fork\'s degenerate guards', () => {
    expect(normalizationOf({ x: [5, 5], y: [5, 5] })).toEqual({ span: 1, cx: 5, cy: 5 })
    expect(normalizationOf({ x: [NaN, NaN], y: [0, 1] })).toEqual({ span: 1, cx: 0, cy: 0.5 })
    expect(normalizationOf(BOX).span).toBe(440)
    expect(normalizationOf(BOX).cx).toBe(20)
    expect(normalizationOf(BOX).cy).toBe(30)
  })

  it('graphDimensionsOf uses the per-axis || 1 guard (getGraphDimensions, sigma.ts:1855)', () => {
    expect(graphDimensionsOf(BOX)).toEqual({ width: 440, height: 300 })
    expect(graphDimensionsOf({ x: [5, 5], y: [0, 3] })).toEqual({ width: 1, height: 3 })
  })

  it('getCorrectionRatio matches the fork for both aspect orders', () => {
    for (const graph of [{ width: 400, height: 400 }, { width: 900, height: 200 }, { width: 100, height: 700 }]) {
      for (const viewport of [DIMS, { width: 600, height: 900 }, { width: 500, height: 500 }]) {
        expect(getCorrectionRatio(viewport, graph)).toBeCloseTo(oracleCorrectionRatio(viewport, graph), 12)
      }
    }
  })
})
