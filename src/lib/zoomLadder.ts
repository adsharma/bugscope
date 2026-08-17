// zoomLadder.ts — camera zoom as cluster granularity, as data.
//
// The user-visible behaviour: zooming in expands every cluster into its children ("People and
// platform" becomes "Core maintainers" + "Systems veterans"), zooming back out collapses them
// again — CONTINUOUSLY. This module owns the DECISION half of that — which view of the hierarchy
// a given camera zoom should be showing — and nothing else. No React, no sigma, no graph types:
// it maps a scalar to a ZoomView (a resting level, or a band between two adjacent levels), and
// supplies the presence curve the renderer drives every visual channel with inside a band.
//
// THREE IDEAS DO ALL THE WORK.
//
// 1. ALTITUDE IS 1/ratio. Sigma's camera ratio is "how much of the world fits on screen", and this
//    view pins its custom bbox to the settled node extent, so ratio 1 IS the fit. x = 1/ratio is
//    therefore linear magnification relative to whatever the current picture's own fit is — which
//    is exactly the property that makes it safe to swap the picture underneath: a swap changes the
//    world span (level-0 -> leaf multiplies it ~4x), and any extent-normalized altitude would jump
//    several bands on every swap and run away to the deepest rung. 1/ratio moves neither.
//
// 2. THE BANDS ARE MEASURED IN WHEEL NOTCHES. A wheel notch is a fixed 1.7x multiply in the fork
//    (captors/mouse.ts), so the ladder is laid out in powers of 1.7 and every band is made TWO
//    notches wide (LADDER_FADE = WHEEL_NOTCH²): the two interior notch rests hold a band at its
//    log-symmetric quarter points, so one notch from a plateau lands you visibly mid-crossfade and
//    the next notch carries you out the far side. Anchoring at sqrt(notch/fade) centres the band
//    on its notch lattice so no band edge ever sits on a resting zoom.
//
// 3. PRESENCE IS HERMITE IN LOG-ALTITUDE. Zoom is multiplicative — the eye reads notches, not
//    units — so the crossfade progress p is the vendored hermite roll applied to
//    log(x/enter)/log(top/enter). That is what makes the two interior notches land at the
//    symmetric p = 0.156 / 0.844 rather than at whatever linear fractions the raw altitudes
//    happen to be.
//
// What replaces the old hysteretic quantizer: inside a band BOTH levels are on screen and p is a
// pure function of x, so there is nothing to debounce — every reading, mid-animation included,
// resolves immediately (the notch's own 250ms zoom IS the crossfade). The one residue of
// hysteresis is at the edges: a band DEMOTES to a plateau only on a reading taken at rest, so the
// flurry of intermediate readings inside one wheel animation can never unmount the band it is
// scrubbing.

import { presence } from './sage/field/altitude/primitives.ts'
import { WHEEL_ZOOMING_RATIO } from '../render/settings.ts'

/** The rung below level 0: no clusters at all, the real nodes themselves. */
export const LEAF_LEVEL = -1

/** One wheel notch = one camera multiply. ONE AUTHORITY: this re-exports the captor's own
 *  `zoomingRatio` pin — the ladder's whole geometry assumes bands sit on the captor's notch
 *  lattice, so an independent literal here is a drift waiting to happen (it happened; audited). */
export const WHEEL_NOTCH = WHEEL_ZOOMING_RATIO

/** Band width multiplier: TWO NOTCHES ON PURPOSE — see the header. */
export const LADDER_FADE = WHEEL_NOTCH * WHEEL_NOTCH

/** The first band opens this many notches above the fit… */
export const LADDER_FIRST_NOTCH = 1
/** …and the last one opens this many, with the rest spread geometrically between them. */
export const LADDER_LAST_NOTCH = 4

/**
 * How much of a band's own spacing it may spend on its fade, when spacing is the tighter bound.
 * Raised from 0.5 alongside the two-notch fade: at 0.5 the crowding clamp would eat the widened
 * fade even on the two-band fixture ladder (spacing^0.5 = 1.7^1.5 ≈ 2.217 < 2.89).
 */
export const LADDER_FADE_SHARE = 0.75

/** Whether the ladder's deepest rung dissolves the clusters entirely. */
export const LADDER_INCLUDE_LEAF = true

/** One crossfade of the ladder: the two adjacent levels it connects and the altitude span the
 *  crossfade occupies. `from` is the coarser level; p rolls 0 -> 1 as x crosses [enter, top]. */
export interface LadderBand {
  from: number
  to: number
  enter: number
  top: number
}

export interface ZoomLadder {
  /** Cluster level numbers, COARSEST FIRST, with LEAF_LEVEL last when included. */
  levels: number[]
  /** Band i connects levels[i] -> levels[i+1], ascending `enter`. Empty for a dormant ladder. */
  bands: LadderBand[]
}

export interface ZoomLadderOptions {
  includeLeaf?: boolean
  /** One wheel notch = this camera multiply (default: the WHEEL_NOTCH pin). THE single knob:
   *  LADDER_FADE (= notch²), the band anchor (sqrt(notch/fade) = sqrt(1/notch)) and the spacing
   *  all DERIVE from it, so a caller can rebuild a live-reactive ladder from one value. Must match
   *  the captor's `zoomingRatio`, or the ladder drifts off the real notch lattice it is drawn in. */
  notch?: number
}

/**
 * Lay the cluster levels out as bands: level i and level i+1 meet in band i, whose span is one
 * fade width starting at the anchored notch position.
 *
 * Fewer than two rungs means there is nothing to zoom BETWEEN, so the band list is empty — a
 * dormant ladder that resolves to the base plateau forever and changes nothing.
 *
 * (`levels` is the caller's cluster level numbers, which the backend and the community fallback
 * both produce as non-negative, plus LEAF_LEVEL; a caller that passed -1 itself would produce a
 * duplicate rung.)
 */
export function buildZoomLadder(clusterLevelNumbers: number[], opts: ZoomLadderOptions = {}): ZoomLadder {
  const includeLeaf = opts.includeLeaf ?? LADDER_INCLUDE_LEAF
  const notch = opts.notch ?? WHEEL_NOTCH
  const unique = [...new Set(clusterLevelNumbers)].sort((a, b) => b - a)
  const levels = includeLeaf ? [...unique, LEAF_LEVEL] : unique

  if (levels.length < 2) return { levels, bands: [] }

  const bandCount = levels.length - 1
  // Centres each band on the notch lattice: a notch lands at notch^n, the band occupies
  // [anchor·notch^n, anchor·notch^n·fade], and anchor = sqrt(notch/fade) = sqrt(1/notch) puts
  // notch^n at the geometric position that leaves the band's edges symmetric about the notch pair
  // it spans. All derived from the single reactive `notch`.
  const fade = notch * notch
  const anchor = Math.sqrt(notch / fade)
  const exponentStep = bandCount > 1 ? (LADDER_LAST_NOTCH - LADDER_FIRST_NOTCH) / (bandCount - 1) : 0
  const spacing = notch ** exponentStep
  // With many levels the bands crowd together; a fade wider than the spacing would overlap the
  // next band's enter and break the "one notch is decisive" property, so it yields to the spacing.
  const fadeEffective = bandCount > 1 ? Math.min(fade, spacing ** LADDER_FADE_SHARE) : fade

  const bands: LadderBand[] = []
  for (let index = 0; index < bandCount; index++) {
    const enter = anchor * notch ** (LADDER_FIRST_NOTCH + exponentStep * index)
    bands.push({ from: levels[index], to: levels[index + 1], enter, top: enter * fadeEffective })
  }
  return { levels, bands }
}

/**
 * Camera ratio -> altitude. Ratio 1 is the fit, so altitude is plain magnification; anything the
 * camera could not actually be at (0, negative, NaN) reads as "at the fit".
 */
export function altitudeFromCameraRatio(ratio: number): number {
  return Number.isFinite(ratio) && ratio > 0 ? 1 / ratio : 1
}

/**
 * The crossfade progress at altitude `x` for a band spanning [enter, top]: 0 on the coarse side,
 * 1 on the fine side, the vendored hermite roll in LOG-altitude in between (idea 3 in the header).
 * A degenerate band (enter === top, which is what LADDER_FADE = 1 produces) is a hard step, which
 * is exactly the old discrete ladder: no x is ever strictly inside such a band, so only plateaus
 * ever publish. Anything the camera could not be at (non-finite, <= 0) reads as the coarse side.
 */
export function bandProgress(enter: number, top: number, x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0
  if (top === enter) return x >= enter ? 1 : 0
  return presence(0, 1, Math.log(x / enter) / Math.log(top / enter))
}

/**
 * What the camera altitude says should be on screen: one whole level at rest (a plateau — level
 * `null` is the base rung, where App keeps calling the ordinary drill builder and a dormant ladder
 * changes nothing), or a band where two adjacent levels coexist and p drives the crossfade.
 */
export type ZoomView =
  | { kind: 'plateau'; level: number | null }
  | { kind: 'band'; from: number; to: number; enter: number; top: number }

export const INITIAL_ZOOM_VIEW: ZoomView = { kind: 'plateau', level: null }

export function sameZoomView(a: ZoomView, b: ZoomView): boolean {
  if (a === b) return true
  if (a.kind === 'plateau') return b.kind === 'plateau' && a.level === b.level
  return b.kind === 'band' && a.from === b.from && a.to === b.to && a.enter === b.enter && a.top === b.top
}

/**
 * The view's identity as a picture rung, for lib/swapClass.ts's PictureKey: `null` for the base
 * plateau (which must stay indistinguishable from "ladder off" — same graph, same key), `L{n}`
 * for any other plateau, `B{from}:{to}` for a band.
 */
export function zoomViewRungKey(view: ZoomView): string | null {
  if (view.kind === 'plateau') return view.level === null ? null : `L${view.level}`
  return `B${view.from}:${view.to}`
}

/**
 * Which view altitude `x` should be showing, given the view already on screen.
 *
 * Strictly inside a band, the answer is that band — for EVERY reading, animating ones included:
 * mounting the union graph mid-notch is what lets the wheel's own 250ms zoom BE the crossfade
 * (waiting for rest would replay the old discrete pop). On a plateau the answer depends on how the
 * reading was taken: a resting reading commits it, but a mid-animation reading while a band is up
 * keeps the band — that residual hysteresis is what stops a single wheel animation from mounting
 * and unmounting the band it is passing through. A reading inside a DIFFERENT band switches
 * immediately (the crossfades chain). Exactly one publish per crossing either way.
 */
export function resolveZoomView(ladder: ZoomLadder, x: number, current: ZoomView, resting: boolean): ZoomView {
  const bands = ladder.bands
  if (bands.length === 0) {
    return current.kind === 'plateau' && current.level === null ? current : INITIAL_ZOOM_VIEW
  }

  for (const band of bands) {
    if (x > band.enter && x < band.top) {
      if (current.kind === 'band' && current.from === band.from && current.to === band.to) return current
      return { kind: 'band', from: band.from, to: band.to, enter: band.enter, top: band.top }
    }
  }

  // On a plateau (band edges included — "strictly inside" is what makes an exact-edge reading a
  // plateau reading). Only a RESTING reading may take a band down.
  if (!resting && current.kind === 'band') return current

  let index = 0
  for (const band of bands) {
    if (x >= band.top) index += 1
    else break
  }
  const level = index === 0 ? null : ladder.levels[index]
  if (current.kind === 'plateau' && current.level === level) return current
  return { kind: 'plateau', level }
}
