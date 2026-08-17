import { describe, it, expect } from 'vitest'
import {
  WELL_BARRIER_DEFAULT, WELL_BARRIER_MAX, WELL_DAMPING_DEFAULT, WELL_DAMPING_FLOOR,
  barrierExtrema, canEscape, clampDamping, effectiveBarrier, escapeBarrierIn, escapeBarrierOut,
  stepWell, stepWellRaw, wellForce, wellPotential, type WellState,
} from './well.ts'

// The probe configuration every dynamic pin below was measured at. W is deliberately NOT the
// default 1.0: the numbers were taken at 0.9, and pinning them at the value they were measured at
// is worth more than pinning them at a rounder one.
const W = 0.9
const QB = 0.35
const FIN = escapeBarrierIn(W, QB)
const FOUT = escapeBarrierOut(W, QB)

interface Trace {
  q: number
  qDot: number
  peak: number
  commitFrame: number
}

/** Run the well for `frames`, driving for the first `hold` of them. Frame-counted, as the well is. */
function run(opts: {
  drive: number
  frames: number
  hold?: number
  q?: number
  qDot?: number
  damping?: number
  raw?: boolean
}): Trace {
  const { drive, frames, hold = frames, damping = WELL_DAMPING_DEFAULT, raw = false } = opts
  const state: WellState = { q: opts.q ?? 0, qDot: opts.qDot ?? 0 }
  let peak = state.q
  let trough = state.q
  let commitFrame = -1
  for (let f = 0; f < frames; f++) {
    const drivenBy = f < hold ? drive : 0
    if (raw) stepWellRaw(state, drivenBy, W, QB, damping)
    else stepWell(state, drivenBy, { W, qb: QB, damping })
    if (state.q > peak) peak = state.q
    if (state.q < trough) trough = state.q
    if (state.q >= 1 && commitFrame < 0) commitFrame = f + 1
  }
  return { q: state.q, qDot: state.qDot, peak, commitFrame }
}

describe('wellForce', () => {
  it('has exactly the three fixed points 0, qb and 1', () => {
    expect(wellForce(0, W, QB)).toBeCloseTo(0, 12)
    expect(wellForce(QB, W, QB)).toBeCloseTo(0, 12)
    expect(wellForce(1, W, QB)).toBeCloseTo(0, 12)
  })

  it('restores toward 0 below the barrier and toward 1 above it', () => {
    for (const q of [0.02, 0.1, 0.2, 0.34]) expect(wellForce(q, W, QB)).toBeLessThan(0)
    for (const q of [0.36, 0.5, 0.75, 0.98]) expect(wellForce(q, W, QB)).toBeGreaterThan(0)
  })

  it('scales linearly with stiffness', () => {
    expect(wellForce(0.2, 2, QB)).toBeCloseTo(2 * wellForce(0.2, 1, QB), 12)
  })
})

describe('escape bars (closed form)', () => {
  it('pins F*_in and F*_out at W=0.9, qb=0.35', () => {
    expect(FIN).toBeCloseTo(0.0230, 3)      // measured 0.022989
    expect(FOUT).toBeCloseTo(0.0675, 3)     // measured 0.067539
  })

  it('puts the extrema either side of the barrier', () => {
    const { qMinus, qPlus } = barrierExtrema(QB)
    expect(qMinus).toBeGreaterThan(0)
    expect(qMinus).toBeLessThan(QB)
    expect(qPlus).toBeGreaterThan(QB)
    expect(qPlus).toBeLessThan(1)
  })

  it('finds the extrema of g, so no sampled q pushes back harder than the bar', () => {
    for (let q = 0; q <= QB; q += QB / 500) {
      expect(Math.abs(wellForce(q, W, QB))).toBeLessThanOrEqual(FIN + 1e-12)
    }
    for (let q = QB; q <= 1; q += (1 - QB) / 500) {
      expect(Math.abs(wellForce(q, W, QB))).toBeLessThanOrEqual(FOUT + 1e-12)
    }
  })

  it('pins STICKINESS — F*_out / F*_in — across the barrier position', () => {
    const ratio = (qb: number) => escapeBarrierOut(W, qb) / escapeBarrierIn(W, qb)
    expect(ratio(0.35)).toBeCloseTo(2.94, 1)     // measured 2.9379
    expect(ratio(0.5)).toBeCloseTo(1.0, 2)       // a symmetric well: as easy to shut as to open
    expect(ratio(0.2)).toBeCloseTo(11.63, 1)     // measured 11.634 — hair trigger in, vault out
    for (const qb of [0.2, 0.35, 0.5]) {
      // Stickiness falls monotonically as the barrier moves right; ±2% around the measured values.
      const measured = { 0.2: 11.634, 0.35: 2.9379, 0.5: 1.0 }[qb] as number
      expect(Math.abs(ratio(qb) / measured - 1)).toBeLessThan(0.02)
    }
  })

  it('is stiffness-proportional in both directions', () => {
    expect(escapeBarrierIn(2 * W, QB)).toBeCloseTo(2 * FIN, 12)
    expect(escapeBarrierOut(2 * W, QB)).toBeCloseTo(2 * FOUT, 12)
  })
})

describe('wellPotential', () => {
  it('is zero at the collapsed state and peaks at the barrier', () => {
    expect(wellPotential(0, W, QB)).toBeCloseTo(0, 12)
    expect(wellPotential(QB, W, QB)).toBeGreaterThan(wellPotential(QB - 0.05, W, QB))
    expect(wellPotential(QB, W, QB)).toBeGreaterThan(wellPotential(QB + 0.05, W, QB))
  })

  it('is the antiderivative of the force: −dU/dq === f_well', () => {
    const h = 1e-5
    for (const q of [0.05, 0.2, 0.35, 0.6, 0.9]) {
      const slope = (wellPotential(q + h, W, QB) - wellPotential(q - h, W, QB)) / (2 * h)
      expect(-slope).toBeCloseTo(wellForce(q, W, QB), 8)
    }
  })
})

describe('stepWell — the peek/commit divide', () => {
  it('returns elastically from a 0.99×F*_in push held 30 frames', () => {
    const trace = run({ drive: 0.99 * FIN, frames: 400, hold: 30 })
    expect(trace.peak).toBeCloseTo(0.202, 2)     // measured 0.2023
    expect(trace.q).toBeLessThan(0.002)
    expect(trace.commitFrame).toBe(-1)
  })

  it('commits from a 1.05×F*_in push held for the same 30 frames', () => {
    const trace = run({ drive: 1.05 * FIN, frames: 400, hold: 30 })
    expect(trace.q).toBe(1)
    expect(trace.commitFrame).toBeGreaterThan(0)
  })

  it('settles a sustained sub-barrier drive at an equilibrium peek', () => {
    expect(run({ drive: 0.3 * FIN, frames: 600 }).q).toBeCloseTo(0.024, 2)   // measured 0.02409
    expect(run({ drive: 0.9 * FIN, frames: 600 }).q).toBeCloseTo(0.105, 2)   // measured 0.10465
  })

  it('collapses a released peek within ~40 frames', () => {
    const warm = run({ drive: 0.9 * FIN, frames: 30 })
    const released = run({ q: warm.q, qDot: warm.qDot, drive: 0, frames: 40 })
    expect(released.q).toBeLessThan(0.002)
  })

  it('pins commit times against drive strength', () => {
    const at = (k: number) => run({ drive: k * FIN, frames: 2000 }).commitFrame
    expect(at(1.1)).toBeGreaterThanOrEqual(19)      // measured 23 (spec ≈22 ±3)
    expect(at(1.1)).toBeLessThanOrEqual(25)
    expect(at(2.5)).toBeGreaterThanOrEqual(5)       // measured 9 (spec ≈8 ±3)
    expect(at(2.5)).toBeLessThanOrEqual(11)
    // Monotone: harder push, sooner commit.
    expect(at(2.5)).toBeLessThan(at(1.5))
    expect(at(1.5)).toBeLessThan(at(1.1))
  })

  it('pins the duration matrix: a weak push needs a long hold, a strong one does not', () => {
    expect(run({ drive: 1.02 * FIN, frames: 800, hold: 20 }).q).toBeLessThan(0.002)
    expect(run({ drive: 1.02 * FIN, frames: 800, hold: 30 }).q).toBe(1)
    expect(run({ drive: 1.3 * FIN, frames: 800, hold: 6 }).q).toBeLessThan(0.002)
    expect(run({ drive: 1.3 * FIN, frames: 800, hold: 10 }).q).toBe(1)
  })

  it('re-collapses a committed parent only past F*_out', () => {
    const nudged = run({ q: 1, drive: -0.9 * FOUT, frames: 400, hold: 60 })
    expect(nudged.q).toBe(1)
    const shut = run({ q: 1, drive: -1.05 * FOUT, frames: 400, hold: 60 })
    expect(shut.q).toBe(0)
  })

  it('keeps q inside [0,1] under an absurd drive in either direction', () => {
    expect(run({ drive: 50, frames: 50 }).q).toBe(1)
    expect(run({ q: 1, drive: -50, frames: 50 }).q).toBe(0)
  })
})

describe('the damping floor', () => {
  it('WHY IT EXISTS: raw, at c=0.12, a 0.9×F*_in drive commits anyway', () => {
    const leaky = run({ drive: 0.9 * FIN, frames: 2000, damping: 0.12, raw: true })
    expect(leaky.q).toBe(1)
    expect(leaky.commitFrame).toBeGreaterThan(15)     // measured 25
    expect(leaky.commitFrame).toBeLessThan(35)
    // ...and it does not even need the drive held: 30 frames of it is enough.
    expect(run({ drive: 0.9 * FIN, frames: 2000, hold: 30, damping: 0.12, raw: true }).q).toBe(1)
  })

  it('clamped, the same drive settles at the same peek the default damping gives', () => {
    expect(run({ drive: 0.9 * FIN, frames: 2000, damping: 0.12 }).q).toBeCloseTo(0.105, 2)
    expect(run({ drive: 0.9 * FIN, frames: 2000, damping: WELL_DAMPING_FLOOR }).q).toBeCloseTo(0.105, 2)
  })

  it('clampDamping only ever raises', () => {
    expect(clampDamping(0)).toBe(WELL_DAMPING_FLOOR)
    expect(clampDamping(0.179)).toBe(WELL_DAMPING_FLOOR)
    expect(clampDamping(0.25)).toBe(0.25)
    expect(clampDamping(0.9)).toBe(0.9)
  })
})

describe('effectiveBarrier', () => {
  const base = { qb0: WELL_BARRIER_DEFAULT, apparentEase: 0, apparent: 0, roomVeto: 0, room: 1, qbMin: 0.05 }

  it('reduces to qb0 with every lever off', () => {
    expect(effectiveBarrier(0, base)).toBeCloseTo(WELL_BARRIER_DEFAULT, 12)
    expect(effectiveBarrier(0.9, base)).toBeCloseTo(WELL_BARRIER_DEFAULT, 12)
  })

  it('eases the barrier for a node that already looks big', () => {
    const eased = effectiveBarrier(0, { ...base, apparentEase: 0.6, apparent: 1 })
    expect(eased).toBeCloseTo(WELL_BARRIER_DEFAULT * 0.4, 12)
    expect(eased).toBeLessThan(WELL_BARRIER_DEFAULT)
    // Escaping is correspondingly cheaper — the whole point of the lever.
    expect(escapeBarrierIn(W, eased)).toBeLessThan(FIN)
  })

  it('vetoes progressively once q passes the room the neighbourhood affords', () => {
    const crowded = { ...base, roomVeto: 0.5, room: 0.2 }
    expect(effectiveBarrier(0.1, crowded)).toBeCloseTo(WELL_BARRIER_DEFAULT, 12)  // peeking is free
    expect(effectiveBarrier(0.3, crowded)).toBeCloseTo(WELL_BARRIER_DEFAULT + 0.05, 12)
    expect(effectiveBarrier(0.5, crowded)).toBeGreaterThan(effectiveBarrier(0.3, crowded))
  })

  it('clamps to [qbMin, WELL_BARRIER_MAX]', () => {
    expect(effectiveBarrier(0, { ...base, apparentEase: 1, apparent: 1 })).toBe(0.05)
    expect(effectiveBarrier(1, { ...base, roomVeto: 10, room: 0 })).toBe(WELL_BARRIER_MAX)
  })
})

describe('canEscape (affordance only)', () => {
  it('is false for a parent sitting still below the barrier', () => {
    expect(canEscape(0, 0, W, QB)).toBe(false)
    expect(canEscape(0.2, 0, W, QB)).toBe(false)
  })

  it('is true once the kinetic term covers the remaining crest', () => {
    const gap = wellPotential(QB, W, QB) - wellPotential(0.2, W, QB)
    const need = Math.sqrt(2 * gap)
    expect(canEscape(0.2, need * 0.99, W, QB)).toBe(false)
    expect(canEscape(0.2, need * 1.01, W, QB)).toBe(true)
  })

  it('is trivially true at or past the crest', () => {
    expect(canEscape(QB, 0, W, QB)).toBe(true)
    expect(canEscape(0.8, 0, W, QB)).toBe(true)
  })

  it('lights BEFORE the commit lands, and never lights for a gesture that returns', () => {
    // The rim is early by design (the energy form ignores the damping that is busy removing that
    // energy), but it must not be early on a push that provably comes back.
    const litFrame = (k: number, hold: number) => {
      const state: WellState = { q: 0, qDot: 0 }
      let lit = -1, commit = -1
      for (let f = 0; f < 400; f++) {
        stepWell(state, f < hold ? k * FIN : 0, { W, qb: QB, damping: WELL_DAMPING_DEFAULT })
        if (lit < 0 && canEscape(state.q, state.qDot, W, QB)) lit = f + 1
        if (commit < 0 && state.q >= 1) commit = f + 1
      }
      return { lit, commit, q: state.q }
    }
    const committing = litFrame(1.05, 30)
    expect(committing.q).toBe(1)
    expect(committing.lit).toBeGreaterThan(0)
    expect(committing.lit).toBeLessThan(committing.commit)   // measured lit 19, commit 27

    const returning = litFrame(0.99, 30)
    expect(returning.q).toBeLessThan(0.002)
    expect(returning.lit).toBe(-1)
  })
})
