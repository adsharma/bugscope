import type { BBox } from './forceSeam.ts'

// Pointer -> world for a node drag, computed from a SNAPSHOT of sigma's frame instead of from
// sigma's live state. Kept out of SigmaGraphView so the arithmetic is testable in a node
// environment (importing the sigma root entry evaluates WebGL2RenderingContext at module scope
// and throws outside a browser).
//
// WHY THIS EXISTS: `renderer.viewportToGraph(event)` inverts through whatever normalization is
// pinned RIGHT NOW, and the pinned frame is grow-only — it re-pins to 1.5x the node extent as
// soon as anything leaves it. Chain those two facts during a drag and you get a feedback loop:
//
//   pointer past the graph outline -> pin lands outside the frame -> frame grows 1.5x ->
//   the SAME screen pixel now inverts to a point 1.5x further out -> pin lands further out -> ...
//
// Measured on the 25-node fixture: 10x span in ~95 frames, 1e13 in three seconds, and it keeps
// running with a perfectly stationary pointer. The two halves of the fix are (1) freeze the
// pinned bbox for the length of the drag (SigmaGraphView skips both the re-pin and the bbox ease
// while a drag is live) and (2) invert through the snapshot below rather than through live state,
// so even a bbox that somehow moved cannot move the world point under the pointer.
//
// THE CHAIN, mirrored exactly (sigma.ts viewportToGraph:2284 = normalizationFunction.inverse ∘
// viewportToFramedGraph:2249):
//
//   clip   = (px/width·2 − 1,  1 − py/height·2)
//   framed = M⁻¹ · clip,  M⁻¹ = T(camX,camY)·S(ratio)·R(angle)·S(w/(2·sd·cr), h/(2·sd·cr))
//                               (utils/coordinates.ts matrixFromCamera, inverse branch)
//   world  = (centre + span·(framed − 0.5))            (utils/normalization.ts inverse)
//
// with sd = min(w,h) − 2·stagePadding, cr = getCorrectionRatio(viewport, graphDimensions), and
// span/centre from the SAME bbox that produced graphDimensions. That last point is the one piece
// of sigma this module deliberately does not reproduce: sigma reads graphDimensions from the LIVE
// custom bbox but the normalization from whatever process() last built, so between a
// setCustomBBox and the next render its own inverse is internally inconsistent. One frozen bbox
// feeds both halves here, which is the consistent reading of the same math.
//
// The matrix is written out in closed form rather than assembled from 3x3 primitives: the chain
// is four fixed factors with angle 0 in this app, and dragMapping.test.ts checks it against a
// literal transcription of sigma's own identity/scale/rotate/translate/multiply pipeline (the
// same oracle strategy labelFlex.test.ts uses for the forward direction).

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

export interface DragMappingInput {
  /** The pinned custom bbox. Snapshotted at drag start and held for the whole drag. */
  bbox: BBox
  /** Camera state. Re-snapshotted when the user zooms mid-drag — the camera is not part of the
   *  feedback loop, so folding a real camera move in is safe and keeps the node under the cursor. */
  camera: CameraStateLike
  /** renderer.getDimensions() */
  dimensions: DimensionsLike
  /** renderer.getStagePadding() */
  padding: number
}

/** Viewport pixel -> world coordinates, frozen against one (bbox, camera, viewport) snapshot. */
export type DragMapping = (viewportPoint: Point) => Point

/**
 * sigma's `getCorrectionRatio` (utils/coordinates.ts:12), verbatim in behaviour: the factor that
 * makes two nodes touch opposite sides of the stage at camera ratio 1 whatever the two aspect
 * ratios are.
 */
export function correctionRatioFor(viewport: DimensionsLike, graph: DimensionsLike): number {
  const viewportRatio = viewport.height / viewport.width
  const graphRatio = graph.height / graph.width
  if ((viewportRatio < 1 && graphRatio > 1) || (viewportRatio > 1 && graphRatio < 1)) return 1
  return Math.min(Math.max(graphRatio, 1 / graphRatio), Math.max(1 / viewportRatio, viewportRatio))
}

/**
 * sigma's `getGraphDimensions` (sigma.ts:1855) for a given bbox — note the per-axis `|| 1`, which
 * is NOT the same guard as the normalization's (that one takes the max of the two spans first).
 */
export function graphDimensionsOf(bbox: BBox): DimensionsLike {
  return {
    width: bbox.x[1] - bbox.x[0] || 1,
    height: bbox.y[1] - bbox.y[0] || 1,
  }
}

/**
 * The normalization parameters `createNormalizationFunction(bbox)` (utils/normalization.ts:12)
 * would build: one uniform span for both axes plus the bbox centre, with the fork's own
 * degenerate-input guards.
 */
export function normalizationOf(bbox: BBox): { span: number; cx: number; cy: number } {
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

/**
 * Build the frozen pointer -> world map for one drag.
 *
 * Everything that does not depend on the pointer is computed once here, so a mousemove costs two
 * multiplies and two adds per axis — no matrix assembly, and no read of sigma state that could
 * have moved since the drag started.
 */
export function createDragMapping({ bbox, camera, dimensions, padding }: DragMappingInput): DragMapping {
  const { width, height } = dimensions
  const { span, cx, cy } = normalizationOf(bbox)
  const smallestDimension = Math.min(width, height) - 2 * padding
  const cr = correctionRatioFor(dimensions, graphDimensionsOf(bbox))

  // The inverse camera matrix's linear part: ratio · R(angle) · diag(kx, ky).
  const kx = width / smallestDimension / 2 / cr
  const ky = height / smallestDimension / 2 / cr
  const cos = Math.cos(camera.angle)
  const sin = Math.sin(camera.angle)
  const m00 = camera.ratio * cos * kx
  const m01 = camera.ratio * -sin * ky
  const m10 = camera.ratio * sin * kx
  const m11 = camera.ratio * cos * ky

  return (viewportPoint: Point): Point => {
    const clipX = (viewportPoint.x / width) * 2 - 1
    const clipY = 1 - (viewportPoint.y / height) * 2
    let framedX = camera.x + m00 * clipX + m01 * clipY
    let framedY = camera.y + m10 * clipX + m11 * clipY
    // sigma zeroes a NaN component here (sigma.ts:2268); a zero-sized container is the way to get
    // one. Infinity cannot survive the multiply either, so the finite test covers both and keeps a
    // degenerate frame from ever reaching the kernel as a pin.
    if (!Number.isFinite(framedX)) framedX = 0
    if (!Number.isFinite(framedY)) framedY = 0
    return {
      x: cx + span * (framedX - 0.5),
      y: cy + span * (framedY - 0.5),
    }
  }
}

/** Has the camera actually moved? Four scalars — cheap enough to check on every mousemove. */
export function sameCameraState(a: CameraStateLike, b: CameraStateLike): boolean {
  return a.x === b.x && a.y === b.y && a.ratio === b.ratio && a.angle === b.angle
}
