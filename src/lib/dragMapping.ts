// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.
import type { BBox } from './forceSeam.ts'
import {
  createViewportToWorldMapping,
  getCorrectionRatio,
  graphDimensionsOf as viewTransformGraphDimensionsOf,
  normalizationOf as viewTransformNormalizationOf,
  sameCameraState as viewTransformSameCameraState,
} from '../render/viewTransform.ts'
import type { CameraStateLike, DimensionsLike, Point } from '../render/viewTransform.ts'

// Pointer -> world for a node drag, computed from a SNAPSHOT of sigma's frame instead of from
// sigma's live state. Kept out of GraphView so the arithmetic is testable in a node
// environment (importing the sigma root entry evaluates WebGL2RenderingContext at module scope
// and throws outside a browser).
//
// E1 (the sigma-ectomy): this module is now a THIN CONSUMER of the owned coordinate authority
// (src/render/viewTransform.ts). The math it used to hand-roll — the inverse camera matrix in
// closed form, the correction ratio, the normalization parameters — lives there now, ported
// verbatim from the fork with file:line citations. The observable contract is unchanged: the
// same snapshot produces the same numbers, and createDragMapping still costs two multiplies and
// two adds per mousemove (the closed-form mapping viewTransform builds, with no matrix assembly
// per call).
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
// pinned bbox for the length of the drag (GraphView skips both the re-pin and the bbox ease
// while a drag is live) and (2) invert through the snapshot below rather than through live state,
// so even a bbox that somehow moved cannot move the world point under the pointer.
//
// THE CHAIN (mirrored exactly by viewTransform's createViewportToWorldMapping, whose derivation
// is the fork's sigma.ts viewportToGraph:2284 = normalizationFunction.inverse ∘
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

export type { CameraStateLike, DimensionsLike, Point } from '../render/viewTransform.ts'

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
 * sigma's `getCorrectionRatio` (utils/coordinates.ts:12) — owned by viewTransform now, re-exported
 * under the historical name so the callers and tests keep their import.
 */
export const correctionRatioFor = getCorrectionRatio

/**
 * sigma's `getGraphDimensions` (sigma.ts:1855) — owned by viewTransform (see there for the
 * per-axis `|| 1` guard).
 */
export const graphDimensionsOf = viewTransformGraphDimensionsOf

/**
 * The normalization parameters `createNormalizationFunction(bbox)` (utils/normalization.ts:12)
 * would build — owned by viewTransform (see there for the fork's degenerate-input guards).
 */
export const normalizationOf = viewTransformNormalizationOf

/**
 * Build the frozen pointer -> world map for one drag, in closed form via the owned coordinate
 * authority (viewTransform.createViewportToWorldMapping — angle 0). Everything that does not
 * depend on the pointer is computed once here, so a mousemove costs two multiplies and two adds
 * per axis — no matrix assembly, and no read of sigma state that could have moved since the
 * drag started.
 */
export function createDragMapping(input: DragMappingInput): DragMapping {
  // The closed form handles every camera angle (the app never rotates, but the oracle tests the
  // math does) and zeroes non-finite outputs on a degenerate container the way the fork's own
  // inverse does, so the degenerate test's finite guarantee holds.
  return createViewportToWorldMapping(input)
}

/** Has the camera actually moved? Four scalars — cheap enough to check on every mousemove.
 *  Owned by viewTransform; re-exported for the historical import path. */
export const sameCameraState = viewTransformSameCameraState
