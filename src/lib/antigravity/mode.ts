import {
  createDisclosure, DISCLOSURE_DEFAULTS, DISCLOSURE_GESTURE_IDLE_FRAMES,
  type Disclosure, type DisclosureLevers,
} from './disclosure.ts'
import {
  minRingForOrbit,
  ORBIT_CAPACITY_DEFAULT,
  ORBIT_DEPTH_DEFAULT,
  ORBIT_PAD_DEFAULT,
  type OrbitRank,
  type ParentOrbit,
} from './orbit.ts'
import {
  ANTIGRAVITY_RADIAL_STRENGTH_DEFAULT,
  ANTIGRAVITY_RING_DEFAULT,
  buildAntigravityField,
  createAntigravityField,
  type AntigravityField,
} from './field.ts'
import type { ForceParams } from '../sage/force/core/types.ts'

// A2 — THE WIRING LAYER. Everything antigravity mode needs that is neither physics (well/disclosure)
// nor geometry (orbit/field/graph) nor React: the prop shape the app hands GraphView, the four
// constants the mode pins, the wheel inbox, and four small pure derivations the frame would otherwise
// have inlined where nothing could assert them.
//
// The rule this file exists to keep: THE FRAME OWNS NO ARITHMETIC IT CANNOT BE TESTED ON. GraphView's
// antigravity step is a sequence of calls into here, into disclosure.ts and into field.ts; the only
// thing it adds is the order they run in and the refs they read.

/**
 * EVERY KNOB THE MODE HAS, in one bag — the shape lib/leverSchema.ts describes and the LeverPanel
 * drives. ABSOLUTE, as of the first calibration session: the four header selects that preceded this
 * were RELATIVE multipliers on the physics module's own defaults, because there was no range to show
 * a real number against. A panel with real ranges is exactly that missing surface, so every value
 * here is now the value the physics receives, and each default IS the landed constant it replaces
 * (asserted in mode.test.ts and leverSchema.test.ts).
 *
 * THE WHEEL NUMBERS ARE NOW IN NOTCHES (driveWindowFrames, escapeGain, kickGain, wheelDeltaClamp),
 * and they are a derived OPERATING POINT rather than feel design — see DISCLOSURE_DEFAULTS for how
 * each was arrived at. They were raw-deltaY placeholders before, which is what made the mode feel
 * unconfigurable: the unit meant forty different things across devices and the drive was a one-frame
 * impulse, so no lever named what actually decided a commit. The ranges are wide on purpose; the
 * user's levers write the real numbers.
 */
/**
 * How far from a node's disk a stage wheel still counts as aimed at it, in viewport px.
 *
 * A ring's seats are small and the gaps between them are not, so requiring a hit would make the
 * gesture a marksmanship test. 0 disables the fallback outright (a wheel that misses every disk is
 * then simply inert — the mode never gives the wheel back to the camera except on ctrl/cmd).
 */
export const ANTIGRAVITY_WHEEL_STAGE_SLOP_PX = 24

/**
 * Â's reference length, as a fraction of the viewport's SHORT side: Â = 1 when the host's exclusion
 * disk RADIUS reaches this many px. At 0.5 that is "the disk fills the viewport".
 *
 * Inert at the default lever (apparentEase 0 ⇒ the whole term drops out of effectiveBarrier), which
 * is why a reference chosen for defensibility rather than for feel is safe to pin here: the first
 * session that turns the lever up is the one that gets to argue with it — through `apparentRef`.
 */
export const ANTIGRAVITY_APPARENT_REF_FRACTION = 0.5

export interface AntigravityLevers {
  // --- the wells (well.ts / disclosure.ts) ---------------------------------------------------
  /** Well stiffness (well.ts W). Scales both escape bars linearly. */
  wellDepth: number
  /** Nominal barrier qb0, before the apparent-size ease and the room veto. */
  escapeBarrier: number
  /** Per-frame velocity loss. The well clamps it to WELL_DAMPING_FLOOR whatever is set here. */
  escapeDamping: number
  /** Floor for the EFFECTIVE barrier, after the ease and the veto (disclosure's qbMin). */
  barrierFloor: number
  /** Snap distance to an endpoint — the park guarantee's arrival tolerance. */
  deadband: number
  /** How much apparent size eases the barrier. 0 ⇒ apparent size ignored. */
  apparentEase: number
  /** Â's reference length as a fraction of the viewport SHORT side (see apparentOf). */
  apparentRef: number
  /** How hard a crowded neighbourhood resists further opening. 0 ⇒ no veto. */
  roomVeto: number
  // --- the wheel (NOTCHES — one mouse detent is 1; see input/captorUtils wheelNotches) ---------
  /**
   * τ — how many frames of scrolling the drive window remembers. Together with `escapeGain` this IS
   * the sensitivity of the mode: the sustained commit divide sits at `60/escapeGain` notches per
   * second, and the default pair (τ 8, gain 7.2 = 0.9·τ) puts it at ~8.3/s. Turning τ alone does not
   * move that divide — it changes how many notches a SHORT gesture needs to reach it.
   */
  driveWindowFrames: number
  /** Drive per notch-per-frame of windowed scrolling, in multiples of the escape bar. */
  escapeGain: number
  /** Per-EVENT notch cap, so a momentum fling is worth this much rather than its full forty. */
  wheelDeltaClamp: number
  /** Kick added per notch — the expelling charge burst. */
  kickGain: number
  /** Kick saturation: chargeMul[host] never exceeds 1 + kickMax. */
  kickMax: number
  /** Per-frame kick decay. */
  kickDecay: number
  // --- the geometry (orbit.ts / graph.ts): a change here REBUILDS THE PICTURE -----------------
  /** Seats per ring before the "+N more" remainder takes over. */
  orbitCapacity: number
  /** Levels below a node that contribute to its packed size. */
  orbitDepth: number
  /** Area-packing gap (orbit.ts pad). */
  ringPad: number
  /** What earns a seat when a parent has more children than a ring holds. */
  orbitRank: OrbitRank
  // --- the field (field.ts) ------------------------------------------------------------------
  /** Ring radius multiple, before `effectiveRing`'s per-orbit floor is taken over it. */
  ring: number
  /** applyRadial pull strength. */
  radialStrength: number
  // --- the gesture surface ------------------------------------------------------------------
  /** How far from a disk a stage wheel still counts as aimed at it, in viewport px. */
  wheelStageSlop: number
  /** Press-drag moves a NODE instead of panning the camera (AntigravityView.dragMode). */
  dragNodes: boolean
  // --- the frame and the camera (the calibration session's directives 1 and 3) ---------------
  /**
   * Does the pinned frame keep breathing in-mode? FALSE by default: in the lab the camera holds
   * still, physics is the only animator, and a push that shoves content past the frame edge is
   * supposed to leave it there (the user pans). True restores the grow-only re-pin, the settle
   * re-aim and the bbox ease — today's behaviour — for the case where a frozen frame is worse.
   */
  autoFrame: boolean
  /** Camera ratio applied ONCE at mode entry. See ANTIGRAVITY_DEFAULT_ZOOM for the semantics. */
  zoom: number
}

/**
 * THE ZOOM THE MODE OPENS AT, and the one thing about it to read twice.
 *
 * This is a sigma-convention `ratio` (src/render/camera.ts): 1 is the fit of the pinned frame,
 * ratio > 1 is zoomed OUT, ratio < 1 is zoomed IN. So 1.1 means "the pinned frame plus ~10% margin"
 * — deliberate headroom for the first push, since the frame no longer breathes to make room.
 *
 * If what was wanted was 110% zoomed IN, the lever is the answer: drop it to ~0.9. Pinning a
 * defensible reading here and making it a live knob is cheaper than guessing right.
 */
export const ANTIGRAVITY_DEFAULT_ZOOM = 1.1

export const ANTIGRAVITY_LEVER_DEFAULTS: AntigravityLevers = {
  wellDepth: DISCLOSURE_DEFAULTS.W,
  escapeBarrier: DISCLOSURE_DEFAULTS.qb0,
  escapeDamping: DISCLOSURE_DEFAULTS.damping,
  barrierFloor: DISCLOSURE_DEFAULTS.qbMin,
  deadband: DISCLOSURE_DEFAULTS.deadband,
  apparentEase: DISCLOSURE_DEFAULTS.apparentEase,
  apparentRef: ANTIGRAVITY_APPARENT_REF_FRACTION,
  roomVeto: DISCLOSURE_DEFAULTS.roomVeto,
  driveWindowFrames: DISCLOSURE_DEFAULTS.driveWindowFrames,
  escapeGain: DISCLOSURE_DEFAULTS.escapeGain,
  wheelDeltaClamp: DISCLOSURE_DEFAULTS.wheelDeltaClamp,
  kickGain: DISCLOSURE_DEFAULTS.kickGain,
  kickMax: DISCLOSURE_DEFAULTS.kickMax,
  kickDecay: DISCLOSURE_DEFAULTS.kickDecay,
  orbitCapacity: ORBIT_CAPACITY_DEFAULT,
  orbitDepth: ORBIT_DEPTH_DEFAULT,
  ringPad: ORBIT_PAD_DEFAULT,
  orbitRank: 'size',
  ring: ANTIGRAVITY_RING_DEFAULT,
  radialStrength: ANTIGRAVITY_RADIAL_STRENGTH_DEFAULT,
  wheelStageSlop: ANTIGRAVITY_WHEEL_STAGE_SLOP_PX,
  dragNodes: false,
  autoFrame: false,
  zoom: ANTIGRAVITY_DEFAULT_ZOOM,
}

/**
 * JUST THE WELL/WHEEL HALF of the bag — exactly the keys `toDisclosureLevers` reads.
 *
 * Named as its own type so a caller can hand over the subset without the other twenty knobs: App's
 * view memo depends on the fields it reads rather than on the whole lever object (a SIM knob must not
 * produce a new view object and re-project the physics), and `Pick` is what makes a forgotten key a
 * compile error there instead of a silent fall back to the default.
 */
export type DisclosurePhysicsLevers = Pick<AntigravityLevers,
  'wellDepth' | 'escapeBarrier' | 'escapeDamping' | 'barrierFloor' | 'deadband'
  | 'apparentEase' | 'roomVeto' | 'driveWindowFrames' | 'escapeGain' | 'wheelDeltaClamp'
  | 'kickGain' | 'kickMax' | 'kickDecay'>

/** The physics half of the bag, in the shape disclosure.ts's constructor takes. */
export function toDisclosureLevers(levers: DisclosurePhysicsLevers): DisclosureLevers {
  return {
    W: levers.wellDepth,
    qb0: levers.escapeBarrier,
    damping: levers.escapeDamping,
    qbMin: levers.barrierFloor,
    apparentEase: levers.apparentEase,
    roomVeto: levers.roomVeto,
    driveWindowFrames: levers.driveWindowFrames,
    escapeGain: levers.escapeGain,
    wheelDeltaClamp: levers.wheelDeltaClamp,
    kickGain: levers.kickGain,
    kickMax: levers.kickMax,
    kickDecay: levers.kickDecay,
    deadband: levers.deadband,
  }
}

/**
 * IN-MODE FORCE PARAMETERS, merged over the app's own.
 *
 * All three are in TUNABLE_KEYS, so they ride through `setParams` on a mode toggle. `charge` is
 * softened because the rings do the arranging now (a plateau's repulsion would fight applyRadial for
 * every seat); `collideRadius` turns collision ON, which is what makes `collideMul` mean anything at
 * all — it is the unit every disk and every ring radius is measured in; `alphaDecay` 0.06 is the
 * gesture tail, ~1.7s from alphaTarget 0.3 to alphaMin instead of ~4.5s, so a disclosure lands and
 * the loop parks inside one gesture rather than three.
 */
export const ANTIGRAVITY_LAYOUT_PARAMS = {
  alphaDecay: 0.06,
  charge: -10,
  collideRadius: 10,
} as const

/** Absolute alpha the parked sim is woken to when a gesture starts (see ForceLayoutHandle.wake). */
export const ANTIGRAVITY_GESTURE_ALPHA = 0.5
/** What alpha decays TOWARD while a gesture is live — d3's drag shape, one level up. */
export const ANTIGRAVITY_GESTURE_ALPHA_TARGET = 0.3

/**
 * WHAT THE APP HANDS GraphView. Non-null means antigravity mode; null means every path in this
 * codebase behaves exactly as it did before the mode existed.
 *
 * Everything here is derived from ONE `buildAntigravityGraph` result plus the levers, memoized by
 * App — so the graph on screen, the orbits the field is built from and the ring they are checked
 * against provably describe the same picture.
 */
export interface AntigravityView {
  /** The physics levers, already absolute (toDisclosureLevers). */
  levers: Partial<DisclosureLevers>
  /** Every ring in the picture, hosts included — field.ts's input. */
  orbits: readonly ParentOrbit[]
  /** Displayed bodies that HAVE a ring: the only legal wheel targets. */
  candidateIds: ReadonlySet<string>
  /**
   * WHO HAS ALREADY COMMITTED, from App's permanent set — the same set `buildAntigravityGraph` was
   * given, so the graph and this agree by construction.
   *
   * It is here for ONE job: a FRESH entry into the mode has no previous `Disclosure` to restore q
   * from (see syncAntigravityState), and without it every host the user opened before the last exit
   * comes back at q = 0 — children structurally present in the graph and snapped shut in the physics.
   */
  committed: ReadonlySet<string>
  /** The ring multiple the field is built with — already floored (see `effectiveRing`). */
  ring: number
  /** applyRadial's pull strength — field.ts `strength`. */
  radialStrength: number
  /** `collideRadius` in force, so the size channel can turn a multiplier into a drawn radius. */
  collideRadius: number
  /** Â's reference fraction of the viewport short side (apparentOf `refFraction`). */
  apparentRef: number
  /** Nearest-node slop for a wheel that misses every disk, in px. */
  wheelStageSlop: number
  /** In-mode drag policy. 'pan' (the default) hands every press-drag to the camera. */
  dragMode: 'pan' | 'node'
  /**
   * DOES THE FRAME BREATHE IN-MODE? False (the default) freezes it: the frame is pinned once at mode
   * entry and neither the grow-only re-pin, the settle re-aim nor the bbox ease runs again while the
   * mode is live — so the only thing that moves the picture is the physics and the only thing that
   * moves the camera is the user. True restores the ladder's own breathing frame.
   */
  autoFrame: boolean
  /**
   * The camera ratio the mode OPENS at, applied once at entry and never re-applied while in-mode
   * (see ANTIGRAVITY_DEFAULT_ZOOM for the sigma-ratio semantics).
   */
  zoom: number
  /** A host reached q = 1 and its children may now spawn. Bumps App's disclosure epoch. */
  onCommitted: (ids: readonly string[]) => void
}

/**
 * THE RING FLOOR — the one scalar per graph build that keeps a ring from being drawn inside its own
 * host.
 *
 * `ForceParams.radial.ring` is GLOBAL: one multiple for every orbit in the picture. orbit.ts's
 * `minRingForOrbit` says what each orbit costs, and A1's finding was that the costs DISAGREE — ~1.24
 * for nine even children, ~1.7 for a single child, ~1.6 for a ring dominated by a fat remainder — so
 * the global value has to be the MAXIMUM over the orbits actually on screen or some parent's seats
 * overlap its own disk. (The default 1.4 does exactly that for any parent with three children or
 * fewer, which is most of a hierarchy's frontier.)
 *
 * The cost of taking the max is that the well-packed orbits are drawn a little wider than they need
 * to be. That is the right trade: a too-wide ring is legible, a too-narrow one is a lie about
 * containment.
 */
export function effectiveRing(orbits: readonly ParentOrbit[], ringLever: number): number {
  let ring = ringLever
  for (const orbit of orbits) {
    const floor = minRingForOrbit(orbit)
    if (floor > ring) ring = floor
  }
  return ring
}

/**
 * WHERE THE WHEEL UNIT COMES FROM, now that it is not here.
 *
 * There used to be a `rawWheelUnits(captorDelta)` on this seam that divided the captor's own
 * normalization back out to recover `deltaY`, and every wheel lever was denominated in that. It was
 * wrong twice over: `deltaY` is device-dependent by a factor of ~40 (a Firefox line-mode notch
 * reports 3 where a Chrome pixel-mode one reports 120), and the conversion silently multiplied the
 * legacy `detail`-only path by 13.3 while its own doc claimed the two paths agreed.
 *
 * The unit is now the NOTCH and the conversion is `wheelNotches` / `wheelNotchesSigned`
 * (input/captorUtils.ts), taken from the ORIGINAL event so `deltaMode` can be honoured. Direction
 * still comes through `wheelDirection` below, against the same captor sign convention.
 */

/**
 * Which way a wheel event pushes a disclosure. The captor's own sign convention is the anchor:
 * `delta > 0` is the direction that zooms IN (mouseCaptor.handleWheel picks 1/zoomingRatio for it), so
 * the gesture that used to make things bigger is the one that opens them. Scrolling the other way
 * pushes a committed parent back shut, over the same well's other escape bar.
 */
export function wheelDirection(captorDelta: number): 1 | -1 {
  return captorDelta > 0 ? 1 : -1
}

/**
 * WHAT A WHEEL EVENT IS, in mode. Three answers, and the whole point of naming them here is that the
 * first two are the SAME answer for the captor: `camera` leaves the event alone (the captor zooms),
 * `inject` and `inert` both claim it (`preventSigmaDefault`) and differ only in whether there is a
 * host to push.
 */
export type WheelDisposition = 'camera' | 'inject' | 'inert'

/**
 * THE WHEEL IS ONE INSTRUMENT IN-MODE. k-zoom is OFF on the wheel path: in mode the wheel injects
 * force or it does nothing at all, and "nothing at all" is a taught rule rather than a dead spot —
 * a wheel over empty stage that silently zoomed the camera would be teaching the opposite one.
 *
 * So `hasTarget` decides what the event DOES, never whether the captor gets it back. The single
 * exception is `cameraModifier` (ctrl/cmd + wheel): the platform's own zoom idiom, kept as the
 * deliberate escape hatch, because a mode with no way to reframe the picture is a trap.
 *
 * Out of mode this is `camera` for every input — the pre-mode behaviour, unconditionally.
 */
export function wheelDisposition(input: {
  inMode: boolean
  cameraModifier: boolean
  hasTarget: boolean
}): WheelDisposition {
  if (!input.inMode || input.cameraModifier) return 'camera'
  return input.hasTarget ? 'inject' : 'inert'
}

/**
 * DOUBLE-CLICK ZOOM, in mode: neutralized, with no modifier escape hatch (ctrl/cmd + double-click is
 * not a zoom idiom anywhere, and the wheel already carries the one escape the mode owes the user).
 *
 * `fromTouch` is the double-TAP: the same dispatcher event serves both captors, and touch is out of
 * scope for the mode by decree — pinch and double-tap keep their camera exactly as they had it.
 */
export function shouldPreventDoubleClick(input: { inMode: boolean; fromTouch: boolean }): boolean {
  return input.inMode && !input.fromTouch
}

/**
 * THE WHEEL INBOX — the frame seam for wheel deltas, in the house's record-and-wake shape.
 *
 * A wheel handler runs inside dispatch, several times per gesture-frame, and everything downstream of
 * it (the well step, the field rebuild, the size channel, the energy lifecycle) is frame work. So the
 * handler does two O(1) things — clamp this EVENT and add it to its host's running total — and the
 * frame drains the lot.
 *
 * THE CLAMP LIVES HERE, and that is the whole subtlety. `Disclosure.injectWheel` clamps per event
 * precisely so one momentum fling cannot commit on its own, while several ordinary events in one
 * frame are still allowed to add up (that is what makes a fast scroll stronger than a slow one with
 * no velocity estimation anywhere). Coalescing into a single sum would destroy exactly that
 * distinction — so `post` clamps as each event arrives, and `drain` hands the total back out in
 * chunks of at most one clamp, which reproduces the per-event sequence's total exactly.
 */
export class WheelInbox {
  /** Per-host signed total, each contribution already clamped to one event's worth. */
  private readonly pending = new Map<string, number>()

  /** O(1). `magnitude` is unsigned raw wheel units; `direction` is +1 open / −1 shut. */
  post(id: string, magnitude: number, direction: 1 | -1, clamp: number): void {
    const capped = magnitude > clamp ? clamp : magnitude
    if (!(capped > 0)) return
    this.pending.set(id, (this.pending.get(id) ?? 0) + capped * direction)
  }

  isEmpty(): boolean {
    return this.pending.size === 0
  }

  /** The hosts with pending input, for the frame's per-host signal work. Live view — do not retain. */
  ids(): Iterable<string> {
    return this.pending.keys()
  }

  /**
   * Hand everything to `inject` and empty the inbox. Chunked at `clamp` so the sink's own per-event
   * cap sees the same sequence the events would have produced.
   */
  drain(clamp: number, inject: (id: string, magnitude: number, direction: 1 | -1) => void): void {
    for (const [id, total] of this.pending) {
      const direction: 1 | -1 = total >= 0 ? 1 : -1
      let remaining = Math.abs(total)
      // A pathological clamp must not spin: with clamp <= 0 the whole total goes in one call and the
      // sink (which clamps too) decides what it is worth.
      if (!(clamp > 0)) { inject(id, remaining, direction); continue }
      while (remaining > 0) {
        const chunk = remaining > clamp ? clamp : remaining
        inject(id, chunk, direction)
        remaining -= chunk
      }
    }
    this.pending.clear()
  }

  clear(): void {
    this.pending.clear()
  }
}

export function createWheelInbox(): WheelInbox {
  return new WheelInbox()
}

/**
 * THE SIZE CHANNEL. `collideMul` is the exclusion-disk multiplier the sim arranges the picture by, so
 * `collideRadius · collideMul[i]` IS the radius node i has claimed — and drawing anything else would
 * make the picture disagree with the physics that produced it. This turns the field's dense array
 * into the id-keyed map the style resolver's `sizeOf` channel consumes, exactly like the transition's
 * and the band's.
 *
 * ONLY THE BODIES AN ORBIT NAMES are written: everything else kept `collideMul === 1` (field.ts fills
 * 1 and multiplies), i.e. it is not part of any ring, and must keep the plateau answer (App's
 * degree-derived `getNodeSize`) rather than being silently resized to `collideRadius`. Reuses `out`.
 *
 * WHAT A DORMANT SEAT ACTUALLY IS, stated honestly because the old note here was not: a seat at
 * EXACTLY q = 0 lands at size 0, which the resolver's TRANSITION_HIDE_BELOW rule draws hidden and the
 * picking mirror therefore never hits. A PEEKING seat is a different animal — q is small but nonzero
 * for the ~8 frames a sub-threshold push lasts, so its size is small but nonzero and it is a perfectly
 * legal pick. That is not a bug, it is why the wheel's own target resolution has to filter for
 * candidacy (`AntigravityView.candidateIds`) and why the gesture LATCHES (Disclosure.gestureHost):
 * aiming at a forming ring means aiming at pickable bodies that are not wheel targets.
 */
export function writeAntigravitySizes(
  input: {
    orbits: readonly ParentOrbit[]
    field: AntigravityField
    indexOf: (id: string) => number
    collideRadius: number
  },
  out: Map<string, number>,
): Map<string, number> {
  const { orbits, field, indexOf, collideRadius } = input
  out.clear()
  const write = (id: string) => {
    const slot = indexOf(id)
    if (slot < 0 || slot >= field.count) return
    out.set(id, collideRadius * field.collideMul[slot])
  }
  for (const orbit of orbits) {
    write(orbit.hostId)
    for (const seat of orbit.seats) write(seat.id)
  }
  return out
}

/**
 * Â — how big this host already looks. `collideRadius · S · k` is its disk radius in viewport px (k is
 * the world->viewport scale the label pass and the picking path project through), against a reference
 * fraction of the short side. Clamped to 0..1, which is the range effectiveBarrier's blend assumes.
 */
export function apparentOf(input: {
  collideRadius: number
  hostS: number
  k: number
  width: number
  height: number
  refFraction?: number
}): number {
  const { collideRadius, hostS, k, width, height } = input
  const short = Math.min(width, height)
  const ref = (input.refFraction ?? ANTIGRAVITY_APPARENT_REF_FRACTION) * short
  if (!(ref > 0)) return 0
  return clamp01((collideRadius * hostS * Math.abs(k)) / ref)
}

/** Where a host's ring neighbours were when the gesture started. */
export interface RingSnapshot {
  ids: string[]
  /** Interleaved [x0,y0,...] in `ids` order. NaN for a seat the kernel did not hold. */
  at: Float32Array
  /**
   * How many driven frames this snapshot has been measured over. Owned by the frame (incremented
   * once per frame that reads it) and read by `roomOf`, which cannot answer at all until the ring has
   * had time to move — see the essay there.
   */
  frames: number
}

/** Remember a ring's seat positions. Cheap by construction: a ring holds at most `capacity` seats. */
export function snapshotRing(
  orbit: ParentOrbit,
  positions: Float32Array,
  indexOf: (id: string) => number,
): RingSnapshot {
  const ids = orbit.seats.map(seat => seat.id)
  const at = new Float32Array(ids.length * 2)
  for (let i = 0; i < ids.length; i++) {
    const slot = indexOf(ids[i])
    if (slot < 0 || 2 * slot + 1 >= positions.length) {
      at[2 * i] = NaN
      at[2 * i + 1] = NaN
      continue
    }
    at[2 * i] = positions[2 * slot]
    at[2 * i + 1] = positions[2 * slot + 1]
  }
  return { ids, at, frames: 0 }
}

/** How far the snapshotted ring has travelled since — the SUM over the seats it could measure. */
export function ringDisplacement(
  snapshot: RingSnapshot,
  positions: Float32Array,
  indexOf: (id: string) => number,
): { sum: number; count: number } {
  let sum = 0
  let count = 0
  for (let i = 0; i < snapshot.ids.length; i++) {
    const x0 = snapshot.at[2 * i]
    const y0 = snapshot.at[2 * i + 1]
    if (Number.isNaN(x0) || Number.isNaN(y0)) continue
    const slot = indexOf(snapshot.ids[i])
    if (slot < 0 || 2 * slot + 1 >= positions.length) continue
    const dx = positions[2 * slot] - x0
    const dy = positions[2 * slot + 1] - y0
    sum += Math.sqrt(dx * dx + dy * dy)
    count += 1
  }
  return { sum, count }
}

/**
 * How long a ring snapshot must age before D̂ means anything — the same window a gesture boundary is
 * measured with, because it is the same question ("has this gesture been going long enough to have
 * an answer?").
 */
export const ANTIGRAVITY_ROOM_WINDOW_FRAMES = DISCLOSURE_GESTURE_IDLE_FRAMES

/**
 * D̂ — the room the neighbourhood has actually yielded: the MEAN displacement of this host's own ring
 * neighbours since the gesture started, in units of the host's committed footprint.
 *
 * The measurement is deliberately backward-looking. "Is there room?" cannot be answered from a static
 * picture without inventing a density estimator; "has anything moved out of the way yet?" can be
 * answered by remembering where the neighbours were one gesture ago, and it is the honest signal
 * anyway — a neighbourhood that refuses to move IS the crowded case. 1 (the default) means "plenty",
 * which makes the veto term in effectiveBarrier vanish; 0 means nothing has budged.
 *
 * `ageFrames` IS THE FIX FOR A PURELY HOSTILE VETO. A snapshot is taken at the first driven frame of
 * a gesture, so on that frame — and for a few after it — the ring has provably not moved and the
 * honest answer to "has anything budged?" is "ask again later", NOT 0. Reporting 0 there pinned the
 * effective barrier at WELL_BARRIER_MAX from frame zero of every gesture, which made `roomVeto` a
 * one-way lever whose documented "plenty of room ⇒ no penalty" case was unreachable. Until the
 * snapshot has aged past the gesture window the term is simply not engaged.
 */
export function roomOf(
  displacementSum: number,
  neighbours: number,
  footprint: number,
  ageFrames = Infinity,
): number {
  if (neighbours <= 0 || !(footprint > 0)) return 1
  if (ageFrames < ANTIGRAVITY_ROOM_WINDOW_FRAMES) return 1
  return clamp01((displacementSum / neighbours) / footprint)
}

/**
 * THE LIVE STATE of antigravity mode: everything that outlives a frame and is NOT React's to own.
 *
 * The important half of the design is which things survive a graph swap and which do not. `disclosure`
 * does — q is keyed by NODE ID and a swap does not change what a node is, so the wells simply keep
 * running while the kernel underneath them is rebuilt. `field` does not, in the sense that matters: it
 * is DENSE, so it is re-projected onto the new slot order at every build (and every frame), which is
 * the whole reason nothing here caches a dense index.
 */
export interface ActiveAntigravity {
  /** The view object this state was built for (identity check, like every other swap ref here). */
  view: AntigravityView
  /** The levers `disclosure` was CONSTRUCTED with — they are constructor-only in the physics. */
  levers: Partial<DisclosureLevers>
  disclosure: Disclosure
  field: AntigravityField
  /** The style resolver's size channel for this mode (writeAntigravitySizes). */
  sizeById: Map<string, number>
  /** Host id -> its ring, so the frame can reach a host's seats and footprint in O(1). */
  orbitOf: Map<string, ParentOrbit>
  /** Per-host gesture-start snapshots of the ring neighbours, for D̂ (see roomOf). */
  rooms: Map<string, RingSnapshot>
  /** Is the kernel being held warm for a gesture? The energy lifecycle's one bit of state. */
  warm: boolean
  /** Was the disclosure live LAST frame? One extra field rebuild on the settling frame — see the frame. */
  wasLive: boolean
  /**
   * Hosts that reached q = 1 while something was still moving. The spec's stutter mitigation: spawning
   * a generation mid-flight rebuilds the graph and the kernel underneath a gesture the hand is still
   * making, so the commit is HELD here until everything has parked and then reported in one batch.
   */
  pendingCommits: string[]
  /**
   * The array identities published into ForceParams, so a growth can be DETECTED (see the frame).
   *
   * ARMED HERE, in `syncAntigravityState`, and that is the point: this state and the plan params that
   * carry those very arrays into the kernel are produced by the same call, so anything that builds the
   * state has published them by construction. It used to be left null and re-armed by hand in
   * GraphView right after the call — one more line that a second call site could forget, and a null
   * here silently disables the grow guard rather than failing loudly.
   */
  published: { collideMul: Float32Array; chargeMul: Float32Array } | null
}

/**
 * Build (or carry forward) the live state for one graph build — and, handed the inbox, RETRACT it.
 *
 * THE ONE THING THAT MUST NOT BE LOST HERE is q, and there are two mechanisms that could lose it:
 *
 *   A LEVER CHANGE. The physics takes its levers in the constructor, so a new lever set is a new
 *   `Disclosure`, and `prev`'s own committed hosts are re-seeded into it (`setQ(id, 1)`). `prev` is
 *   the authority on that path rather than App's set, because a commit is HELD in `pendingCommits`
 *   until the picture parks — so the live book knows about commits App has not been told of yet.
 *
 *   A MODE EXIT AND RE-ENTRY. Off ⇒ this returns null, so the re-entry has NO `prev` to restore
 *   from — and App's `committed` set is permanent by design, which means the incoming graph already
 *   shows those hosts' children while the fresh `Disclosure` would hold every one of them at q = 0
 *   (children drawn at radius 0, i.e. snapped shut). `view.committed` is that path: App's set,
 *   filtered through `candidateIds` so a host this picture does not contain is NOT resurrected. The
 *   filter is what keeps a per-world id (`__cluster__:{L}:{c}` collides across databases) from
 *   opening a stranger's ring after a database switch.
 *
 * Either way a peek in flight is not restored, because the public physics surface deliberately does
 * not enumerate live entries and a peek is by definition the reversible state — it springs shut,
 * which is exactly what a peek does when you stop pushing anyway.
 *
 * `pending` is the frame's wheel inbox, and passing it is how a caller says "this is the transition
 * that owns the mode's lifetime". ON EXIT IT IS CLEARED, for the same reason the unmount clears it: a
 * delta aimed at a host in the killed picture must not be injected into the next one's wells — and it
 * cannot even be dropped harmlessly, because a non-empty inbox VETOES the frame loop's park (a
 * stranded entry is a 60Hz loop on a still picture for the rest of the mount) and only the step this
 * exit just switched off can drain it.
 *
 * The field is built here, at the SAME size as the kernel about to be built (`kernelIds.length`), from
 * the lexical slot order `buildIndex` will give that kernel — which is why the frame can then rebuild
 * it in place forever without the buffers ever growing, and therefore without the published array
 * identities ever going stale inside the kernel.
 */
export function syncAntigravityState(
  prev: ActiveAntigravity | null,
  view: AntigravityView | null,
  kernelIds: readonly string[],
  pending?: WheelInbox,
): ActiveAntigravity | null {
  if (!view) {
    if (prev) pending?.clear()
    return null
  }
  const levers = view.levers
  const reuse = prev && sameLevers(prev.levers, levers)
  let disclosure: Disclosure
  if (reuse && prev) {
    disclosure = prev.disclosure
  } else {
    disclosure = createDisclosure(levers)
    if (prev) for (const id of prev.disclosure.committed()) disclosure.setQ(id, 1)
    else for (const id of view.committed) if (view.candidateIds.has(id)) disclosure.setQ(id, 1)
  }
  const slotOf = new Map<string, number>()
  for (let i = 0; i < kernelIds.length; i++) if (!slotOf.has(kernelIds[i])) slotOf.set(kernelIds[i], i)
  const field = buildAntigravityField({
    count: kernelIds.length,
    indexOf: id => slotOf.get(id) ?? -1,
    orbits: view.orbits,
    state: disclosure,
    ring: view.ring,
    strength: view.radialStrength,
  }, prev?.field ?? createAntigravityField())
  const orbitOf = new Map<string, ParentOrbit>()
  for (const orbit of view.orbits) orbitOf.set(orbit.hostId, orbit)
  const state: ActiveAntigravity = {
    view,
    levers,
    disclosure,
    field,
    sizeById: prev?.sizeById ?? new Map<string, number>(),
    orbitOf,
    rooms: prev?.rooms ?? new Map(),
    warm: prev?.warm ?? false,
    wasLive: prev?.wasLive ?? false,
    pendingCommits: prev?.pendingCommits ?? [],
    // Armed with the arrays `antigravityParams(state)` is about to hand the kernel — see the field.
    published: { collideMul: field.collideMul, chargeMul: field.chargeMul },
  }
  writeAntigravitySizes(
    { orbits: view.orbits, field, indexOf: id => slotOf.get(id) ?? -1, collideRadius: view.collideRadius },
    state.sizeById,
  )
  return state
}

/**
 * The ForceParams patch that publishes (or RETRACTS) the mode's dense channels — the `SeedPlan.params`
 * payload, applied to the live params object at kernel build time.
 *
 * Out of mode every key is `undefined`, which `applyPlanParams` DELETES: `nodeS/collideMul/chargeMul/
 * radial` are then absent from the params object exactly as they were before the mode existed, which
 * is the form every backend's byte-identical reduction (and the wasm parity suite) is written against.
 */
export function antigravityParams(state: ActiveAntigravity | null): Partial<ForceParams> {
  if (!state) return { collideMul: undefined, chargeMul: undefined, radial: undefined, nodeS: undefined }
  return {
    collideMul: state.field.collideMul,
    chargeMul: state.field.chargeMul,
    radial: state.field.radial,
  }
}

/** Value equality over the lever bag — a fresh object per render must not rebuild the physics. */
function sameLevers(a: Partial<DisclosureLevers>, b: Partial<DisclosureLevers>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof DisclosureLevers>
  for (const key of keys) if (a[key] !== b[key]) return false
  return true
}

/**
 * THE MODE EXCLUSION INVARIANT. A zoom BAND and an antigravity disclosure both own every drawn
 * position and both publish a size channel, so two live at once is not a degraded picture — it is two
 * authorities writing the same attribute objects, which is the exact failure the "one size authority"
 * rule exists to forbid. App suspends the whole ladder in-mode (the two conjuncts in its
 * `useZoomGranularity` / `bandSpec` memos), so this can only fire if that suspension is ever broken —
 * which is why it throws rather than warns.
 */
export function assertModeExclusive(band: unknown, antigravity: unknown): void {
  if (band && antigravity) {
    throw new Error('antigravity: a zoom band and a disclosure cannot both be live (see the isolation contract)')
  }
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value
}
