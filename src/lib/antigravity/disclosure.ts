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
// THE DRIVE IS A RATE, NOT AN IMPULSE — and that is the whole control law.
//
// A wheel event is not a force, it is an amount of scrolling, measured in NOTCHES (one mouse detent
// = 1; see input/captorUtils.ts wheelNotches). The drive the well sees is
//
//   rate  ← rate·(1 − 1/τ) + notchesThisFrame/τ            (a one-pole window, τ frames wide)
//   drive  = escapeGain · F*(1, qb0) · rate
//
// where F* is the bar for the direction being pushed (F*_in opening, F*_out shutting).
//
// WHY A WINDOW. The first version handed the whole frame's notches to the well as a ONE-FRAME
// impulse. A one-frame impulse is an integral, so what actually decided commitment was the notch
// RATE — and with the drive gone by the next frame, the barrier only ever saw the instantaneous
// peak. The measured consequence was a cliff no lever named: 50 notches delivered at 10/s were
// worth about ONE notch, because no two of them ever landed in the same frame. The window makes the
// same quantity explicit and smooth: `rate` IS notches per frame, so τ is literally the rate
// threshold — a notch every τ frames holds the drive at `escapeGain/τ` bars, and the commit divide
// falls exactly where that crosses 1.
//
// ONE UNIT OF `escapeGain·rate` MEANS "exactly enough to escape a NOMINAL parent", which is why
// the escape bars are closed-form in well.ts: the input mapping is expressed against the physics
// instead of being re-tuned every time the physics moves.
//
// TWO THINGS ABOUT THE REFERENCE BAR, both load-bearing:
//
//   THE NOMINAL BARRIER `qb0`, not the live qb_eff. Scaling by qb_eff would make the drive shrink
//   and grow in exact lockstep with the barrier it is trying to clear, so the apparent-size ease
//   and the room veto would cancel themselves out and neither lever would do anything at all.
//
//   W = 1, not the live W. The bar is F*(1, qb0) — the well's SHAPE at unit stiffness — so
//   `wellDepth` scales the barrier without also scaling the push. Scaling both (the first version)
//   made the lever worse than inert: an impulse's velocity grew linearly in W while the velocity
//   needed to clear the crest grows as √W, so a DEEPER well was measurably EASIER to escape —
//   sign-inverted against its own label. Against a fixed bar, W is what the label says.
//
// NOTHING HERE INFERS GESTURE INTENT. No direction heuristics, no velocity classification, no
// momentum detection: the window is a first-order low-pass on a notch count, and every constant it
// is denominated in is a lever. The defaults below are an HONEST OPERATING POINT — derived so that
// one notch peeks, three quick notches commit and idle scrolling does nothing — and deliberately
// not a feel design. The user's levers write the real numbers.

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
  /**
   * How many frames of scrolling the drive window remembers (τ). THE RATE THRESHOLD: a notch every
   * τ frames holds the drive at `escapeGain/τ` escape bars, so τ and escapeGain together are the
   * whole sensitivity of the mode. Below ~4 the window stops being a rate estimate and the
   * one-frame-impulse cliff comes back.
   */
  driveWindowFrames: number
  /** Drive per notch-per-frame of windowed scrolling, in multiples of the escape bar. */
  escapeGain: number
  /** Per-EVENT notch cap, so one absurd event (a momentum fling, a driver spike) is worth this much. */
  wheelDeltaClamp: number
  /** Kick added per notch — the expelling charge burst. */
  kickGain: number
  /** Kick saturation: chargeMul[parent] never exceeds 1 + kickMax. */
  kickMax: number
  /** Per-frame kick decay. */
  kickDecay: number
  /** Snap distance to an endpoint — the park guarantee's arrival tolerance. */
  deadband: number
}

/**
 * THE OPERATING POINT, not a feel design (see the header). Every wheel number is denominated in
 * NOTCHES, and the four that matter were derived rather than guessed:
 *
 *   driveWindowFrames 8  τ. One notch every τ frames holds the drive at escapeGain/τ = 0.9 bars —
 *                        just under the divide, so "a notch every eighth of a frame-window" is the
 *                        boundary gesture. The SUSTAINED divide itself is 60/escapeGain ≈ 8.3
 *                        notches/second, between slow idle scrolling and a deliberate flick.
 *   escapeGain     7.2   ≡ 0.9 × the escape bar for ONE notch dropped into the window at τ = 8, so
 *                        a single notch is a visible peek that provably springs shut.
 *   wheelDeltaClamp  3   NOTCHES per event. The previous 120 was raw deltaY — exactly one notch —
 *                        so it clamped nothing at all. Three notches is "one deliberate flick", and
 *                        a 40-notch momentum fling is worth that and no more.
 *   kickGain         6   per notch, kickMax 19 ⇒ chargeMul ≤ 20. The old 0.004/notch was 12.5x too
 *                        low to move a −10 charge at all: the expulsion was invisible.
 */
export const DISCLOSURE_DEFAULTS: DisclosureLevers = {
  W: WELL_STIFFNESS_DEFAULT,
  qb0: WELL_BARRIER_DEFAULT,
  damping: WELL_DAMPING_DEFAULT,
  qbMin: WELL_BARRIER_MIN,
  apparentEase: 0,
  roomVeto: 0,
  driveWindowFrames: 8,
  escapeGain: 7.2,
  wheelDeltaClamp: 3,
  kickGain: 6,
  kickMax: 19,
  kickDecay: 0.92,
  deadband: 0.002,
}

/** A kick this small is indistinguishable from none, and stops holding an entry live. */
export const DISCLOSURE_KICK_EPSILON = 0.01
/**
 * A drive window this empty is indistinguishable from none — and the PARK GUARANTEE needs it: the
 * window decays geometrically, so without a floor an entry would report `anyLive` forever. In notches
 * per frame, i.e. ~7e-4 escape bars at the default gain.
 */
export const DISCLOSURE_RATE_EPSILON = 1e-4
/** A frame longer than this many frame-times still only advances the well this many steps. */
export const DISCLOSURE_MAX_SUBSTEPS = 4
/**
 * Un-driven frames that end a GESTURE (~100ms at 60Hz) — as distinct from `driveWindowFrames`, which
 * is how long the DRIVE is remembered. Two temporal constants doing two different jobs, and neither
 * decides commitment:
 *
 *   * where `gestureOrigin` is re-anchored — an affordance readout;
 *   * how long the wheel stays LATCHED to a host (see `gestureHost`), so a ring growing out from under
 *     the cursor cannot silently redirect the rest of one continuous gesture.
 *
 * Commitment is the well's own dynamics against the drive window, and consults neither.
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
  /** Signed notches accumulated since the last step. Consumed and zeroed by stepDisclosure. */
  pending: number
  /**
   * THE DRIVE WINDOW: signed notches per frame, one-pole-filtered over `driveWindowFrames`. This is
   * what the well is actually pushed by (see the header), and it OUTLIVES the events that fed it —
   * which is what makes the drive a rate rather than a per-frame impulse.
   */
  rate: number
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
    q: 0, qDot: 0, kick: 0, gestureOrigin: 0, apparent: 0, room: 1, pending: 0, rate: 0,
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
  /**
   * The FIXED escape bars — the reference the wheel drive is denominated in, taken at W = 1 so that
   * `wellDepth` scales the barrier without also scaling the push (see the header).
   */
  private readonly barIn: number
  private readonly barOut: number
  /** The host the wheel is still talking to — see `gestureHost`. */
  private latchId: string | null = null

  constructor(levers?: Partial<DisclosureLevers>) {
    this.levers = { ...DISCLOSURE_DEFAULTS, ...levers }
    this.barIn = escapeBarrierIn(1, this.levers.qb0)
    this.barOut = escapeBarrierOut(1, this.levers.qb0)
    this.result = {
      moved: this.movedIds,
      committed: this.committedIdsOut,
      collapsed: this.collapsedIds,
      anyLive: false,
    }
  }

  /** The live levers, read-only — a UI reading the escape bars needs them. */
  get tuning(): Readonly<DisclosureLevers> { return this.levers }

  /** F*_in at the nominal barrier and W = 1: the unit the wheel drive is denominated in. */
  get nominalBarIn(): number { return this.barIn }

  /** F*_out at the nominal barrier — the same unit, for the re-collapse direction. */
  get nominalBarOut(): number { return this.barOut }

  /**
   * THE GESTURE LATCH — the host the wheel is still talking to, or null when nobody is mid-gesture.
   *
   * A ring that is FORMING is the thing the hand is aiming at and the worst thing to aim at: its
   * seats are growing out of the host's disk, so the pointer sits over a peeking seat that is not a
   * candidate, and a strict "resolve the target per event" rule silently swallows the rest of the
   * gesture. Whoever received input inside the last `DISCLOSURE_GESTURE_IDLE_FRAMES` frames keeps
   * receiving it — the same window `gestureOrigin` is anchored on, so "one gesture" means one thing
   * in this module.
   *
   * Defence in depth, not the primary fix: the wheel's own resolution accepts candidates only
   * (cpuPicking `accept`), and this catches the frames where even that lands on the wrong body.
   */
  gestureHost(): string | null {
    return this.latchId
  }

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
   * Wheel input for one parent. `absDelta` is a magnitude in NOTCHES (the sign lives in
   * `direction`), clamped per EVENT so a momentum fling is worth `wheelDeltaClamp` notches rather
   * than the forty it reports; several events in one frame still add up, which is what makes a fast
   * scroll stronger than a slow one without any velocity estimation. The clamp is a ceiling on ONE
   * event, not on the gesture — three clamped events in three frames are worth three clamps.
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
    this.latchId = id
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

  forget(id: string): void {
    this.entries.delete(id)
    if (this.latchId === id) this.latchId = null
  }

  clear(): void {
    this.entries.clear()
    this.latchId = null
  }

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
   * than by scaling the step: the pending notches are SPLIT across the substeps and the drive
   * window is advanced once per substep, which advances the well the right number of frames at the
   * right rate without inventing input energy that never arrived.
   */
  stepDisclosure(dtFrames = 1): DisclosureStep {
    const { W, damping, kickDecay, deadband, escapeGain } = this.levers
    const c = clampDamping(damping)
    const substeps = Math.max(1, Math.min(DISCLOSURE_MAX_SUBSTEPS, Math.round(dtFrames) || 1))
    // τ < 1 would make the window a pure impulse again (and τ = 0 a divide by zero), so it is
    // floored at one frame — "the window remembers this frame only".
    const tau = Math.max(1, this.levers.driveWindowFrames)
    const retain = 1 - 1 / tau
    this.movedIds.length = 0
    this.committedIdsOut.length = 0
    this.collapsedIds.length = 0
    let anyLive = false

    for (const [id, entry] of this.entries) {
      const q0 = entry.q
      const pending = entry.pending
      entry.pending = 0
      entry.idleFrames = pending === 0 ? entry.idleFrames + 1 : 0
      // THE LATCH RELEASES with the gesture window — the same clock `gestureOrigin` is anchored on.
      if (this.latchId === id && entry.idleFrames >= DISCLOSURE_GESTURE_IDLE_FRAMES) this.latchId = null
      // Notches per frame of this step, so a long frame does not double-count its own input.
      const injected = pending / substeps

      if (injected !== 0 || entry.rate !== 0 || entry.qDot !== 0 || (q0 > 0 && q0 < 1)) {
        for (let s = 0; s < substeps; s++) {
          // THE DRIVE WINDOW, advanced one frame. `rate` is notches/frame and is what the well is
          // pushed by; the bar is the FIXED reference for the direction the window is pointing (see
          // the header), so only the well itself ever sees the levered barrier.
          entry.rate = entry.rate * retain + injected / tau
          if (Math.abs(entry.rate) < DISCLOSURE_RATE_EPSILON) entry.rate = 0
          const drive = escapeGain * (entry.rate >= 0 ? this.barIn : this.barOut) * entry.rate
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

      const live = entry.pending !== 0 || entry.rate !== 0 || entry.qDot !== 0
        || (entry.q > 0 && entry.q < 1) || entry.kick > 0
      if (live) anyLive = true
      // A parked-at-zero entry IS the absence of an entry. Deleting inside a Map iteration is
      // defined behaviour (the deleted key is simply not revisited).
      else if (entry.q === 0) {
        this.entries.delete(id)
        if (this.latchId === id) this.latchId = null
      }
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
