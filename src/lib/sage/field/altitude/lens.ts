// Vendored from unstoppable@996723a — packages/field/src/altitude/lens.ts — verbatim
// lens.ts — a zoom hierarchy as data. A ZoomLens is an ordered list of strata
// (clusters → dots → card → full for the force chart); resolveAltitude says where
// a scalar x (zoom k today; alloc(k) is a future consumer) sits in it. Pure and
// renderer-free: canvases, pickers, and snap controllers are projections of this.
import { presence } from "./primitives";

export interface Stratum<Id extends string = string> {
  id: Id;
  /** scalar where this stratum's band begins */
  enter: number;
  /** band width multiplier: presence rolls over [enter, enter*fade]; default 1 = hard step */
  fade?: number;
}

export interface ZoomLens<Id extends string = string> {
  /** ascending enter; strata[0] is the base stratum (presence ≡ 1, enter ignored) */
  strata: readonly Stratum<Id>[];
}

export interface AltitudeState<Id extends string = string> {
  /** p_i = presence(enter_i, enter_i·(fade_i ?? 1), x); the base stratum is always 1 */
  presences: Record<Id, number>;
  /** highest stratum fully present */
  active: Id;
  /** the lowest adjacent pair mid-crossfade (only smooth bands can report), else null */
  transition: { from: Id; to: Id; p: number } | null;
}

export function resolveAltitude<Id extends string>(lens: ZoomLens<Id>, x: number): AltitudeState<Id> {
  const { strata } = lens;
  const presences = {} as Record<Id, number>;
  let active = strata[0]!.id;
  let transition: AltitudeState<Id>["transition"] = null;
  for (let i = 0; i < strata.length; i++) {
    const s = strata[i]!;
    const p = i === 0 ? 1 : presence(s.enter, s.enter * (s.fade ?? 1), x);
    presences[s.id] = p;
    if (p === 1) active = s.id;
    if (transition === null && p > 0 && p < 1) transition = { from: strata[i - 1]!.id, to: s.id, p };
  }
  return { presences, active, transition };
}

/** Where a released zoom should come to rest: null on a plateau; inside a band, the
 *  top once past the midpoint, else the bottom. hermite(0.5)=0.5, so the p-midpoint
 *  IS the arithmetic band midpoint — you must cross the middle to commit forward
 *  (the hysteresis that keeps a boundary from flickering under small gestures). */
export function settleTarget(lens: ZoomLens, x: number): number | null {
  for (let i = 1; i < lens.strata.length; i++) {
    const s = lens.strata[i]!;
    const fade = s.fade ?? 1;
    const p = presence(s.enter, s.enter * fade, x);
    if (p > 0 && p < 1) return p >= 0.5 ? s.enter * fade : s.enter;
  }
  return null;
}

/** The focusOn scalar that lands just past stratum `id`'s band — a drill that fully
 *  dissolves it (names the old kCluster·clusterFade·DRILL_K_FACTOR). */
export function drillTarget(lens: ZoomLens, id: string, factor = 1.6): number {
  const s = lens.strata.find((s) => s.id === id);
  if (!s) throw new Error(`drillTarget: unknown stratum "${id}"`);
  return s.enter * (s.fade ?? 1) * factor;
}

/** Discrete stratum travel: step the ladder ±1 index from wherever `x` sits. Inside
 *  a transition band the step COMPLETES the crossing rather than skipping past it:
 *  dir>0 counts from the stratum being left ("from") so +1 lands on the one being
 *  entered; dir<0 counts from the one being entered ("to") so −1 retreats to the
 *  one being left. Clamped at the ladder's ends; null when the step doesn't move. */
export function stratumTarget(lens: ZoomLens, x: number, dir: 1 | -1): number | null {
  const { strata } = lens;
  const alt = resolveAltitude(lens, x);
  const fromId = alt.transition ? (dir > 0 ? alt.transition.from : alt.transition.to) : alt.active;
  const current = strata.findIndex((s) => s.id === fromId);
  const target = Math.max(0, Math.min(strata.length - 1, current + dir));
  if (target === current) return null;

  if (target === 0) {
    // The base stratum's plateau is 1× (home) ONLY when nothing occupies the band
    // just above it. Once a real stratum sits at [0, strata[1].enter] (e.g. the
    // /music root↔clusters collapse band), returning 1 unconditionally would
    // overshoot PAST that stratum on the way down — "home" for stepping down into
    // the base is instead halfway to strata[1]'s own enter (shrinks along with it,
    // never past MIN_K in practice). strata.length<2 → no stratum above the base
    // at all — 1× is unambiguous.
    return strata.length < 2 ? 1 : Math.min(1, strata[1]!.enter / 2);
  }
  const s = strata[target]!;
  const top = s.enter * (s.fade ?? 1);
  // last stratum has no next enter to midpoint against — land safely past its own top
  if (target === strata.length - 1) return top * 1.5;
  // geometric midpoint — zoom is multiplicative, not additive, so the resting point
  // between two plateaus is a sqrt, not an average
  return Math.sqrt(top * strata[target + 1]!.enter);
}
