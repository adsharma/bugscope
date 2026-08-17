// The pure math of a camera animation — the interpolation the sigma fork's Camera.animate() does
// inside its own requestAnimationFrame chain (core/camera.ts
// :198-228), extracted so the chain itself can be replaced by a registration on the app's single
// rAF store (Phase 12b). GraphView's construction effect is the consumer: it instance-patches
// `camera.animate` to drive this module from `raf.animate`. Kept sigma-free (local structural
// types, like lib/dragMapping.ts) so it stays testable in the node environment.
//
// FORK-PARITY NOTES, verified against core/camera.ts and utils/animate.ts:
// - The easing table is utils/easings.ts verbatim — the captors ask for "quadraticOut" (wheel
//   zoom mouse.ts:348, inertia pan mouse.ts:205 / touch.ts:145) and "quadraticInOut"
//   (double-click mouse.ts:162 / touch.ts:182), and the animate default is quadraticInOut over
//   150ms (utils/animate.ts:14-17, spread by camera.ts:184-187).
// - PARTIAL TARGETS: animate takes Partial<CameraState>; only the keys present (as numbers) in
//   the validated target interpolate, everything else stays put (camera.ts:216-223). The fork
//   re-gates `angle` on enabledRotation inside the interpolation loop, but validateState has
//   already stripped angle when rotation is disabled (camera.ts:130), so key-presence alone
//   reproduces the behaviour — the consumer must hand this module a validateState() output.
// - EXACT ENDPOINTS: the fork's final step is `setState(validState)` — the target verbatim, not
//   the computed t=1 interpolation (camera.ts:204). step(1) reproduces that.
// - ZERO ALLOCATION PER STEP: one Partial is allocated per tween and rewritten in place each
//   step (the consumer's setState reads it synchronously and copies the values).
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { CAMERA_ANIMATE_DURATION_MS, CAMERA_ANIMATE_EASING } from '../render/settings.ts'

/** Structural CameraState — x/y/ratio/angle, no sigma import. */
export interface CameraTweenState {
  x: number
  y: number
  ratio: number
  angle: number
}

export type CameraEasing = (t01: number) => number

// utils/easings.ts, verbatim.
export const linear: CameraEasing = k => k
export const quadraticIn: CameraEasing = k => k * k
export const quadraticOut: CameraEasing = k => k * (2 - k)
export const quadraticInOut: CameraEasing = k => {
  if ((k *= 2) < 1) return 0.5 * k * k
  return -0.5 * (--k * (k - 2) - 1)
}
export const cubicIn: CameraEasing = k => k * k * k
export const cubicOut: CameraEasing = k => --k * k * k + 1
export const cubicInOut: CameraEasing = k => {
  if ((k *= 2) < 1) return 0.5 * k * k * k
  return 0.5 * ((k -= 2) * k * k + 2)
}

export const cameraEasings: Record<string, CameraEasing> = {
  linear,
  quadraticIn,
  quadraticOut,
  quadraticInOut,
  cubicIn,
  cubicOut,
  cubicInOut,
}

/** The fork's ANIMATE_DEFAULTS (utils/animate.ts:14-17) — sourced from the feel-change seam
 *  (src/render/settings.ts, the Part 2 table's "Camera animate defaults" row). */
export const CAMERA_ANIMATE_DEFAULTS = {
  easing: CAMERA_ANIMATE_EASING,
  duration: CAMERA_ANIMATE_DURATION_MS,
} as const

/**
 * The fork's easing resolution (camera.ts:190-191): a function passes through, a name looks up
 * the table. An unknown name falls back to the default rather than the fork's behaviour (an
 * undefined easing that would throw on first call) — the one deliberate divergence. The `number`
 * in the signature only mirrors the fork's `Easing` type (`keyof` over a string-indexed record
 * widens to string | number); no numeric name exists, so a number takes the fallback.
 */
export function resolveCameraEasing(easing: string | number | CameraEasing | undefined): CameraEasing {
  if (typeof easing === 'function') return easing
  return (easing !== undefined ? cameraEasings[easing] : undefined) ?? quadraticInOut
}

export interface CameraTween {
  /**
   * The camera state at eased coefficient `coefficient` — the fork's interpolation
   * (camera.ts:216-223) for `coefficient < 1`, the target VERBATIM at `>= 1` (camera.ts:204).
   * Returns the same Partial object every call, rewritten in place.
   */
  step(coefficient: number): Partial<CameraTweenState>
}

const TWEEN_KEYS = ['x', 'y', 'ratio', 'angle'] as const

/**
 * Freeze a tween from the camera's CURRENT state toward a VALIDATED partial target. `from` is
 * captured by value here (the fork captures `initialState` the same way, camera.ts:195), so a
 * consumer may pass the live getState() result.
 */
export function createCameraTween(
  from: CameraTweenState,
  to: Partial<CameraTweenState>,
): CameraTween {
  // Compile once: which keys move, and between which values.
  const keys: (typeof TWEEN_KEYS)[number][] = []
  const start: number[] = []
  const end: number[] = []
  for (const key of TWEEN_KEYS) {
    const target = to[key]
    if (typeof target !== 'number') continue
    keys.push(key)
    start.push(from[key])
    end.push(target)
  }
  const state: Partial<CameraTweenState> = {}
  return {
    step(coefficient: number): Partial<CameraTweenState> {
      const finished = coefficient >= 1
      for (let i = 0; i < keys.length; i++) {
        state[keys[i]] = finished ? end[i] : start[i] + (end[i] - start[i]) * coefficient
      }
      return state
    },
  }
}
