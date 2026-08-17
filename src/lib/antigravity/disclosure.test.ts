import { describe, it, expect } from 'vitest'
import {
  DISCLOSURE_DEFAULTS, DISCLOSURE_KICK_EPSILON, createDisclosure, type Disclosure,
} from './disclosure.ts'
import { WELL_BARRIER_DEFAULT, escapeBarrierIn, escapeBarrierOut } from './well.ts'

// The probe levers: W=0.9 so every dynamic number here is the SAME number well.test.ts pinned
// against the raw step, which is the point — the book of wells must not have its own physics.
const LEVERS = { W: 0.9 }
const W = 0.9
const QB = WELL_BARRIER_DEFAULT
const FIN = escapeBarrierIn(W, QB)
const FOUT = escapeBarrierOut(W, QB)

/** The wheel delta that produces a drive of exactly `k` × the escape bar for that direction. */
const notches = (k: number) => k / DISCLOSURE_DEFAULTS.escapeGain

function push(field: Disclosure, id: string, k: number, frames: number, direction: 1 | -1 = 1) {
  for (let f = 0; f < frames; f++) {
    field.injectWheel(id, notches(k), { direction })
    field.stepDisclosure()
  }
}

function coast(field: Disclosure, frames: number) {
  for (let f = 0; f < frames; f++) field.stepDisclosure()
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

  it('clamps per EVENT, so one fling cannot commit', () => {
    const clamped = createDisclosure(LEVERS)
    clamped.injectWheel('a', 1e6)
    clamped.stepDisclosure()
    coast(clamped, 400)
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
    push(peek, 'a', 0.99, 30)
    expect(peek.q('a')).toBeCloseTo(0.202, 2)      // the 0.99×F*_in peak, measured 0.2023
    coast(peek, 400)
    expect(peek.q('a')).toBe(0)

    const commit = createDisclosure(LEVERS)
    push(commit, 'a', 1.05, 30)
    coast(commit, 400)
    expect(commit.q('a')).toBe(1)
    expect(commit.isCommitted('a')).toBe(true)

    const held = createDisclosure(LEVERS)
    push(held, 'a', 0.9, 600)
    expect(held.q('a')).toBeCloseTo(0.105, 2)      // sustained sub-barrier equilibrium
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
    expect(dip).toBeCloseTo(0.738, 2)              // measured 0.7382 at 0.9×F*_out
    coast(nudge, 400)
    expect(nudge.q('a')).toBe(1)                   // sub-threshold ⇒ springs back open

    const shut = createDisclosure(LEVERS)
    shut.setQ('a', 1)
    push(shut, 'a', 1.05, 60, -1)
    coast(shut, 400)
    expect(shut.q('a')).toBe(0)
  })

  it('needs F*_out, not F*_in, to shut — stickiness is asymmetric', () => {
    expect(FOUT / FIN).toBeCloseTo(2.94, 1)
    const stubborn = createDisclosure(LEVERS)
    stubborn.setQ('a', 1)
    // A push that would have OPENED it outright barely moves it shut.
    push(stubborn, 'a', 1.05 * (FIN / FOUT), 60, -1)
    coast(stubborn, 400)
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
    push(field, 'a', 1.05, 30)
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

  it('decays to nothing within ~60 frames at 0.92', () => {
    const field = createDisclosure(LEVERS)
    for (let f = 0; f < 200; f++) field.injectWheel('a', DISCLOSURE_DEFAULTS.wheelDeltaClamp)
    field.setQ('a', 0.5)                            // keep the entry around while the kick fades
    let frames = 0
    while (field.kick('a') > 0 && frames < 500) { field.stepDisclosure(); frames++ }
    expect(frames).toBeGreaterThan(40)
    expect(frames).toBeLessThanOrEqual(62)          // measured 61 from kickMax 1.5 to ε=0.01
    expect(DISCLOSURE_KICK_EPSILON).toBeLessThan(0.02)
  })

  it('holds an otherwise-parked entry live until it has faded', () => {
    const field = createDisclosure(LEVERS)
    field.injectWheel('a', DISCLOSURE_DEFAULTS.wheelDeltaClamp)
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
    for (let f = 0; f < 30; f++) {
      smooth.injectWheel('a', notches(1.05))
      smooth.stepDisclosure(1)
    }
    for (let f = 0; f < 15; f++) {
      stuttering.injectWheel('a', notches(1.05))
      stuttering.injectWheel('a', notches(1.05))
      stuttering.stepDisclosure(2)                 // half the frames, twice the delta each
    }
    coast(smooth, 400)
    coast(stuttering, 400)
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
