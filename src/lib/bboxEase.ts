// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.
import type { BBox } from './forceSeam.ts'

// The animated fit. A pure reducer over the pinned normalization frame, kept out of
// GraphView so it is testable in a node environment (importing the sigma root entry
// evaluates WebGL2RenderingContext at module scope and throws outside a browser).
//
// WHAT THIS REPLACES. `setCustomBBox` is the ONLY thing in this view that changes scale: sigma
// rebuilds `createNormalizationFunction(customBBox)` inside process(), so every node re-projects
// on the very next repaint. `camera.animatedReset({duration: 400})` — the call this app used to
// treat as its zoom-to-fit — animates the camera toward {x:0.5, y:0.5, ratio:1, angle:0}, which
// is EXACTLY where an untouched camera already sits, so on the normal path it emits nothing at
// all (core/camera.ts:157 only emits when the state really moved). The whole visible "fit" was
// the one-frame bbox swap underneath it: a measured x1.3426 scale jump with the worst node
// travelling 158.9px in a single frame on the 25-node fixture, plus three more instant jumps
// (x0.701 / x0.773 / x0.919) at the mid-run grow re-pins.
//
// So the bbox IS the animation, and it has to be eased rather than swapped. The camera reset is
// still fired alongside the final ease, for the one case it is not a no-op: a camera the user
// panned or zoomed away from home (post-drill drift) really does have somewhere to travel.
//
// THE CURVE. Cubic smoothstep (3t² − 2t³) over BBOX_EASE_DURATION_MS, with every edge of the box
// interpolated linearly in t between the box the ease started from and the target. Chosen over an
// exponential/EMA for two reasons: it starts and ends at zero velocity (an EMA's first frame is
// its biggest jump, which is the artefact being removed), and it TERMINATES — the loop can park
// on a known frame instead of chasing an asymptote past a fudge threshold.
//
// THE BUDGET. What the eye sees is the normalized scale k ∝ 1/span (sigma divides by
// max(bboxWidth, bboxHeight)), so the thing to keep small is the per-frame |Δk|/k. Smoothstep's
// peak velocity is 1.5/duration, i.e. 1.5/18 ≈ 8.3% of the total change on one 60fps frame of a
// 300ms ease; against the measured worst case (x1.3426, i.e. the span shrinking to 0.745 of
// itself) that peaks at ≈2.5% per frame, and against the worst grow re-pin (x1.427 span) at
// ≈2.9%. Both sit under the 3% budget that reads as motion rather than as a cut.
//
// INTERRUPTION. A new target mid-ease re-seeds `from` at the CURRENT box and restarts t, so each
// edge still travels monotonically — to the new target instead of the old one. That is the path a
// grow re-pin takes while an earlier ease is still running, and the path a graph swap takes when
// the seed effect hands the frame a completely new box.

/** Ease length in ms. 300 at 60fps ≈ 18 frames — see "THE BUDGET" above. */
export const BBOX_EASE_DURATION_MS = 300

export interface BBoxEase {
  /** The box the ease started from. */
  from: BBox
  /** The box it is travelling to. */
  to: BBox
  /** The box to pin THIS frame. */
  current: BBox
  /** Milliseconds elapsed, capped at the duration. */
  elapsed: number
  /** True once `current` is exactly `to`. The frame loop may park again. */
  done: boolean
}

/** Cubic smoothstep, clamped to [0, 1]. Zero velocity at both ends, peak velocity 1.5 at t=0.5. */
export function smoothstep(t: number): number {
  if (!(t > 0)) return 0
  if (t >= 1) return 1
  return t * t * (3 - 2 * t)
}

/** Are two boxes the same box? Guards against restarting an ease that has nowhere to go. */
export function bboxesEqual(a: BBox, b: BBox): boolean {
  return a.x[0] === b.x[0] && a.x[1] === b.x[1] && a.y[0] === b.y[0] && a.y[1] === b.y[1]
}

function lerpBBox(from: BBox, to: BBox, t: number): BBox {
  return {
    x: [from.x[0] + (to.x[0] - from.x[0]) * t, from.x[1] + (to.x[1] - from.x[1]) * t],
    y: [from.y[0] + (to.y[0] - from.y[0]) * t, from.y[1] + (to.y[1] - from.y[1]) * t],
  }
}

/**
 * Start (or re-aim) an ease. `from` is where the frame is pinned right now — mid-ease that is the
 * eased box, not the box the previous ease started from, which is what keeps an interrupted ease
 * continuous.
 */
export function beginBboxEase(from: BBox, to: BBox): BBoxEase {
  return { from, to, current: from, elapsed: 0, done: bboxesEqual(from, to) }
}

/**
 * One frame of ease. Returns the NEXT state; the caller pins `next.current` and drops the ease
 * once `next.done`. `dtMs` is real elapsed time (the rAF loop hands its callbacks no timestamp,
 * so the caller measures it) — clamp it upstream so a backgrounded tab does not jump the curve.
 */
export function stepBboxEase(ease: BBoxEase, dtMs: number): BBoxEase {
  if (ease.done) return ease
  const elapsed = Math.min(BBOX_EASE_DURATION_MS, ease.elapsed + Math.max(0, dtMs))
  if (elapsed >= BBOX_EASE_DURATION_MS) {
    // Land exactly on the target rather than on smoothstep(1)·(to−from), which float error can
    // leave a hair short — the park test and the drag snapshot both want the true box.
    return { ...ease, current: ease.to, elapsed, done: true }
  }
  return {
    ...ease,
    current: lerpBBox(ease.from, ease.to, smoothstep(elapsed / BBOX_EASE_DURATION_MS)),
    elapsed,
    done: false,
  }
}

/** The scale factor sigma derives from a box: k ∝ 1/max(width, height). The eye's units. */
export function bboxScale(bbox: BBox): number {
  const span = Math.max(bbox.x[1] - bbox.x[0], bbox.y[1] - bbox.y[0])
  return span > 0 ? 1 / span : 1
}
