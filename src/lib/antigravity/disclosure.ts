import {
  WELL_BARRIER_DEFAULT, WELL_BARRIER_MIN, WELL_DAMPING_DEFAULT, WELL_STIFFNESS_DEFAULT,
  canEscape, clampDamping, effectiveBarrier, escapeBarrierIn, escapeBarrierOut, stepWellRaw,
  type WellState,
} from './well.ts'

// PER-PARENT DISCLOSURE STATE — one double well per parent, driven by the wheel.
//
// well.ts owns the physics of a single scalar; this owns the BOOK of them: which parents are
// mid-gesture, what the wheel handed each of them this frame, and — the part that matters most for
// a 60Hz app — which ones can be forgotten again. The map is keyed by node id, holds an entry only
// for a parent that has actually been touched, and DELETES an entry the moment it has parked at
// zero with nothing left running (a q=0 entry with no velocity and no kick is bit-for-bit the same
// as no entry at all, so keeping it would be pure bookkeeping). Committed entries stay, because
// q=1 is real state.
//
// THE PARK GUARANTEE is the invariant this module exists to provide, and the one the rest of
// antigravity mode is built on: after the wheel stops, EVERY entry reaches an endpoint (0 or 1) in
// a bounded number of frames, and `anyLive` then goes false — which is what lets the frame loop
// park the RAF instead of stepping a book of asymptotically-approaching wells forever. Two things
// make it true: the well's stable fixed points, and the DEADBAND SNAP below (q < deadband ⇒ 0,
// 1 − q < deadband ⇒ 1, velocity zeroed), because an exponential approach to 0 never actually
// arrives in floating point.
//
// THE DRIVE. A wheel event is not a force, it is an amount of scrolling; the drive is
//   drive = escapeGain · F*(W, qb0) · Σ|Δ|
// where F* is the bar for the direction being pushed (F*_in opening, F*_out shutting), so ONE unit
// of `escapeGain·Σ|Δ|` means "exactly enough to escape a NOMINAL parent". That is the whole reason
// the escape bars are closed-form in well.ts: the input mapping can be expressed against the
// physics instead of being re-tuned every time the physics moves.
//
// The nominal barrier `qb0` — NOT the live qb_eff — is what the drive is scaled by, and that is
// load-bearing. Scaling by qb_eff would make the drive shrink and grow in exact lockstep with the
// barrier it is trying to clear, so the apparent-size ease and the room veto would cancel
// themselves out and neither lever would do anything at all. Against a FIXED reference bar, an
// eased barrier really is easier to clear and a vetoed one really is harder, which is what the
// levers are for.
//
// FEEL CONSTANTS ARE PLACEHOLDERS. `escapeGain`, `wheelDeltaClamp`, `kickGain` and `kickMax` are
// the raw-input half of this, and their values below are first-guess scaffolding chosen only so the
// pinned tests describe a coherent gesture — they are NOT a sensitivity design, and nothing here
// tries to infer gesture intent (no direction heuristics, no velocity classification, no momentum
// detection). Retuning them is a separate, specced piece of work.

/** Everything a lever panel is allowed to turn. Pure numbers — no callbacks, no state. */
export interface DisclosureLevers {
  /** Well stiffness (well.ts W). */
  W: number
  /** Nominal barrier, before the apparent-size ease and the room veto. */
  qb0: number
  /** Per-frame velocity loss; floored by the well itself. */
  damping: number
  /** Floor for the effective barrier. */
  qbMin: number
  /** How much apparent size eases the barrier. 0 ⇒ apparent size ignored (the default). */
  apparentEase: number
  /** How hard a crowded neighbourhood resists further opening. 0 ⇒ no veto (the default). */
  roomVeto: number
  /** Drive per unit of accumulated wheel delta, in multiples of the escape bar. */
  escapeGain: number
  /** Per-EVENT |Δ| cap, so one absurd event (a momentum fling, a driver spike) cannot commit. */
  wheelDeltaClamp: number
  /** Kick added per unit of wheel delta — the expelling charge burst. */
  kickGain: number
  /** Kick saturation: chargeMul[parent] never exceeds 1 + kickMax. */
  kickMax: number
  /** Per-frame kick decay. */
  kickDecay: number
  /** Snap distance to an endpoint — the park guarantee's arrival tolerance. */
  deadband: number
}

export const DISCLOSURE_DEFAULTS: DisclosureLevers = {
  W: WELL_STIFFNESS_DEFAULT,
  qb0: WELL_BARRIER_DEFAULT,
  damping: WELL_DAMPING_DEFAULT,
  qbMin: WELL_BARRIER_MIN,
  apparentEase: 0,
  roomVeto: 0,
  escapeGain: 0.04,
  wheelDeltaClamp: 120,
  kickGain: 0.004,
  kickMax: 1.5,
  kickDecay: 0.92,
  deadband: 0.002,
}

/** A kick this small is indistinguishable from none, and stops holding an entry live. */
export const DISCLOSURE_KICK_EPSILON = 0.01
/** A frame longer than this many frame-times still only advances the well this many steps. */
export const DISCLOSURE_MAX_SUBSTEPS = 4
/**
 * Un-driven frames that end a gesture (~100ms at 60Hz). This is the ONLY temporal judgement in the
 * module, and it is used for exactly one thing — where `gestureOrigin` is re-anchored, an
 * affordance readout. Nothing about commitment consults it.
 */
export const DISCLOSURE_GESTURE_IDLE_FRAMES = 6

/** One parent's live state. Handed out read-only; `Disclosure` owns every mutation. */
export interface DisclosureEntry extends WellState {
  /** Disclosure scalar: 0 collapsed (children dormant), 1 committed (children on their ring). */
  q: number
  qDot: number
  /** Expelling charge burst, decaying. The field reads chargeMul[parent] = 1 + kick. */
  kick: number
  /**
   * The q this gesture started from — what an elastic-return affordance measures against. A
   * gesture starts when a quiet entry is pushed again; a mid-flight direction reversal keeps the
   * original origin, because that is still one continuous gesture as far as the hand is concerned.
   */
  gestureOrigin: number
  /** Â — last known apparent size of this parent, 0..1. */
  apparent: number
  /** D̂ — last known room budget around this parent, 0..1. */
  room: number
  /** Signed Σ|Δ| accumulated since the last step. Consumed and zeroed by stepDisclosure. */
  pending: number
  /** Consecutive steps that consumed no drive — the gesture-boundary clock. */
  idleFrames: number
}

export interface WheelInjectOptions {
  /** +1 opens (the default), −1 shuts a committed parent. Same well, the other escape bar. */
  direction?: 1 | -1
  /** Â for this parent, remembered until the next update. */
  apparent?: number
  /** D̂ for this parent, remembered until the next update. */
  room?: number
}

/** What changed this frame. The arrays are REUSED — copy them if you need to keep them. */
export interface DisclosureStep {
  /** Entries whose q changed. The render/field rebuild set. */
  moved: readonly string[]
  /** Entries that reached q=1 THIS step — the disclosure commits. */
  committed: readonly string[]
  /** Entries that reached q=0 THIS step — the disclosure gave up and sprang shut. */
  collapsed: readonly string[]
  /** False ⇒ every entry has parked; the frame loop may stop stepping. */
  anyLive: boolean
}

/** The read half, which is all field.ts needs. */
export interface DisclosureReader {
  q(id: string): number
  kick(id: string): number
}

function makeEntry(): DisclosureEntry {
  // A brand-new entry has been idle forever, so the first push records its origin.
  return {
    q: 0, qDot: 0, kick: 0, gestureOrigin: 0, apparent: 0, room: 1, pending: 0,
    idleFrames: DISCLOSURE_GESTURE_IDLE_FRAMES,
  }
}

export class Disclosure implements DisclosureReader {
  private readonly entries = new Map<string, DisclosureEntry>()
  private readonly levers: DisclosureLevers
  private readonly movedIds: string[] = []
  private readonly committedIdsOut: string[] = []
  private readonly collapsedIds: string[] = []
  private readonly result: { moved: string[]; committed: string[]; collapsed: string[]; anyLive: boolean }
  /** The NOMINAL escape bars — the fixed reference the wheel drive is denominated in. */
  private readonly barIn: number
  private readonly barOut: number

  constructor(levers?: Partial<DisclosureLevers>) {
    this.levers = { ...DISCLOSURE_DEFAULTS, ...levers }
    this.barIn = escapeBarrierIn(this.levers.W, this.levers.qb0)
    this.barOut = escapeBarrierOut(this.levers.W, this.levers.qb0)
    this.result = {
      moved: this.movedIds,
      committed: this.committedIdsOut,
      collapsed: this.collapsedIds,
      anyLive: false,
    }
  }

  /** The live levers, read-only — a UI reading the escape bars needs them. */
  get tuning(): Readonly<DisclosureLevers> { return this.levers }

  /** F*_in at the nominal barrier: the unit the wheel drive is denominated in. */
  get nominalBarIn(): number { return this.barIn }

  /** F*_out at the nominal barrier — the same unit, for the re-collapse direction. */
  get nominalBarOut(): number { return this.barOut }

  get size(): number { return this.entries.size }

  q(id: string): number { return this.entries.get(id)?.q ?? 0 }

  kick(id: string): number { return this.entries.get(id)?.kick ?? 0 }

  entry(id: string): Readonly<DisclosureEntry> | undefined { return this.entries.get(id) }

  isCommitted(id: string): boolean { return (this.entries.get(id)?.q ?? 0) >= 1 }

  /** Committed parents, written into `out` (cleared first) so the caller can reuse a buffer. */
  committed(out: string[] = []): string[] {
    out.length = 0
    for (const [id, entry] of this.entries) if (entry.q >= 1) out.push(id)
    return out
  }

  /**
   * Wheel input for one parent. `absDelta` is a magnitude (the sign lives in `direction`), clamped
   * per EVENT so a fling cannot commit on its own; several events in one frame still add up, which
   * is what makes a fast scroll stronger than a slow one without any velocity estimation.
   */
  injectWheel(id: string, absDelta: number, opts?: WheelInjectOptions): void {
    const magnitude = Math.min(Math.abs(absDelta), this.levers.wheelDeltaClamp)
    if (!(magnitude > 0)) return
    const entry = this.ensure(id)
    if (opts?.apparent !== undefined) entry.apparent = opts.apparent
    if (opts?.room !== undefined) entry.room = opts.room
    if (entry.idleFrames >= DISCLOSURE_GESTURE_IDLE_FRAMES) entry.gestureOrigin = entry.q
    entry.idleFrames = 0
    entry.pending += (opts?.direction ?? 1) * magnitude
    entry.kick = Math.min(this.levers.kickMax, entry.kick + this.levers.kickGain * magnitude)
  }

  /** Update the picture-derived signals for a parent without touching its gesture. */
  setSignals(id: string, signals: { apparent?: number; room?: number }): void {
    const entry = this.entries.get(id)
    if (!entry) return
    if (signals.apparent !== undefined) entry.apparent = signals.apparent
    if (signals.room !== undefined) entry.room = signals.room
  }

  /** State restore (session reload, a test seeding a trajectory). Snaps into the deadband. */
  setQ(id: string, q: number, qDot = 0): void {
    const clamped = q < 0 ? 0 : q > 1 ? 1 : q
    if (clamped === 0 && qDot === 0) { this.entries.delete(id); return }
    const entry = this.ensure(id)
    entry.q = clamped
    entry.qDot = qDot
    entry.gestureOrigin = clamped
  }

  forget(id: string): void { this.entries.delete(id) }

  clear(): void { this.entries.clear() }

  /** The effective barrier for a parent right now — qb_eff, for an affordance to draw against. */
  barrierOf(id: string): number {
    const entry = this.entries.get(id)
    return this.barrier(entry?.q ?? 0, entry)
  }

  /** Is this parent within escape reach? AFFORDANCE ONLY — see canEscape in well.ts. */
  canEscapeOf(id: string): boolean {
    const entry = this.entries.get(id)
    if (!entry) return false
    return canEscape(entry.q, entry.qDot, this.levers.W, this.barrier(entry.q, entry))
  }

  /**
   * Advance every live entry one frame (or `dtFrames` of them, see below), decay every kick, and
   * report what changed.
   *
   * `dtFrames` is elapsed time in FRAME-TIMES (1 = one 60Hz frame, the default). The well is
   * frame-quantized on purpose — a barrier that moved with the frame rate would be a different
   * product on a 120Hz display — so a long frame is absorbed by taking several substeps rather
   * than by scaling the step: the pending drive is an accumulated amount of scrolling (an impulse),
   * so it is SPLIT across the substeps, which advances the well the right number of frames without
   * inventing input energy that never arrived.
   */
  stepDisclosure(dtFrames = 1): DisclosureStep {
    const { W, damping, kickDecay, deadband } = this.levers
    const c = clampDamping(damping)
    const substeps = Math.max(1, Math.min(DISCLOSURE_MAX_SUBSTEPS, Math.round(dtFrames) || 1))
    this.movedIds.length = 0
    this.committedIdsOut.length = 0
    this.collapsedIds.length = 0
    let anyLive = false

    for (const [id, entry] of this.entries) {
      const q0 = entry.q
      const pending = entry.pending
      entry.pending = 0
      entry.idleFrames = pending === 0 ? entry.idleFrames + 1 : 0

      if (pending !== 0 || entry.qDot !== 0 || (q0 > 0 && q0 < 1)) {
        // The drive is measured against the NOMINAL bars (see the essay); only the well itself
        // sees the levered barrier.
        const drive = this.levers.escapeGain * (pending >= 0 ? this.barIn : this.barOut) * pending / substeps
        for (let s = 0; s < substeps; s++) {
          // qb_eff is re-read every substep because the room veto is a function of the live q.
          // stepWellRaw, not stepWell: the damping floor was applied once above, and re-clamping
          // per substep would be the same number computed N times.
          stepWellRaw(entry, drive, W, this.barrier(entry.q, entry), c)
        }
        // DEADBAND SNAP — the park guarantee. An endpoint reached is an endpoint held.
        if (entry.q < deadband) { entry.q = 0; entry.qDot = 0 }
        else if (1 - entry.q < deadband) { entry.q = 1; entry.qDot = 0 }
      }

      if (entry.kick > 0) {
        entry.kick *= kickDecay
        if (entry.kick <= DISCLOSURE_KICK_EPSILON) entry.kick = 0
      }

      if (entry.q !== q0) {
        this.movedIds.push(id)
        if (entry.q >= 1) this.committedIdsOut.push(id)
        else if (entry.q === 0) this.collapsedIds.push(id)
      }

      const live = entry.pending !== 0 || entry.qDot !== 0 || (entry.q > 0 && entry.q < 1) || entry.kick > 0
      if (live) anyLive = true
      // A parked-at-zero entry IS the absence of an entry. Deleting inside a Map iteration is
      // defined behaviour (the deleted key is simply not revisited).
      else if (entry.q === 0) this.entries.delete(id)
    }

    this.result.anyLive = anyLive
    return this.result
  }

  private ensure(id: string): DisclosureEntry {
    const existing = this.entries.get(id)
    if (existing) return existing
    const created = makeEntry()
    this.entries.set(id, created)
    return created
  }

  // qb_eff for one entry. With both levers at 0 this is qb0 clamped, which is the default — the
  // blend is always taken rather than short-circuited, so the clamp is applied identically either
  // way and a lever turned on mid-gesture cannot step the barrier discontinuously.
  private barrier(q: number, entry: DisclosureEntry | undefined): number {
    const { qb0, apparentEase, roomVeto, qbMin } = this.levers
    return effectiveBarrier(q, {
      qb0,
      apparentEase,
      apparent: entry?.apparent ?? 0,
      roomVeto,
      room: entry?.room ?? 1,
      qbMin,
    })
  }
}

/** Factory, for callers that would rather not say `new`. */
export function createDisclosure(levers?: Partial<DisclosureLevers>): Disclosure {
  return new Disclosure(levers)
}
