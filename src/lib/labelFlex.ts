import type { MutablePosition } from './forceSeam.ts'
import type { FlexParams } from './sage/field/altitude/flex.ts'

// The sigma-side half of the flex label budget, kept out of GraphView so the arithmetic is
// testable in a node environment (importing the sigma root entry evaluates WebGL2RenderingContext
// at module scope and throws outside a browser).
//
// WHAT FLEX IS DOING HERE: labels used to be a fixed set computed in App (top-N by degree, plus the
// focused node, plus whatever was just expanded) — a WORLD-space decision that ignored where the
// camera was. FlexSet replaces the world-space half with a per-frame SCREEN-space competition: the
// candidates are the nodes actually in view, they are ranked by distance to the viewport centre,
// and the nearest `budget` of them win. The force renderer still consumes App's `labelNodeIds`
// untouched; only the sigma path competes.
//
// THE TRANSFORM. FlexSet wants `sx = pos[2i]·k + tx`, `sy = pos[2i+1]·k + ty` — one uniform scale
// and a translation. Sigma composes two affine maps to get from world to viewport: the
// normalization into [0,1]² built from the custom bbox (utils/normalization.ts — a uniform scale
// about the bbox centre) and the camera matrix (utils/coordinates.ts matrixFromCamera). Reading
// that source, with angle 0 (bugscope never rotates the camera) the composition is
//   x_px =  K·x + tx        y_px = -K·y + ty,      K = smallestDimension·correctionRatio / (cameraRatio · normalizationRatio)
// i.e. a single magnitude with the y axis flipped, because framedGraphToViewport finishes with
// `y = (1 - clipY)·height/2`. The affine is now the CLOSED FORM from the owned coordinate
// authority (src/render/viewTransform.ts viewportAffine), computed at f64 directly from the
// frame — replacing the old runtime strategy of PROBING sigma's `graphToViewport` at three
// points (origin → (tx,ty), (1,0) → K, (0,1) → y scale). The probes were three 3x3 matrix
// multiplications per frame; the closed form is three multiplications per frame total. The
// probe RECOVERY (`affineFromProbes` below) is kept as the testing oracle: labelFlex.test.ts
// asserts the closed form equals the probe recovery within 1e-9 across several zooms.
//
// One residual lag, deliberately accepted (now historical): the probe path rebuilt the camera
// matrix but NOT the normalization, which sigma only recomputes inside process(). So on a frame
// where the custom bbox was just re-pinned, the probe paired the new bbox's graphDimensions
// with the previous bbox's normalization. The closed form pairs ONE live frame — the same bbox
// feeds the normalization and the graphDimensions — which is the plan's "strictly more
// consistent" reading.

/** basisWorld = pinned frame span / this. See `labelFlexParams` for why the choice cancels out. */
export const LABEL_BASIS_DIVISOR = 40

/** Presence band (px). flex.ts's own test fixture uses 6/18; kept, because with the basis below it
 *  lands exactly where it should — see `labelFlexParams`. */
export const LABEL_FADE_LO = 6
export const LABEL_FADE_HI = 18

/** Allocation ceiling (px). Never reached at these bases; carried from flex.ts's fixture so the
 *  clamp branch is exercised the way the module expects. */
export const LABEL_MAX_PX = 260

/** Live-set score discount. flex.ts defaults to 0.7 (a challenger must be ~16% closer in linear
 *  distance to steal a slot); 0.5 raises that to ~29%. Labels are chosen deliberately stickier than
 *  the cards flex was written for: a card swapping is a size wobble, a LABEL swapping is a word
 *  appearing somewhere else on the screen, which the eye catches instantly. This is the hysteresis
 *  that keeps a slow pan from strobing the label set. */
export const LABEL_STICKY = 0.5

/** Viewport cull margin (px) — flex.ts's default. A node this far outside the stage cannot have a
 *  visible label anyway, so the slop only exists to stop candidacy flickering at the edge. */
export const LABEL_CULL_MARGIN = 60

/** How many labels the data view's competition may admit. App's own policy, not flex's — the two
 *  view modes show wildly different node counts at wildly different densities. */
export const LABEL_BUDGET_DATA_DEFAULT = 5
/** Same, for the schema view — fewer nodes, more room per label. */
export const LABEL_BUDGET_SCHEMA_DEFAULT = 12

/**
 * THE LEVER-FACING HALF of `labelFlexParams` — everything about the budget competition that is
 * NOT the per-frame frame span or the view-mode budget (those still come from the caller). Grouped
 * as one bag because `leverSchema.ts`'s RENDER_LEVER_SCHEMA is the single authority for every
 * default here, the same relationship ANTIGRAVITY_LEVER_DEFAULTS has with mode.ts.
 */
export interface LabelFlexLevers {
  basisDivisor: number
  fadeLo: number
  fadeHi: number
  maxPx: number
  sticky: number
  cullMargin: number
}

/** The landed constants above, bagged — `labelFlexParams`'s default when no lever has moved. */
export const LABEL_FLEX_LEVER_DEFAULTS: LabelFlexLevers = {
  basisDivisor: LABEL_BASIS_DIVISOR,
  fadeLo: LABEL_FADE_LO,
  fadeHi: LABEL_FADE_HI,
  maxPx: LABEL_MAX_PX,
  sticky: LABEL_STICKY,
  cullMargin: LABEL_CULL_MARGIN,
}

import type { ViewportAffine } from '../render/viewTransform.ts'

/** The world→viewport affine — the shape viewTransform's closed form produces and the flex
 *  competition consumes. Owned by src/render/viewTransform.ts; re-exported here so the
 *  historical import paths (cpuPicking, GraphView, tests) keep working. */
export type { ViewportAffine } from '../render/viewTransform.ts'

export interface ProbePoint {
  x: number
  y: number
}

/**
 * Recover the affine from three `graphToViewport` probes: world (0,0), (1,0) and (0,1).
 * Returns null for a degenerate transform (zero or non-finite scale), which is what a renderer
 * with a zero-sized container or an empty bbox produces — the caller then skips the frame instead
 * of feeding NaN into the competition.
 *
 * E1: no runtime caller remains (the probes lived in GraphView and are replaced by
 * viewTransform.viewportAffine). Kept as the TESTING ORACLE — labelFlex.test.ts asserts the
 * closed form and the probe recovery agree within 1e-9.
 */
export function affineFromProbes(origin: ProbePoint, unitX: ProbePoint, unitY: ProbePoint): ViewportAffine | null {
  const k = unitX.x - origin.x
  const ky = unitY.y - origin.y
  if (!Number.isFinite(k) || k === 0) return null
  if (!Number.isFinite(ky) || !Number.isFinite(origin.x) || !Number.isFinite(origin.y)) return null
  return { k, tx: origin.x, ty: origin.y, ySign: ky / k }
}

/**
 * Flex parameters for one frame.
 *
 * `basisWorld` is the pinned frame's span over LABEL_BASIS_DIVISOR, and that choice is what makes
 * the fade band mean something stable. flex computes `alloc = min(maxPx, basisWorld·k)`, and k
 * (above) carries `1 / normalizationRatio`, where the normalization ratio IS the pinned frame's
 * span. The span therefore cancels, leaving
 *   alloc = smallestViewportDimension · correctionRatio / (cameraRatio · 40)
 * — a function of the viewport and the camera ONLY, with no dependence on how big the graph is or
 * how far the layout has expanded while settling. On a ~1200x800 stage that is ≈18.5px at the fit
 * camera (ratio 1): full presence at fadeHi 18. Zoom out 2x and it is ≈9px, still inside the band
 * so the budget still runs; zoom out past ~3x and it drops under fadeLo and every label leaves.
 * Zooming IN only raises it. In one sentence: labels are on from the fitted view inward, and fade
 * out as the graph recedes — the same rule for a 5-node schema and a 400-node database.
 */
export function labelFlexParams(
  frameSpan: number,
  budget: number,
  levers: LabelFlexLevers = LABEL_FLEX_LEVER_DEFAULTS,
): FlexParams {
  return {
    basisWorld: Math.max(1, frameSpan) / levers.basisDivisor,
    fadeLo: levers.fadeLo,
    fadeHi: levers.fadeHi,
    maxPx: levers.maxPx,
    budget: Math.max(0, budget),
    // No node here needs warming (isWarm is left off, so flex treats every candidate as warm), so
    // the stager can never bind; matching it to the budget says that explicitly.
    promotePerFrame: Math.max(0, budget),
    sticky: levers.sticky,
    cullM: levers.cullMargin,
  }
}

/**
 * Fill the interleaved position buffer FlexSet reads, in the order of `ids` (which is the dense
 * index order the competition's results come back in). The y component is pre-multiplied by
 * `ySign` so that flex's single-`k` projection reproduces sigma's flipped y exactly. Nodes with no
 * attributes left (a graph swap racing a frame) are parked far off-screen rather than at the
 * origin, so a missing node loses candidacy instead of winning it by sitting at the centre.
 */
export function fillFlexPositions(
  ids: readonly string[],
  attrsById: Map<string, MutablePosition>,
  ySign: number,
  out: Float32Array,
): void {
  for (let i = 0; i < ids.length; i++) {
    const attrs = attrsById.get(ids[i])
    if (!attrs) {
      out[2 * i] = Number.MAX_SAFE_INTEGER
      out[2 * i + 1] = Number.MAX_SAFE_INTEGER
      continue
    }
    out[2 * i] = attrs.x
    out[2 * i + 1] = attrs.y * ySign
  }
}

/** Do two id sets hold exactly the same ids? The parked label pass only repaints when they differ. */
export function sameIdSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const id of a) if (!b.has(id)) return false
  return true
}
