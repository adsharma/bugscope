// zoomLadder.ts — camera zoom as cluster granularity, as data.
//
// The user-visible behaviour: zooming in expands every cluster into its children ("People and
// platform" becomes "Core maintainers" + "Systems veterans"), zooming back out collapses them
// again. This module owns the DECISION half of that — which level of the hierarchy a given camera
// zoom should be showing — and nothing else. No React, no sigma, no graph types: it maps a scalar
// to an index into a list of level numbers, and runs the small state machine that keeps that index
// from thrashing while the camera is still moving.
//
// TWO IDEAS DO ALL THE WORK.
//
// 1. ALTITUDE IS 1/ratio. Sigma's camera ratio is "how much of the world fits on screen", and this
//    view pins its custom bbox to the settled node extent, so ratio 1 IS the fit. x = 1/ratio is
//    therefore linear magnification relative to whatever the current picture's own fit is — which
//    is exactly the property that makes it safe to swap the picture underneath: a swap changes the
//    world span (level-0 -> leaf multiplies it ~4x), and any extent-normalized altitude would jump
//    several bands on every swap and run away to the deepest rung. 1/ratio moves neither.
//
// 2. THE BANDS ARE MEASURED IN WHEEL NOTCHES. A wheel notch is a fixed 1.7x multiply in the fork
//    (captors/mouse.ts), so the ladder is laid out in powers of 1.7 and every band is made
//    NARROWER than one notch (LADDER_FADE < WHEEL_NOTCH). A band narrower than a notch can never
//    span the gap between two notch positions, so one notch across a boundary is decisive and the
//    reverse notch undoes it. Anchoring at sqrt(notch/fade) centres each band inside its notch gap
//    so neither edge sits on a resting zoom.
//
// The hysteresis itself is borrowed whole from the vendored ZoomLens (presence bands with a
// hermite roll): promote only on a stratum that is FULLY present, demote only off one with NO
// presence, hold everywhere in between.

import { resolveAltitude } from './sage/field/altitude/lens.ts'
import type { Stratum, ZoomLens } from './sage/field/altitude/lens.ts'

/** The rung below level 0: no clusters at all, the real nodes themselves. */
export const LEAF_LEVEL = -1

/** One wheel notch = one 1.7x camera multiply (fork default `zoomingRatio`). */
export const WHEEL_NOTCH = 1.7

/** Band width multiplier. BELOW WHEEL_NOTCH ON PURPOSE — see the header. */
export const LADDER_FADE = 1.3

/** The first band opens this many notches above the fit… */
export const LADDER_FIRST_NOTCH = 1
/** …and the last one opens this many, with the rest spread geometrically between them. */
export const LADDER_LAST_NOTCH = 4

/** How much of a band's own spacing it may spend on its fade, when spacing is the tighter bound. */
export const LADDER_FADE_SHARE = 0.5

/** Whether the ladder's deepest rung dissolves the clusters entirely. */
export const LADDER_INCLUDE_LEAF = true

/** How long a committed rung may wait for a settle before the watchdog releases it. */
export const LADDER_PENDING_TIMEOUT_MS = 4000

/** Stratum ids are per-level and stable, so a rebuilt ladder resolves the same way. */
export function ladderStratumId(level: number): string {
  return `level:${level}`
}

export interface ZoomLadder {
  /** Cluster level numbers, COARSEST FIRST, with LEAF_LEVEL last when included. */
  levels: number[]
  /** One stratum per rung, ascending `enter`. Index i of `strata` is index i of `levels`. */
  lens: ZoomLens<string>
}

export interface ZoomLadderOptions {
  includeLeaf?: boolean
}

/**
 * Lay the cluster levels out as a lens: rung 0 is the coarsest level (the base stratum, always
 * present), each finer level opens further in.
 *
 * Fewer than two rungs means there is nothing to zoom BETWEEN, so every stratum gets `enter: 0`
 * and the ladder resolves to index 0 forever — a dormant ladder that changes nothing.
 *
 * (`levels` is the caller's cluster level numbers, which the backend and the community fallback
 * both produce as non-negative, plus LEAF_LEVEL; a caller that passed -1 itself would produce a
 * duplicate rung.)
 */
export function buildZoomLadder(clusterLevelNumbers: number[], opts: ZoomLadderOptions = {}): ZoomLadder {
  const includeLeaf = opts.includeLeaf ?? LADDER_INCLUDE_LEAF
  const unique = [...new Set(clusterLevelNumbers)].sort((a, b) => b - a)
  const levels = includeLeaf ? [...unique, LEAF_LEVEL] : unique

  if (levels.length < 2) {
    return { levels, lens: { strata: levels.map(level => ({ id: ladderStratumId(level), enter: 0 })) } }
  }

  const bands = levels.length - 1
  // Centres each band in the gap between two notch positions: a notch lands at 1.7^n, the band
  // occupies [anchor·1.7^n, anchor·1.7^n·fade], and anchor = sqrt(notch/fade) puts the notch
  // exactly at the band's geometric middle.
  const anchor = Math.sqrt(WHEEL_NOTCH / LADDER_FADE)
  const exponentStep = bands > 1 ? (LADDER_LAST_NOTCH - LADDER_FIRST_NOTCH) / (bands - 1) : 0
  const spacing = WHEEL_NOTCH ** exponentStep
  // With many levels the bands crowd together; a fade wider than the spacing would overlap the
  // next band's enter and break the "one notch is decisive" property, so it yields to the spacing.
  const fade = bands > 1 ? Math.min(LADDER_FADE, spacing ** LADDER_FADE_SHARE) : LADDER_FADE

  const strata: Stratum<string>[] = levels.map((level, index) => (
    index === 0
      ? { id: ladderStratumId(level), enter: 0 }
      : {
          id: ladderStratumId(level),
          enter: anchor * WHEEL_NOTCH ** (LADDER_FIRST_NOTCH + exponentStep * (index - 1)),
          fade,
        }
  ))

  return { levels, lens: { strata } }
}

/**
 * Camera ratio -> altitude. Ratio 1 is the fit, so altitude is plain magnification; anything the
 * camera could not actually be at (0, negative, NaN) reads as "at the fit".
 */
export function altitudeFromCameraRatio(ratio: number): number {
  return Number.isFinite(ratio) && ratio > 0 ? 1 / ratio : 1
}

/**
 * The hysteretic quantizer: which rung altitude `x` should show, given the rung already showing.
 *
 * Promotion needs a rung that is FULLY present and demotion needs one with NO presence, so the
 * whole width of a band is a hold zone — the boundary cannot flicker under a jittering camera, and
 * the answer for a given x depends on where you came from only INSIDE a band.
 */
export function resolveLadderIndex(ladder: ZoomLadder, x: number, current: number): number {
  const strata = ladder.lens.strata
  if (strata.length === 0) return 0

  const { presences } = resolveAltitude(ladder.lens, x)
  let fullyPresent = 0
  let anyPresence = 0
  for (let i = 0; i < strata.length; i++) {
    const p = presences[strata[i].id] ?? 0
    if (p >= 1) fullyPresent = i
    if (p > 0) anyPresence = i
  }

  const safe = Number.isFinite(current) ? Math.trunc(current) : 0
  const clamped = Math.min(strata.length - 1, Math.max(0, safe))
  if (clamped < fullyPresent) return fullyPresent
  if (clamped > anyPresence) return anyPresence
  return clamped
}

/**
 * 'pending' means "a rung change has been published and the picture has not landed yet". Altitude
 * readings taken then are recorded but never acted on: during the swap's bbox ease the camera
 * ratio is momentarily measured against the OLD fit, and acting on that transient is how a ladder
 * runs away down its own rungs.
 */
export type LadderPhase = 'idle' | 'pending'

export interface LadderState {
  index: number
  phase: LadderPhase
  /** The altitude the camera last came to REST at — never a value read mid-animation. */
  x: number
}

export const INITIAL_LADDER_STATE: LadderState = { index: 0, phase: 'idle', x: 1 }

export type LadderEvent =
  | { type: 'altitude'; x: number }
  | { type: 'settled' }
  | { type: 'reset'; index?: number }

function evaluate(ladder: ZoomLadder, state: LadderState, x: number): LadderState {
  const index = resolveLadderIndex(ladder, x, state.index)
  return index === state.index
    ? { index, phase: 'idle', x }
    : { index, phase: 'pending', x }
}

/**
 * The machine. Pure: same ladder + state + event, same next state.
 *
 * The caller publishes a new display level exactly when `next.index !== prev.index`, which is at
 * most once per settled camera gesture.
 */
export function stepLadder(ladder: ZoomLadder, state: LadderState, event: LadderEvent): LadderState {
  if (event.type === 'reset') return { index: event.index ?? 0, phase: 'idle', x: 1 }
  if (event.type === 'settled') return evaluate(ladder, state, state.x)

  // A pan emits camera updates without changing the ratio at all. Returning the SAME OBJECT (not
  // an equal one) is what lets the owner treat "nothing happened" as free.
  if (!Number.isFinite(event.x) || event.x === state.x) return state
  if (state.phase === 'pending') return { index: state.index, phase: 'pending', x: event.x }
  return evaluate(ladder, state, event.x)
}
