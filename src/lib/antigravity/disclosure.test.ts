import { describe, it, expect } from 'vitest'
import {
  DISCLOSURE_DEFAULTS, DISCLOSURE_GESTURE_IDLE_FRAMES, DISCLOSURE_KICK_EPSILON,
  createDisclosure, type Disclosure,
} from './disclosure.ts'
import { WELL_BARRIER_DEFAULT, escapeBarrierIn, escapeBarrierOut } from './well.ts'

// The probe levers: W=0.9 so every dynamic number here is the SAME number well.test.ts pinned
// against the raw step, which is the point — the book of wells must not have its own physics.
const LEVERS = { W: 0.9 }
const W = 0.9
const QB = WELL_BARRIER_DEFAULT
const FIN = escapeBarrierIn(W, QB)
const FOUT = escapeBarrierOut(W, QB)

/**
 * The notches PER FRAME that hold the drive at exactly `k` × this well's own escape bar, once the
 * drive window has filled.
 *
 * The `× W` is the sign fix (F6) made arithmetic: the drive is denominated against a reference bar
 * taken at W = 1, so a well of stiffness W needs W times as much of it. That is the whole point — the
 * push no longer scales with the barrier it is pushing against, so `wellDepth` means what it says.
 *
 * And "once the window has filled" is the other half: this is a SUSTAINED level, not an impulse, so
 * every trajectory below has to give the one-pole window (τ = driveWindowFrames) time to reach it.
 */
const notches = (k: number) => k * W / DISCLOSURE_DEFAULTS.escapeGain

/** Frames of sustained pushing that lets the τ = 8 window settle to within ~0.1% of its level. */
const SUSTAINED_FRAMES = 60

function push(field: Disclosure, id: string, k: number, frames: number, direction: 1 | -1 = 1) {
  for (let f = 0; f < frames; f++) {
    field.injectWheel(id, notches(k), { direction })
    field.stepDisclosure()
  }
}

function coast(field: Disclosure, frames: number) {
  for (let f = 0; f < frames; f++) field.stepDisclosure()
}

/**
 * `count` notches delivered at `perSec` notches/second at 60Hz, then coasted to a park. The shape
 * every rate pin below is measured with — a real gesture is a NUMBER of notches at a RATE, and the
 * whole finding that produced the drive window is that the rate is what decides.
 */
function gesture(field: Disclosure, count: number, perSec: number, id = 'a') {
  const interval = 60 / perSec
  let next = 0
  let delivered = 0
  let frame = 0
  let peak = 0
  let committedAt = -1
  while (frame < 3000) {
    while (delivered < count && frame >= next) {
      field.injectWheel(id, 1)
      delivered += 1
      next += interval
    }
    field.stepDisclosure()
    frame += 1
    peak = Math.max(peak, field.q(id))
    if (committedAt < 0 && field.q(id) >= 1) committedAt = frame
    if (delivered >= count && !field.stepDisclosure().anyLive) break
  }
  return { q: field.q(id), peak, committedAt }
}

describe('injectWheel', () => {
  it('creates an entry only when something is actually pushed', () => {
    const field = createDisclosure(LEVERS)
    expect(field.size).toBe(0)
    expect(field.q('a')).toBe(0)
    field.injectWheel('a', 0)
    expect(field.size).toBe(0)
    field.injectWheel('a', 10)
    expect(field.size).toBe(1)
  })

  // WHAT THE CLAMP IS AND IS NOT, restated honestly. It is a ceiling on ONE event, so a momentum fling
  // that reports forty notches is worth `wheelDeltaClamp` of them — the same as the deliberate flick it
  // is being confused with, and no more. It is NOT a promise that a single event cannot commit: three
  // notches in one frame is exactly the gesture that is SUPPOSED to commit, and an event carrying three
  // notches is indistinguishable from three carrying one. The lever is where "how much is one event
  // allowed to be worth" is decided, and a small clamp really does forbid a one-event commit.
  it('clamps per EVENT: an absurd event is worth exactly wheelDeltaClamp notches', () => {
    const fling = createDisclosure(LEVERS)
    const flick = createDisclosure(LEVERS)
    fling.injectWheel('a', 1e6)
    flick.injectWheel('a', DISCLOSURE_DEFAULTS.wheelDeltaClamp)
    for (let f = 0; f < 40; f++) {
      fling.stepDisclosure()
      flick.stepDisclosure()
      expect(fling.q('a')).toBe(flick.q('a'))                // bit-identical trajectories
    }
  })

  it('cannot commit on one event when the clamp forbids it', () => {
    const clamped = createDisclosure({ ...LEVERS, wheelDeltaClamp: 0.2 })
    clamped.injectWheel('a', 1e6)
    coast(clamped, 600)
    expect(clamped.q('a')).toBe(0)
    expect(clamped.size).toBe(0)
  })

  it('adds up several events in one frame — a fast scroll is a stronger push', () => {
    const slow = createDisclosure(LEVERS)
    const fast = createDisclosure(LEVERS)
    for (let f = 0; f < 30; f++) {
      slow.injectWheel('a', notches(0.3))
      slow.stepDisclosure()
      fast.injectWheel('a', notches(0.3))
      fast.injectWheel('a', notches(0.3))
      fast.stepDisclosure()
    }
    expect(fast.q('a')).toBeGreaterThan(slow.q('a'))
  })

  it('reproduces the well pins exactly — same peek, same commit divide', () => {
    const peek = createDisclosure(LEVERS)
    push(peek, 'a', 0.99, SUSTAINED_FRAMES)
    expect(peek.q('a')).toBeCloseTo(0.139, 2)      // the 0.99×F*_in plateau, measured 0.13898
    coast(peek, 800)
    expect(peek.q('a')).toBe(0)

    const commit = createDisclosure(LEVERS)
    push(commit, 'a', 1.05, SUSTAINED_FRAMES)
    coast(commit, 800)
    expect(commit.q('a')).toBe(1)
    expect(commit.isCommitted('a')).toBe(true)

    const held = createDisclosure(LEVERS)
    push(held, 'a', 0.9, 600)
    expect(held.q('a')).toBeCloseTo(0.105, 2)      // sustained sub-barrier equilibrium, measured 0.1047
  })

  // THE DIVIDE IS A RATE, and this is the finding the drive window exists for: before it, the drive was
  // a one-frame impulse, so 50 notches at 10/s were worth ONE notch (no two ever landed in the same
  // frame) and there was a cliff between 10 and 12 notches/second that no lever named.
  it('commits on the notch RATE, not on the notch COUNT', () => {
    // Fifty notches, delivered slowly enough that the window never fills: nothing opens.
    expect(gesture(createDisclosure(), 50, 3).q).toBe(0)
    // Three, delivered fast: committed.
    expect(gesture(createDisclosure(), 3, 30).q).toBe(1)
  })

  it('pins the operating point: one notch peeks, three quick notches commit', () => {
    const one = gesture(createDisclosure(), 1, 60)
    expect(one.peak).toBeCloseTo(0.085, 3)                 // measured 0.08513 — a visible peek…
    expect(one.q).toBe(0)                                  // …that springs shut

    const three = gesture(createDisclosure(), 3, 30)
    expect(three.q).toBe(1)
    expect(three.committedAt).toBe(10)                     // ~1/6 s after the gesture starts

    const six = gesture(createDisclosure(), 6, 10)
    expect(six.q).toBe(1)
    expect(six.committedAt).toBe(33)

    // …and the same six notches a hair slower do not, because the divide is 60/escapeGain ≈ 8.3/s.
    const slower = gesture(createDisclosure(), 6, 7.5)
    expect(slower.q).toBe(0)
    expect(slower.peak).toBeCloseTo(0.116, 3)              // measured 0.11645

    const idle = gesture(createDisclosure(), 20, 3)
    expect(idle.q).toBe(0)
    expect(idle.peak).toBeCloseTo(0.086, 3)                // measured 0.08646 — one notch's worth
  })

  // DEVICE AGREEMENT — the whole reason the unit is the notch. A mouse hands over one big event every
  // six frames; a trackpad hands over eight small ones in the same span. At the same NOTCH RATE they
  // must reach the same verdict, and before the notch unit existed they were ~40x apart.
  it('agrees between a mouse and a trackpad at the same notch rate', () => {
    const mouse = gesture(createDisclosure(), 6, 10)
    const pad = createDisclosure()
    let frame = 0
    let next = 0
    let delivered = 0
    let committedAt = -1
    while (frame < 3000) {
      while (delivered < 48 && frame >= next) {              // 48 eighth-notches at 80/s = 10 notches/s
        pad.injectWheel('a', 0.125)
        delivered += 1
        next += 60 / 80
      }
      pad.stepDisclosure()
      frame += 1
      if (committedAt < 0 && pad.q('a') >= 1) committedAt = frame
      if (delivered >= 48 && !pad.stepDisclosure().anyLive) break
    }
    expect(mouse.q).toBe(1)
    expect(pad.q('a')).toBe(1)
    expect(Math.abs(committedAt - mouse.committedAt)).toBeLessThanOrEqual(6)   // measured 37 vs 33
  })

  it('re-collapses a committed parent through the OTHER bar', () => {
    const nudge = createDisclosure(LEVERS)
    nudge.setQ('a', 1)
    let dip = 1
    for (let f = 0; f < 60; f++) {
      nudge.injectWheel('a', notches(0.9), { direction: -1 })
      nudge.stepDisclosure()
      dip = Math.min(dip, nudge.q('a'))
    }
    expect(dip).toBeCloseTo(0.831, 2)              // measured 0.8312 at 0.9×F*_out
    coast(nudge, 800)
    expect(nudge.q('a')).toBe(1)                   // sub-threshold ⇒ springs back open

    const shut = createDisclosure(LEVERS)
    shut.setQ('a', 1)
    push(shut, 'a', 1.05, SUSTAINED_FRAMES, -1)
    coast(shut, 800)
    expect(shut.q('a')).toBe(0)
  })

  it('needs F*_out, not F*_in, to shut — stickiness is asymmetric', () => {
    expect(FOUT / FIN).toBeCloseTo(2.94, 1)
    const stubborn = createDisclosure(LEVERS)
    stubborn.setQ('a', 1)
    // A push that would have OPENED it outright barely moves it shut.
    push(stubborn, 'a', 1.05 * (FIN / FOUT), SUSTAINED_FRAMES, -1)
    coast(stubborn, 800)
    expect(stubborn.q('a')).toBe(1)
  })
})

describe('the park guarantee', () => {
  it('reaches an endpoint and goes quiet from either side of the barrier crest', () => {
    for (const [delta, endpoint] of [[1e-4, 1], [-1e-4, 0]] as const) {
      const field = createDisclosure(LEVERS)
      field.setQ('a', QB + delta)
      let frames = 0
      let live = true
      while (live && frames < 500) {
        live = field.stepDisclosure().anyLive
        frames++
      }
      expect(live).toBe(false)
      expect(frames).toBeLessThan(60)               // measured 32 frames either way
      expect(field.q('a')).toBe(endpoint)
    }
  })

  it('forgets a collapsed parent entirely, and keeps a committed one', () => {
    const field = createDisclosure(LEVERS)
    field.setQ('a', QB - 1e-4)
    field.setQ('b', QB + 1e-4)
    coast(field, 200)
    expect(field.size).toBe(1)
    expect(field.q('a')).toBe(0)
    expect(field.q('b')).toBe(1)
  })

  it('parks after any gesture that returns, without leaving a live entry behind', () => {
    const field = createDisclosure(LEVERS)
    push(field, 'a', 0.99, 30)
    let frames = 0
    while (field.stepDisclosure().anyLive && frames < 1000) frames++
    expect(frames).toBeLessThan(200)
    expect(field.size).toBe(0)
  })

  it('reports the endpoint crossings once, in the step they happen', () => {
    const field = createDisclosure(LEVERS)
    field.setQ('a', QB + 1e-4)
    let commits = 0
    for (let f = 0; f < 200; f++) commits += field.stepDisclosure().committed.length
    expect(commits).toBe(1)

    const shutting = createDisclosure(LEVERS)
    shutting.setQ('a', QB - 1e-4)
    let collapses = 0
    for (let f = 0; f < 200; f++) collapses += field.stepDisclosure().collapsed.length + shutting.stepDisclosure().collapsed.length
    expect(collapses).toBe(1)
  })

  it('holds a committed parent at exactly 1 forever', () => {
    const field = createDisclosure(LEVERS)
    push(field, 'a', 1.05, SUSTAINED_FRAMES)
    coast(field, 5000)
    expect(field.q('a')).toBe(1)
    expect(field.stepDisclosure().anyLive).toBe(false)
  })
})

describe('the kick', () => {
  it('saturates at kickMax however hard the wheel is spun', () => {
    const field = createDisclosure(LEVERS)
    for (let f = 0; f < 200; f++) field.injectWheel('a', DISCLOSURE_DEFAULTS.wheelDeltaClamp)
    expect(field.kick('a')).toBe(DISCLOSURE_DEFAULTS.kickMax)
  })

  it('decays to nothing within ~90 frames at 0.92', () => {
    const field = createDisclosure(LEVERS)
    for (let f = 0; f < 200; f++) field.injectWheel('a', DISCLOSURE_DEFAULTS.wheelDeltaClamp)
    field.setQ('a', 0.5)                            // keep the entry around while the kick fades
    let frames = 0
    while (field.kick('a') > 0 && frames < 500) { field.stepDisclosure(); frames++ }
    expect(frames).toBeGreaterThan(60)
    expect(frames).toBeLessThanOrEqual(95)          // measured 91 from kickMax 19 to ε=0.01
    expect(DISCLOSURE_KICK_EPSILON).toBeLessThan(0.02)
  })

  // `escapeGain: 0` isolates the kick: the wheel still charges the neighbourhood but drives no well at
  // all, so q never leaves 0 and the ONLY thing that can hold the entry live is the fading kick. (With
  // the drive live, a clamp's worth of notches in one frame is a commit — which is the point of the
  // operating point, and useless for testing what keeps a PARKED entry alive.)
  it('holds an otherwise-parked entry live until it has faded', () => {
    const field = createDisclosure({ ...LEVERS, escapeGain: 0 })
    field.injectWheel('a', DISCLOSURE_DEFAULTS.wheelDeltaClamp)
    expect(field.stepDisclosure().anyLive).toBe(true)
    coast(field, 70)
    expect(field.q('a')).toBe(0)
    expect(field.entry('a')?.rate).toBe(0)          // the drive window has emptied…
    expect(field.kick('a')).toBeGreaterThan(0)      // …and only the kick is still holding the entry
    expect(field.stepDisclosure().anyLive).toBe(true)
    coast(field, 200)
    expect(field.stepDisclosure().anyLive).toBe(false)
    expect(field.size).toBe(0)
  })
})

describe('bookkeeping', () => {
  it('reports only the entries that actually moved', () => {
    const field = createDisclosure(LEVERS)
    field.setQ('a', 0.5)
    field.setQ('b', 1)
    const step = field.stepDisclosure()
    expect([...step.moved]).toEqual(['a'])
  })

  it('reuses the result arrays across steps (zero steady-state allocation)', () => {
    const field = createDisclosure(LEVERS)
    field.setQ('a', 0.5)
    const first = field.stepDisclosure()
    const second = field.stepDisclosure()
    expect(second).toBe(first)
    expect(second.moved).toBe(first.moved)
  })

  it('records where each gesture started, and keeps it across a reversal', () => {
    const field = createDisclosure(LEVERS)
    push(field, 'a', 0.9, 40)
    const peek = field.q('a')
    expect(field.entry('a')?.gestureOrigin).toBe(0)
    coast(field, 400)

    field.setQ('a', 1)
    field.injectWheel('a', notches(0.5), { direction: -1 })
    expect(field.entry('a')?.gestureOrigin).toBe(1)
    field.stepDisclosure()
    field.injectWheel('a', notches(0.5), { direction: 1 })
    expect(field.entry('a')?.gestureOrigin).toBe(1)   // still the same gesture
    expect(peek).toBeGreaterThan(0)
  })

  it('lists committed parents into a caller buffer', () => {
    const field = createDisclosure(LEVERS)
    field.setQ('a', 1)
    field.setQ('b', 0.5)
    field.setQ('c', 1)
    const out: string[] = ['stale']
    expect(field.committed(out)).toBe(out)
    expect(out.sort()).toEqual(['a', 'c'])
  })

  it('forgets and clears', () => {
    const field = createDisclosure(LEVERS)
    field.setQ('a', 1)
    field.setQ('b', 1)
    field.forget('a')
    expect(field.q('a')).toBe(0)
    field.clear()
    expect(field.size).toBe(0)
  })
})

// THE GESTURE LATCH — what the wheel handler routes by when the picture under the pointer changes
// mid-gesture (a forming ring grows seats out from under the cursor).
describe('the gesture latch', () => {
  it('names whoever was pushed last, for the gesture window and no longer', () => {
    const field = createDisclosure({ ...LEVERS, escapeGain: 0 })
    expect(field.gestureHost()).toBeNull()
    field.injectWheel('a', 1)
    expect(field.gestureHost()).toBe('a')
    // The step that CONSUMES the input is not an idle one, so the window starts after it.
    for (let f = 0; f < DISCLOSURE_GESTURE_IDLE_FRAMES; f++) {
      field.stepDisclosure()
      expect(field.gestureHost()).toBe('a')
    }
    field.stepDisclosure()
    expect(field.gestureHost()).toBeNull()
  })

  it('follows the last host pushed, and survives a mid-gesture pick change', () => {
    const field = createDisclosure({ ...LEVERS, escapeGain: 0 })
    field.injectWheel('a', 1)
    field.stepDisclosure()
    field.injectWheel('a', 1)                        // the gesture continues on the same host
    expect(field.gestureHost()).toBe('a')
    field.stepDisclosure()
    // A genuinely new gesture on another host takes the latch over.
    field.injectWheel('b', 1)
    expect(field.gestureHost()).toBe('b')
  })

  it('releases the latch when its entry is forgotten or the book is cleared', () => {
    const field = createDisclosure({ ...LEVERS, escapeGain: 0 })
    field.injectWheel('a', 1)
    field.forget('a')
    expect(field.gestureHost()).toBeNull()
    field.injectWheel('b', 1)
    field.clear()
    expect(field.gestureHost()).toBeNull()
  })

  it('releases the latch when a peek springs shut and its entry is dropped', () => {
    const field = createDisclosure(LEVERS)
    field.injectWheel('a', 1)
    coast(field, 400)
    expect(field.size).toBe(0)                       // the entry parked at zero and was forgotten…
    expect(field.gestureHost()).toBeNull()           // …so nothing is latched to a host that is gone
  })
})

describe('levers', () => {
  it('eases the barrier for a parent that already looks big', () => {
    const stiff = createDisclosure({ ...LEVERS, apparentEase: 0.6 })
    const easy = createDisclosure({ ...LEVERS, apparentEase: 0.6 })
    // Same gesture, measured against the DEFAULT bar: the eased parent commits, the other returns.
    for (let f = 0; f < 30; f++) {
      stiff.injectWheel('a', notches(1.0), { apparent: 0 })
      easy.injectWheel('a', notches(1.0), { apparent: 1 })
      stiff.stepDisclosure()
      easy.stepDisclosure()
    }
    expect(easy.barrierOf('a')).toBeLessThan(stiff.barrierOf('a'))
    coast(stiff, 600)
    coast(easy, 600)
    expect(easy.q('a')).toBe(1)
    expect(stiff.q('a')).toBe(0)
  })

  it('vetoes a crowded parent: it can peek, but it costs more to keep opening', () => {
    const open = createDisclosure({ ...LEVERS, roomVeto: 1.5 })
    const crowded = createDisclosure({ ...LEVERS, roomVeto: 1.5 })
    for (let f = 0; f < 30; f++) {
      open.injectWheel('a', notches(1.2), { room: 1 })
      crowded.injectWheel('a', notches(1.2), { room: 0.05 })
      open.stepDisclosure()
      crowded.stepDisclosure()
    }
    coast(open, 600)
    coast(crowded, 600)
    expect(open.q('a')).toBe(1)
    expect(crowded.q('a')).toBe(0)
  })

  it('never lets the damping lever fall through the floor', () => {
    const leaky = createDisclosure({ ...LEVERS, damping: 0 })
    push(leaky, 'a', 0.9, 600)
    expect(leaky.q('a')).toBeCloseTo(0.105, 2)     // the floored-damping equilibrium, not a commit
  })

  // ESCAPE GAIN IS MONOTONE ACROSS ITS WHOLE RANGE — no dead zone at the bottom, no hidden cliff in
  // the middle. This is what "every slider changes something" has to mean for the mode's main knob:
  // the whole schema range is walked and the same gesture gets strictly stronger every step.
  it('escapeGain sweeps monotonically over the schema range', () => {
    const peaks = [1.8, 3.6, 7.2, 12, 18, 24].map(escapeGain =>
      gesture(createDisclosure({ escapeGain }), 1, 60).peak)
    const crossing = peaks.findIndex(peak => peak >= 1)
    // The crossing happens ONCE and near the top: no hidden cliff, and no gain above it that reverts.
    expect(crossing).toBeGreaterThan(2)
    expect(peaks.slice(crossing).every(peak => peak === 1)).toBe(true)
    // Every step below it is strictly stronger than the last: no dead zone anywhere in the range.
    for (let i = 1; i <= crossing; i++) expect(peaks[i]).toBeGreaterThan(peaks[i - 1])
    // …and the two ends of the range are the two ends of the behaviour.
    expect(gesture(createDisclosure({ escapeGain: 1.8 }), 3, 30).q).toBe(0)   // nothing ever opens
    expect(gesture(createDisclosure({ escapeGain: 24 }), 1, 60).q).toBe(1)    // one notch commits
    expect(gesture(createDisclosure(), 1, 60).q).toBe(0)                      // the default: a peek
    expect(gesture(createDisclosure(), 3, 30).q).toBe(1)
  })

  // THE SIGN OF wellDepth, and the bug this pin exists for: the drive used to be scaled by F*(W, qb0),
  // so it grew linearly in W while the velocity needed to clear the crest grows as sqrt(W) — a DEEPER
  // well was measurably EASIER to escape, exactly backwards from its own label. Against a reference bar
  // fixed at W = 1, higher is harder.
  it('makes a DEEPER well harder to escape, not easier', () => {
    const shallow = gesture(createDisclosure({ W: 0.4 }), 6, 10)
    const nominal = gesture(createDisclosure({ W: 1 }), 6, 10)
    const deep = gesture(createDisclosure({ W: 2.5 }), 6, 10)
    expect(shallow.q).toBe(1)
    expect(nominal.q).toBe(1)
    expect(deep.q).toBe(0)                                  // the same gesture no longer opens it
    // …and the shallow one gives way sooner than the nominal one.
    expect(shallow.committedAt).toBeLessThan(nominal.committedAt)
    // The peek a sub-threshold push reaches shrinks with depth, monotonically.
    expect(deep.peak).toBeLessThan(gesture(createDisclosure({ W: 1 }), 20, 3).peak)
  })

  // τ IS THE GESTURE-LENGTH KNOB. The SUSTAINED divide is 60/escapeGain notches/second whatever τ is
  // (the window converges to the injected rate), so what τ changes is how many notches a SHORT gesture
  // needs before it gets there: a wide window is deliberate, a narrow one is twitchy.
  it('driveWindowFrames decides how long a gesture must be, not what rate it needs', () => {
    const short = (tau: number) => gesture(createDisclosure({ driveWindowFrames: tau }), 6, 10)
    expect(short(3).q).toBe(1)
    expect(short(8).q).toBe(1)
    expect(short(24).q).toBe(0)                             // the window never fills in 36 frames
    expect(short(3).committedAt).toBeLessThan(short(8).committedAt)
    // …but a LONG gesture at the same rate commits at every τ, because the divide did not move.
    for (const tau of [3, 8, 24]) {
      expect(gesture(createDisclosure({ driveWindowFrames: tau }), 40, 10).q).toBe(1)
    }
    // …and one below the divide commits at none of them.
    for (const tau of [3, 8, 24]) {
      expect(gesture(createDisclosure({ driveWindowFrames: tau }), 40, 7).q).toBe(0)
    }
  })

  it('exposes its tuning', () => {
    const field = createDisclosure({ ...LEVERS, kickMax: 3 })
    expect(field.tuning.kickMax).toBe(3)
    expect(field.tuning.W).toBe(0.9)
  })
})

describe('long frames', () => {
  it('splits the accumulated drive across substeps instead of scaling the well', () => {
    const smooth = createDisclosure(LEVERS)
    const stuttering = createDisclosure(LEVERS)
    for (let f = 0; f < SUSTAINED_FRAMES; f++) {
      smooth.injectWheel('a', notches(1.05))
      smooth.stepDisclosure(1)
    }
    for (let f = 0; f < SUSTAINED_FRAMES / 2; f++) {
      stuttering.injectWheel('a', notches(1.05))
      stuttering.injectWheel('a', notches(1.05))
      stuttering.stepDisclosure(2)                 // half the frames, twice the delta each
    }
    coast(smooth, 800)
    coast(stuttering, 800)
    expect(smooth.q('a')).toBe(1)
    expect(stuttering.q('a')).toBe(1)
  })

  it('caps the substep count so a stalled tab cannot commit everything at once', () => {
    const field = createDisclosure(LEVERS)
    field.injectWheel('a', notches(0.5))
    field.stepDisclosure(10_000)
    coast(field, 400)
    expect(field.q('a')).toBe(0)
  })
})
