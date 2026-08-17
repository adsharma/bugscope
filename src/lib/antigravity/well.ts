// THE BISTABLE DOUBLE WELL — the physics of "did that push mean it?".
//
// Antigravity mode replaces zoom-on-wheel with FORCE-on-wheel: the wheel injects an expelling
// drive into a parent, and how far that parent has fanned its children onto their orbital ring is
// one scalar per parent, q ∈ [0,1] (0 = collapsed/hidden children, 1 = committed/disclosed). The
// question this module answers is what happens BETWEEN those two values, and the answer is a
// double well rather than a linear knob, because a linear knob has no opinion: every nudge would
// leave the picture a little bit open, and the user would never be able to tell a deliberate
// disclosure from an accidental trackpad graze.
//
// A bistable well has exactly that opinion. Its restoring force
//
//   f_well(q) = W · (q − qb) · q · (1 − q)
//
// has three fixed points — 0 and 1 STABLE (f changes sign inward on both sides), qb UNSTABLE (the
// barrier). Sub-threshold pushes therefore return elastically: the picture peeks open and springs
// shut, which is the affordance ("there is something in there"), not a state change. Past the
// barrier the same force that was fighting the push starts HELPING it, and the disclosure commits
// on its own — escape velocity. Nothing in here decides commitment by comparing q to a threshold;
// the sign of f_well does it, which is why the peek is genuinely reversible and the commit is
// genuinely irreversible-until-pushed-back.
//
// UNITS. Everything is PER FRAME: dt is folded into W, into the drive, and into the damping, and
// the step below is a plain damped Euler step with no dt argument. That is deliberate — this is a
// UI feel curve, not a simulation of anything, and every pinned number in well.test.ts is a frame
// count at 60Hz. A caller with a variable frame budget should step this once per rendered frame,
// not scale it by elapsed time (scaling it would make the barrier a function of frame rate, and
// the barrier is the whole product).
//
// THE DAMPING FLOOR IS LOAD-BEARING. `c` is the per-frame velocity retention loss; it is what
// makes a sustained sub-barrier drive settle at a sub-barrier EQUILIBRIUM instead of slowly
// integrating its way over the top. Below c ≈ 0.18 that stops being true: at c = 0.12 a drive of
// 0.9 · F*_in — nine tenths of the force the barrier is supposed to reject — commits anyway in
// ~25 frames, because the velocity it accumulates carries it past qb. So `stepWell` CLAMPS c to
// DAMPING_FLOOR and the raw form is exported separately, used by exactly one test whose job is to
// demonstrate the failure the clamp exists to prevent.

/** Well shape + damping. One object so a lever panel can hand the same bag to every parent. */
export interface WellParams {
  /** Stiffness. Scales the whole restoring force, and therefore both escape bars, linearly. */
  W: number
  /** Barrier position — the unstable fixed point. Pass the EFFECTIVE barrier (see below). */
  qb: number
  /** Per-frame velocity loss. Clamped to DAMPING_FLOOR by `stepWell`. */
  damping: number
}

/** Mutable per-parent well state. Stepped in place — no allocation per frame, per house doctrine. */
export interface WellState {
  q: number
  qDot: number
}

export const WELL_STIFFNESS_DEFAULT = 1.0
/** The nominal barrier, before any lever eases or vetoes it. */
export const WELL_BARRIER_DEFAULT = 0.35
export const WELL_DAMPING_DEFAULT = 0.25
/** Below this the barrier stops rejecting sub-threshold drives at all — see the essay above. */
export const WELL_DAMPING_FLOOR = 0.18
/** A barrier this low is still a barrier; lower and a single event would commit. */
export const WELL_BARRIER_MIN = 0.05
/** Above this the well is so lopsided that nothing short of a shove ever opens anything. */
export const WELL_BARRIER_MAX = 0.6

/** f_well — the restoring force. Negative below qb (back to collapsed), positive above (to 1). */
export function wellForce(q: number, W: number, qb: number): number {
  return W * (q - qb) * q * (1 - q)
}

/**
 * The two extrema of g(q) = (q − qb)·q·(1 − q), in closed form:
 *   q± = [(1 + qb) ± sqrt(1 − qb + qb²)] / 3
 * (from g'(q) = −3q² + 2(1 + qb)q − qb = 0; the discriminant simplifies because
 * (1 + qb)² − 3qb = 1 − qb + qb².)
 *
 * q− is the deepest point of the restoring force on the COLLAPSED side, q+ on the COMMITTED side.
 * They are where the well pushes back hardest, so they set the two escape bars.
 */
export function barrierExtrema(qb: number): { qMinus: number; qPlus: number } {
  const root = Math.sqrt(1 - qb + qb * qb)
  return { qMinus: (1 + qb - root) / 3, qPlus: (1 + qb + root) / 3 }
}

/**
 * F*_in — the smallest SUSTAINED drive that can escape the collapsed state. Any drive below this
 * has a fixed point below qb (the well matches it somewhere on the way up), so the disclosure
 * settles into a peek and returns on release; any drive above it has nowhere to balance and the
 * parent commits. This is the number every wheel gesture is measured against.
 */
export function escapeBarrierIn(W: number, qb: number): number {
  const { qMinus } = barrierExtrema(qb)
  return Math.abs(W * (qMinus - qb) * qMinus * (1 - qMinus))
}

/** F*_out — the same bar on the committed side: what it takes to push a disclosure back shut. */
export function escapeBarrierOut(W: number, qb: number): number {
  const { qPlus } = barrierExtrema(qb)
  return Math.abs(W * (qPlus - qb) * qPlus * (1 - qPlus))
}

/**
 * The potential, U with −dU/dq = f_well:
 *   U(q) = −W·( q³/3 − q⁴/4 − qb·q²/2 + qb·q³/3 )
 * U(0) = 0, U has a local MAXIMUM at qb (the barrier crest) and a minimum at 1. Only differences
 * are meaningful — the constant is chosen so the collapsed state sits at zero.
 */
export function wellPotential(q: number, W: number, qb: number): number {
  const q2 = q * q, q3 = q2 * q, q4 = q2 * q2
  return -W * (q3 / 3 - q4 / 4 - qb * q2 / 2 + qb * q3 / 3)
}

/**
 * Does this parent have the kinetic energy to clear the crest from where it is?
 *
 * AFFORDANCE ONLY. This is the number a rim/ring in the UI is drawn from ("you are one notch from
 * committing") — it is NEVER what commits a disclosure. The commit is the well's own dynamics
 * carrying q past qb; a predicate that forced the state would re-introduce the threshold this
 * whole module exists to avoid, and would disagree with the damped trajectory (the energy form
 * ignores the damping that is actively removing that energy, so it is optimistic by design: a
 * generous rim lights up slightly before the commit, which reads as responsive, not as a lie).
 */
export function canEscape(q: number, qDot: number, W: number, qbEff: number): boolean {
  if (q >= qbEff) return true
  return 0.5 * qDot * qDot >= wellPotential(qbEff, W, qbEff) - wellPotential(q, W, qbEff)
}

/** Inputs to the effective-barrier blend. Both signals are normalized 0..1. */
export interface EffectiveBarrierInput {
  /** The nominal barrier. */
  qb0: number
  /** How much apparent size is allowed to lower the barrier (0 ⇒ apparent size is ignored). */
  apparentEase: number
  /** Â — how big this parent already looks on screen, 0..1. Big things are easier to open. */
  apparent: number
  /** How hard a crowded neighbourhood pushes back (0 ⇒ no veto at all). */
  roomVeto: number
  /** D̂ — the disclosure budget the surrounding room affords, 0..1. Past it the barrier climbs. */
  room: number
  /** Floor for the blend. */
  qbMin: number
}

/**
 * qb_eff = clamp( qb0·(1 − apparentEase·Â) + roomVeto·max(0, q − D̂), qb_min, WELL_BARRIER_MAX )
 *
 * Two levers, pulling opposite ways, and both are about the picture rather than the gesture:
 *   * APPARENT SIZE eases the barrier. A parent that already fills a chunk of the viewport is
 *     something the user is plainly looking at, and asking for the same shove there as for a speck
 *     at the edge is what makes hierarchical UIs feel stiff.
 *   * ROOM VETOES. The second term is zero until q passes the room the neighbourhood affords, and
 *     then RISES WITH q — so a parent with no space around it can still peek (the affordance
 *     survives) but has to be pushed progressively harder to keep opening. That is a soft veto: it
 *     never forbids, it just charges more, so the user is never stuck.
 *
 * q-dependent, so callers evaluate it per frame against the live q. Pure function.
 */
export function effectiveBarrier(q: number, input: EffectiveBarrierInput): number {
  const { qb0, apparentEase, apparent, roomVeto, room, qbMin } = input
  const eased = qb0 * (1 - apparentEase * apparent)
  const vetoed = eased + roomVeto * Math.max(0, q - room)
  return Math.min(WELL_BARRIER_MAX, Math.max(qbMin, vetoed))
}

/** The damping guard rail. See the essay: below the floor the barrier stops working. */
export function clampDamping(c: number): number {
  return c < WELL_DAMPING_FLOOR ? WELL_DAMPING_FLOOR : c
}

/**
 * ONE frame of the well, with NO damping guard rail — the raw formula:
 *   qDot ← (qDot + f_well(q) + drive) · (1 − c)
 *   q    ← clamp(q + qDot, 0, 1)
 *
 * Exported for the one test that has to show what happens below WELL_DAMPING_FLOOR. Every other
 * caller wants `stepWell`.
 */
export function stepWellRaw(state: WellState, drive: number, W: number, qb: number, damping: number): number {
  const qDot = (state.qDot + wellForce(state.q, W, qb) + drive) * (1 - damping)
  const q = state.q + qDot
  state.qDot = qDot
  state.q = q < 0 ? 0 : q > 1 ? 1 : q
  return state.q
}

/** One frame of the well with the damping floor enforced. Returns the new q. */
export function stepWell(state: WellState, drive: number, params: WellParams): number {
  return stepWellRaw(state, drive, params.W, params.qb, clampDamping(params.damping))
}
