// THE ONE COORDINATE AUTHORITY (docs/sigma-ectomy-plan.md E1).
//
// Pure, node-testable coordinate math — no React, no DOM, no sigma import. Everything below is a
// verbatim port from the fork with `//:fp`-style
// citations; the one structural change is that every function that in the fork reads mutable
// instance state (the camera, the container dimensions, the graph bbox, the stage padding) takes
// a caller-supplied ViewFrame instead. This is what the plan's risk note calls "strictly more
// consistent": the fork can pair a live camera with a frame-old normalization; here one frame
// feeds both halves.
//
// Imports only from ./settings.ts — the feel-change seam.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import {
  MAX_CAMERA_RATIO,
  MIN_CAMERA_RATIO,
  ZOOM_TO_SIZE_RATIO,
} from './settings.ts'

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

export interface CameraStateLike {
  x: number
  y: number
  ratio: number
  angle: number
}

export interface DimensionsLike {
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

export interface BBoxLike {
  x: [number, number]
  y: [number, number]
}

/**
 * One consistent frame: the bbox, camera state, viewport dimensions and padding that together
 * define the world→viewport mapping. This replaces the fork's pattern of reading the camera
 * from the live instance, the graph dimensions from the live customBBox, and the normalization
 * from whatever process() last built — which could be three different frames.
 */
export interface ViewFrame {
  bbox: BBoxLike
  camera: CameraStateLike
  dimensions: DimensionsLike
  padding: number
}

/**
 * World→viewport affine in the shape labelFlex and cpuPicking consume.
 * Only valid for angle 0 (the app never rotates the camera).
 *   viewportX = worldX * k + tx
 *   viewportY = worldY * ySign * k + ty
 */
export interface ViewportAffine {
  k: number
  tx: number
  ty: number
  ySign: number
}

// ---------------------------------------------------------------------------------------------
// Matrix primitives — port of utils/matrices.ts verbatim
// ---------------------------------------------------------------------------------------------

/** :fp matrices.ts:5-7 */
export function identity(): Float32Array {
  return Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1)
}

/** :fp matrices.ts:11-14 */
export function scale(m: Float32Array, x: number, y?: number): Float32Array {
  m[0] = x
  m[4] = typeof y === 'number' ? y : x
  return m
}

/** :fp matrices.ts:16-24 */
export function rotate(m: Float32Array, r: number): Float32Array {
  const s = Math.sin(r), c = Math.cos(r)
  m[0] = c; m[1] = s; m[3] = -s; m[4] = c
  return m
}

/** :fp matrices.ts:26-30 */
export function translate(m: Float32Array, x: number, y: number): Float32Array {
  m[6] = x; m[7] = y
  return m
}

/** :fp matrices.ts:32-59 — multiply(a, b) writes the composition into `a` and returns it.
 *  READ IT AS AN OPERATOR, not as an array product: because multiplyVec2 applies a matrix as a
 *  ROW-vector product (v·A, matrices.ts:61-69), the result maps a point by applying **b first,
 *  then a** — i.e. `multiply(a, b)` is `a ∘ b`. This is the convention matrixFromCamera's chain
 *  depends on (coordinates.ts:52-63: the translate written LAST runs FIRST), and getting it
 *  backwards is invisible at angle 0 for the LINEAR part — only the translation goes wrong. */
export function multiply<T extends Float32Array | number[]>(a: T, b: Float32Array | number[]): T {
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

/** :fp matrices.ts:61-69 — multiplyVec2(a, b, z) applies the 3×3 matrix a to the 2D point b
 *  (with implicit homogeneous z). */
export function multiplyVec2(a: Float32Array | number[], b: Point, z = 1): Point {
  const a00 = a[0], a01 = a[1], a10 = a[3], a11 = a[4], a20 = a[6], a21 = a[7]
  const b0 = b.x, b1 = b.y
  return { x: b0 * a00 + b1 * a10 + a20 * z, y: b0 * a01 + b1 * a11 + a21 * z }
}

// ---------------------------------------------------------------------------------------------
// Correction ratio — port of utils/coordinates.ts getCorrectionRatio
// ---------------------------------------------------------------------------------------------

/** :fp utils/coordinates.ts:12-33 — the factor that makes two nodes touch opposite sides of the
 *  stage at camera ratio 1 whatever the two aspect ratios are. */
export function getCorrectionRatio(viewport: DimensionsLike, graph: DimensionsLike): number {
  const viewportRatio = viewport.height / viewport.width
  const graphRatio = graph.height / graph.width
  if ((viewportRatio < 1 && graphRatio > 1) || (viewportRatio > 1 && graphRatio < 1)) return 1
  return Math.min(Math.max(graphRatio, 1 / graphRatio), Math.max(1 / viewportRatio, viewportRatio))
}

// ---------------------------------------------------------------------------------------------
// Camera matrix — port of utils/coordinates.ts matrixFromCamera / getMatrixImpact
// ---------------------------------------------------------------------------------------------

/** :fp utils/coordinates.ts:36-81 — builds a 3×3 Float32Array matrix from the camera state,
 *  viewport dimensions, graph dimensions and padding. When inverse is true, builds the inverse
 *  matrix (viewport→framed). */
export function matrixFromCamera(
  state: CameraStateLike,
  viewportDimensions: DimensionsLike,
  graphDimensions: DimensionsLike,
  padding: number,
  inverse?: boolean,
): Float32Array {
  const { angle, ratio, x, y } = state
  const { width, height } = viewportDimensions
  const matrix = identity()
  const smallestDimension = Math.min(width, height) - 2 * padding
  const correctionRatio = getCorrectionRatio(viewportDimensions, graphDimensions)

  if (!inverse) {
    multiply(matrix, scale(identity(), 2 * (smallestDimension / width) * correctionRatio, 2 * (smallestDimension / height) * correctionRatio))
    multiply(matrix, rotate(identity(), -angle))
    multiply(matrix, scale(identity(), 1 / ratio))
    multiply(matrix, translate(identity(), -x, -y))
  } else {
    multiply(matrix, translate(identity(), x, y))
    multiply(matrix, scale(identity(), ratio))
    multiply(matrix, rotate(identity(), angle))
    multiply(matrix, scale(identity(), width / smallestDimension / 2 / correctionRatio, height / smallestDimension / 2 / correctionRatio))
  }
  return matrix
}

/** :fp utils/coordinates.ts:98-105 — the factor that cancels the matrix's effect on lengths,
 *  used by the GL programs to size nodes/edges correctly regardless of zoom and rotation. */
export function getMatrixImpact(matrix: Float32Array, cameraState: CameraStateLike, viewportDimensions: DimensionsLike): number {
  const { x, y } = multiplyVec2(matrix, { x: Math.cos(cameraState.angle), y: Math.sin(cameraState.angle) }, 0)
  return 1 / Math.sqrt(Math.pow(x, 2) + Math.pow(y, 2)) / viewportDimensions.width
}

// ---------------------------------------------------------------------------------------------
// Graph dimensions & normalization — port of sigma.ts getGraphDimensions and
// utils/normalization.ts createNormalizationFunction (parameters only)
// ---------------------------------------------------------------------------------------------

/** :fp sigma.ts:1855-1861 — getGraphDimensions. The per-axis width/height, individually
 *  guarded by `|| 1` (NOT the same guard as the normalisation's span guard). */
export function graphDimensionsOf(bbox: BBoxLike): DimensionsLike {
  return {
    width: bbox.x[1] - bbox.x[0] || 1,
    height: bbox.y[1] - bbox.y[0] || 1,
  }
}

/** :fp utils/normalization.ts:12-43 — the parameters createNormalizationFunction would build:
 *  a uniform span `Math.max(maxX-minX, maxY-minY)` and the bbox centre, with the fork's own
 *  degenerate-input guards. */
export function normalizationOf(bbox: BBoxLike): { span: number; cx: number; cy: number } {
  const [minX, maxX] = bbox.x
  const [minY, maxY] = bbox.y
  let span = Math.max(maxX - minX, maxY - minY)
  let cx = (maxX + minX) / 2
  let cy = (maxY + minY) / 2
  if (span === 0 || Math.abs(span) === Infinity || Number.isNaN(span)) span = 1
  if (Number.isNaN(cx)) cx = 0
  if (Number.isNaN(cy)) cy = 0
  return { span, cx, cy }
}

// ---------------------------------------------------------------------------------------------
// Framed graph ↔ viewport — port of sigma.ts framedGraphToViewport / viewportToFramedGraph
// ---------------------------------------------------------------------------------------------

/** Build the forward 3×3 matrix for a frame, optionally supplying an already-built matrix.
 *  This is the helper that framedGraphToViewport / viewportToFramedGraph use. */
function buildMatrix(frame: ViewFrame): Float32Array {
  return matrixFromCamera(frame.camera, frame.dimensions, graphDimensionsOf(frame.bbox), frame.padding)
}

function buildInvMatrix(frame: ViewFrame): Float32Array {
  return matrixFromCamera(frame.camera, frame.dimensions, graphDimensionsOf(frame.bbox), frame.padding, true)
}

/** :fp sigma.ts:2218-2244 — framedGraphToViewport: a point in the NORMALISED [0,1]² frame to
 *  viewport CSS px. An optional matrix can be supplied (the fork's `override.matrix`). */
export function framedGraphToViewport(coordinates: Point, frame: ViewFrame, matrix?: Float32Array): Point {
  const m = matrix ?? buildMatrix(frame)
  const { width, height } = frame.dimensions
  const viewportPos = multiplyVec2(m, coordinates)
  return {
    x: ((1 + viewportPos.x) * width) / 2,
    y: ((1 - viewportPos.y) * height) / 2,
  }
}

/** :fp sigma.ts:2247-2271 — viewportToFramedGraph: a viewport CSS px point to the NORMALISED
 *  [0,1]² frame. An optional inverse matrix can be supplied. NaN components are zeroed (the
 *  fork's guard for a zero-sized container). */
export function viewportToFramedGraph(coordinates: Point, frame: ViewFrame, matrix?: Float32Array): Point {
  const m = matrix ?? buildInvMatrix(frame)
  const { width, height } = frame.dimensions
  const res = multiplyVec2(m, {
    x: (coordinates.x / width) * 2 - 1,
    y: 1 - (coordinates.y / height) * 2,
  })
  if (Number.isNaN(res.x)) res.x = 0
  if (Number.isNaN(res.y)) res.y = 0
  return res
}

// ---------------------------------------------------------------------------------------------
// World-space matrix — the display pipeline's u_matrix
// ---------------------------------------------------------------------------------------------

/**
 * THE pipeline matrix: world coordinates -> clip, with the bbox NORMALISATION folded in.
 *
 * The fork hands the GL programs a FRAMED-space matrix (`matrixFromCamera`) and normalises every
 * node/edge position into the [0,1]² frame in `process()` (sigma.ts:749-757) before writing the
 * instance buffers — which is exactly why a bbox change forces a full buffer refill. The plan
 * (docs/sigma-ectomy-plan.md Part 3 displayPipeline) folds that normalisation INTO the matrix so
 * the buffers hold RAW WORLD positions and never need a refill on a bbox ease.
 *
 * The composition is `M_world = M_framed · N` where N maps world -> framed:
 *
 *   N = [ 1/span  0      (0.5 - cx/span) ]
 *       [  0     1/span  (0.5 - cy/span) ]
 *       [  0       0            1        ]
 *
 * PIXEL PARITY (derived in session notes; the tests in displayPipeline.test.ts pin the numbers):
 * for an ANGLE-0 camera the normalisation is a uniform 1/span scale, and `matrixFromCamera`'s
 * `smallestDimension·correctionRatio` is span-independent. So the world-space pair (u_matrix =
 * M_world, u_correctionRatio = getMatrixImpact(M_world)) renders pixel-IDENTICAL to the fork's
 * framed pair (M_framed, getMatrixImpact(M_framed)) while writing every a_size/a_radius verbatim
 * (no span factor anywhere in the buffers). A bbox ease changes the matrix and correctionRatio
 * (cheap uniform updates) — never the buffers.
 *
 * WHY THE SIZES NEED NO SPAN FACTOR, in one sentence: folding N into the matrix divides the
 * matrix by span, which multiplies `getMatrixImpact`'s correctionRatio by span, so a size written
 * in world units picks up `impact_world = span × impact_framed` — and that span CANCELS the 1/span
 * the matrix now carries, because the vertex shaders add the size offset in PRE-matrix space
 * (`a_position + diffVector` is formed first and the sum is multiplied by `u_matrix` afterwards),
 * so both the position and the offset ride the same 1/span.
 */
export function worldMatrixFromFrame(frame: ViewFrame): Float32Array {
  const m = matrixFromCamera(frame.camera, frame.dimensions, graphDimensionsOf(frame.bbox), frame.padding)
  const { span, cx, cy } = normalizationOf(frame.bbox)
  // N as a column-major 3×3 (translate live in indices 6/7).
  const n = Float32Array.of(1 / span, 0, 0, 0, 1 / span, 0, 0.5 - cx / span, 0.5 - cy / span, 1)
  // ORDER, and why it is this way round: multiplyVec2 applies a matrix as a ROW-vector product
  // (v·A, matrices.ts:61-69), so `multiply(a, b)` (matrices.ts:32-59) yields the operator a∘b —
  // b is applied to the point FIRST. That is exactly how matrixFromCamera reads: its successive
  // `multiply(matrix, X)` calls (coordinates.ts:52-63) APPEND X to the front of the chain, which
  // is why the translate(-x,-y) written LAST is the transform applied FIRST. So N (world→framed)
  // must be the SECOND argument to land before M_framed. `m` is freshly allocated, so mutating
  // it in place is safe.
  return multiply(m, n)
}

// ---------------------------------------------------------------------------------------------
// Graph ↔ viewport — port of sigma.ts graphToViewport / viewportToGraph, composing
// normalisation + framed conversions.
// ---------------------------------------------------------------------------------------------

/** Normalise a world point through the frame's bbox (the fork's
 *  createNormalizationFunction applied to world coordinates). */
function normalize(world: Point, frame: ViewFrame): Point {
  const { span, cx, cy } = normalizationOf(frame.bbox)
  return { x: 0.5 + (world.x - cx) / span, y: 0.5 + (world.y - cy) / span }
}

/** Denormalise a framed point back to world coordinates. */
function denormalize(framed: Point, frame: ViewFrame): Point {
  const { span, cx, cy } = normalizationOf(frame.bbox)
  return { x: cx + span * (framed.x - 0.5), y: cy + span * (framed.y - 0.5) }
}

/** :fp sigma.ts:2298-2305 — graphToViewport: world coordinates (the graph's own coordinate
 *  system) to viewport CSS px. The plan's "worldToViewport". */
export function graphToViewport(world: Point, frame: ViewFrame): Point {
  return framedGraphToViewport(normalize(world, frame), frame)
}

/** :fp sigma.ts:2284-2294 — viewportToGraph: viewport CSS px to world coordinates. The plan's
 *  "viewportToWorld". */
export function viewportToGraph(viewport: Point, frame: ViewFrame): Point {
  return denormalize(viewportToFramedGraph(viewport, frame), frame)
}

/** Alias for graphToViewport — the plan's "worldToViewport" name. */
export const worldToViewport = graphToViewport

/** Alias for viewportToGraph — the plan's "viewportToWorld" name. */
export const viewportToWorld = viewportToGraph

// ---------------------------------------------------------------------------------------------
// viewportAffine — closed-form world→viewport affine (angle 0 only)
// ---------------------------------------------------------------------------------------------

/**
 * Closed-form world→viewport affine at angle 0. Returns a ViewportAffine whose
 *   viewportX = worldX * k + tx
 *   viewportY = worldY * ySign * k + ty
 * where ySign is always -1 (the fork's y-flip). The affine is derived from the same matrix
 * chain the fork's matrixFromCamera + normalisation compose, but computed in f64 so that
 * repeated evaluation (once per candidate node per label pass) is cheaper than a Float32Array
 * multiply per call.
 *
 * Null when the transform is degenerate (e.g., zero-sized container, collapsed bbox, or
 * non-zero camera angle — the app never rotates, and the affine's diagonal form does not
 * support rotation).
 */
export function viewportAffine(frame: ViewFrame): ViewportAffine | null {
  if (frame.camera.angle !== 0) return null
  const { width, height } = frame.dimensions
  const { span, cx, cy } = normalizationOf(frame.bbox)
  const smallestDimension = Math.min(width, height) - 2 * frame.padding
  const cr = getCorrectionRatio(frame.dimensions, graphDimensionsOf(frame.bbox))
  const G = (smallestDimension * cr) / frame.camera.ratio
  const k = G / span
  if (!Number.isFinite(k) || k === 0) return null
  const tx = width / 2 + G * (0.5 - frame.camera.x - cx / span)
  const ty = height / 2 - G * (0.5 - frame.camera.y - cy / span)
  return { k, tx, ty, ySign: -1 }
}

// ---------------------------------------------------------------------------------------------
// viewport→world closed-form mapping (the inverse of viewportAffine at angle 0)
// ---------------------------------------------------------------------------------------------

/**
 * Closed-form viewport→world mapping for any camera angle. Returns a function that maps
 * viewport CSS px to world coordinates, frozen against the supplied frame (the same contract as
 * the dragMapping snapshot pattern). The returned function reproduces the fork's NaN-zeroing
 * guard, so a degenerate container (zero width/height) still answers with a finite point instead
 * of NaN.
 *
 * Derivation. From the fork's forward chain (matrixFromCamera applied to the normalised
 * point, with G = sd·cr / ratio and px/py the framed coordinates):
 *   xv = W/2 + G·[cosθ·(px−x) + sinθ·(py−y)]      yv = H/2 − G·[−sinθ·(px−x) + cosθ·(py−y)]
 * Define A = (xv − W/2)/G and B = (H/2 − yv)/G, so [A;B] = R·[px−x; py−y] with R orthogonal;
 * the inverse is Rᵀ, and world = denormalize(px, py):
 *   wx = cx + span·(x − 0.5 + cosθ·A − sinθ·B)
 *   wy = cy + span·(y − 0.5 + sinθ·A + cosθ·B)
 * At angle 0 this collapses to the familiar two-multiply-per-axis form.
 */
export function createViewportToWorldMapping(frame: ViewFrame): (viewportPoint: Point) => Point {
  const { width, height } = frame.dimensions
  const { span, cx, cy } = normalizationOf(frame.bbox)
  const smallestDimension = Math.min(width, height) - 2 * frame.padding
  const cr = getCorrectionRatio(frame.dimensions, graphDimensionsOf(frame.bbox))
  const G = (smallestDimension * cr) / frame.camera.ratio
  const cos = Math.cos(frame.camera.angle)
  const sin = Math.sin(frame.camera.angle)

  // Collect everything that does not depend on the pointer.
  const halfW = width / 2
  const halfH = height / 2
  const xBase = cx + span * (frame.camera.x - 0.5)
  const yBase = cy + span * (frame.camera.y - 0.5)

  return (viewportPoint: Point): Point => {
    const A = (viewportPoint.x - halfW) / G
    const B = (halfH - viewportPoint.y) / G
    let wx = xBase + span * (cos * A - sin * B)
    let wy = yBase + span * (sin * A + cos * B)
    // The fork zeroes a NaN component of its inverse (sigma.ts:2268) — the way a zero-sized
    // container surfaces. Infinity cannot survive the multiply of finite factors either, so
    // Number.isFinite covers both and keeps a degenerate frame from ever reaching the kernel
    // as a pin.
    if (!Number.isFinite(wx)) wx = 0
    if (!Number.isFinite(wy)) wy = 0
    return { x: wx, y: wy }
  }
}

// ---------------------------------------------------------------------------------------------
// getViewportZoomedState — port of sigma.ts:2164-2186
// ---------------------------------------------------------------------------------------------

/** :fp sigma.ts:114-121 — camera.getBoundedRatio, ported. Clamps ratio to [min, max] if
 *  those bounds are numbers. */
export function getBoundedRatio(ratio: number, min = MIN_CAMERA_RATIO, max = MAX_CAMERA_RATIO): number {
  let r = ratio
  if (typeof min === 'number') r = Math.max(r, min)
  if (typeof max === 'number') r = Math.min(r, max)
  return r
}

/** :fp sigma.ts:2164-2186 — getViewportZoomedState: given a viewport target (the cursor
 *  position in CSS px) and a new ratio, returns the camera state that keeps the graph point
 *  under the cursor stationary while zooming to that ratio. The fork's instance-bound
 *  min/max and viewport dimensions are supplied via the frame + settings. */
export function getViewportZoomedState(
  viewportTarget: Point,
  newRatio: number,
  frame: ViewFrame,
): CameraStateLike {
  const { ratio, angle, x, y } = frame.camera
  const clamped = getBoundedRatio(newRatio)
  newRatio = clamped
  const ratioDiff = newRatio / ratio

  const center: Point = { x: frame.dimensions.width / 2, y: frame.dimensions.height / 2 }
  const graphMousePosition = viewportToFramedGraph(viewportTarget, frame)
  const graphCenterPosition = viewportToFramedGraph(center, frame)

  return {
    angle,
    x: (graphMousePosition.x - graphCenterPosition.x) * (1 - ratioDiff) + x,
    y: (graphMousePosition.y - graphCenterPosition.y) * (1 - ratioDiff) + y,
    ratio: newRatio,
  }
}

// ---------------------------------------------------------------------------------------------
// scaleSize — port of sigma.ts:2425-2434
// ---------------------------------------------------------------------------------------------

/** :fp sigma.ts:2425-2434 — scaleSize with the app's settings (itemSizesReference "screen" —
 *  settings.ts:151). The fork's general formula is:
 *    (size / zoomToSizeRatioFunction(cameraRatio)) *
 *    (itemSizesReference === "positions" ? cameraRatio * graphToViewportRatio : 1)
 *  With "screen" the second factor is 1, so scaleSize = size / sqrt(cameraRatio).
 *  The `graphToViewportRatio` branch is only needed by the "positions" reference mode, which
 *  this app does not use. */
export function scaleSize(size: number, cameraRatio: number): number {
  return size / ZOOM_TO_SIZE_RATIO(cameraRatio)
}

// ---------------------------------------------------------------------------------------------
// Camera state comparison
// ---------------------------------------------------------------------------------------------

/** Straightforward equality of four scalars — cheap enough to call on every mousemove. */
export function sameCameraState(a: CameraStateLike, b: CameraStateLike): boolean {
  return a.x === b.x && a.y === b.y && a.ratio === b.ratio && a.angle === b.angle
}