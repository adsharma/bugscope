// Characterization tests for the zoom ladder: the layout of the rungs, the hysteretic quantizer,
// and the little state machine that keeps a rung change from firing while the camera is still
// moving. Pure module — no React, no sigma, no graph types.

import { describe, it, expect } from 'vitest'
import {
  INITIAL_LADDER_STATE,
  LADDER_FADE,
  LADDER_FIRST_NOTCH,
  LADDER_LAST_NOTCH,
  LEAF_LEVEL,
  WHEEL_NOTCH,
  altitudeFromCameraRatio,
  buildZoomLadder,
  ladderStratumId,
  resolveLadderIndex,
  stepLadder,
} from './zoomLadder.ts'
import type { LadderState, ZoomLadder } from './zoomLadder.ts'

/** The ladder the clustered fixture produces: two cluster levels plus the leaf. */
function fixtureLadder(): ZoomLadder {
  return buildZoomLadder([0, 1])
}

function entersOf(ladder: ZoomLadder): number[] {
  return ladder.lens.strata.map(stratum => stratum.enter)
}

function topsOf(ladder: ZoomLadder): number[] {
  return ladder.lens.strata.map(stratum => stratum.enter * (stratum.fade ?? 1))
}

/** Sigma's `minCameraRatio: 0.03` — the deepest altitude the camera can ever reach. */
const MAX_ALTITUDE = 1 / 0.03

describe('buildZoomLadder — rungs', () => {
  it('orders rungs coarsest first with the leaf last', () => {
    const ladder = fixtureLadder()

    expect(ladder.levels).toEqual([1, 0, LEAF_LEVEL])
    expect(ladder.lens.strata.map(stratum => stratum.id)).toEqual(['level:1', 'level:0', 'level:-1'])
    expect(ladderStratumId(LEAF_LEVEL)).toBe('level:-1')
  })

  it('places the fixture bands where the notch arithmetic says', () => {
    const ladder = fixtureLadder()

    // enter_1 = sqrt(1.7/1.3)·1.7^1, enter_2 = sqrt(1.7/1.3)·1.7^4 — one notch in, then four.
    expect(entersOf(ladder)[0]).toBe(0)
    expect(entersOf(ladder)[1]).toBeCloseTo(1.944024, 6)
    expect(entersOf(ladder)[2]).toBeCloseTo(9.550992, 6)
    expect(topsOf(ladder)[1]).toBeCloseTo(2.527232, 6)
    expect(topsOf(ladder)[2]).toBeCloseTo(12.416289, 6)
    expect(ladder.lens.strata[1].fade).toBe(LADDER_FADE)
  })

  it('pins the first and last bands to their notch counts however many levels there are', () => {
    const four = buildZoomLadder([0, 1, 2, 3])
    const six = buildZoomLadder([0, 1, 2, 3, 4, 5])
    const anchor = Math.sqrt(WHEEL_NOTCH / LADDER_FADE)

    expect(four.levels).toEqual([3, 2, 1, 0, LEAF_LEVEL])
    expect(six.levels).toEqual([5, 4, 3, 2, 1, 0, LEAF_LEVEL])
    for (const ladder of [four, six]) {
      const enters = entersOf(ladder)
      expect(enters[1]).toBeCloseTo(anchor * WHEEL_NOTCH ** LADDER_FIRST_NOTCH, 10)
      expect(enters[enters.length - 1]).toBeCloseTo(anchor * WHEEL_NOTCH ** LADDER_LAST_NOTCH, 10)
    }
  })

  it('narrows the fade once the bands crowd closer together than the fade itself', () => {
    // Two rungs of gap: spacing is 1.7^3, far wider than the fade, so the fade stays at its cap.
    expect(buildZoomLadder([0, 1]).lens.strata[1].fade).toBe(LADDER_FADE)
    // Six bands: spacing is 1.7^0.6, and half of that (sqrt) is tighter than the cap.
    const crowded = buildZoomLadder([0, 1, 2, 3, 4, 5]).lens.strata[1].fade ?? 1
    expect(crowded).toBeLessThan(LADDER_FADE)
    expect(crowded).toBeCloseTo(Math.sqrt(WHEEL_NOTCH ** 0.6), 10)
  })

  it('dedupes and sorts its input descending', () => {
    expect(buildZoomLadder([1, 0, 1, 2, 0]).levels).toEqual([2, 1, 0, LEAF_LEVEL])
  })

  it('drops the leaf rung when asked, leaving a single band at the first notch', () => {
    const ladder = buildZoomLadder([0, 1], { includeLeaf: false })

    expect(ladder.levels).toEqual([1, 0])
    expect(entersOf(ladder)[1]).toBeCloseTo(1.944024, 6)
    expect(ladder.lens.strata[1].fade).toBe(LADDER_FADE)
  })

  it('is dormant with fewer than two rungs: every stratum enters at 0', () => {
    const leafOnly = buildZoomLadder([])
    const oneLevel = buildZoomLadder([0], { includeLeaf: false })
    const nothing = buildZoomLadder([], { includeLeaf: false })

    expect(leafOnly.levels).toEqual([LEAF_LEVEL])
    expect(leafOnly.lens.strata).toEqual([{ id: 'level:-1', enter: 0 }])
    expect(oneLevel.lens.strata).toEqual([{ id: 'level:0', enter: 0 }])
    expect(nothing.levels).toEqual([])
    expect(nothing.lens.strata).toEqual([])
  })

  it('holds its invariants for 1 through 6 cluster levels', () => {
    for (let count = 1; count <= 6; count++) {
      const ladder = buildZoomLadder(Array.from({ length: count }, (_, i) => i))
      const strata = ladder.lens.strata
      expect(ladder.levels).toHaveLength(count + 1)
      expect(strata[0].enter).toBe(0)

      for (let i = 1; i < strata.length; i++) {
        // strictly ascending enters…
        expect(strata[i].enter).toBeGreaterThan(strata[i - 1].enter)
        // …no band overlapping the next band's enter (one notch stays decisive)…
        const top = strata[i].enter * (strata[i].fade ?? 1)
        if (i + 1 < strata.length) expect(top).toBeLessThanOrEqual(strata[i + 1].enter)
      }
      // …and the whole ladder reachable inside sigma's camera limits.
      const tops = topsOf(ladder)
      expect(tops[tops.length - 1]).toBeLessThan(MAX_ALTITUDE)
    }
  })
})

describe('altitudeFromCameraRatio', () => {
  it('inverts the camera ratio, because ratio 1 is the fit', () => {
    expect(altitudeFromCameraRatio(1)).toBe(1)
    expect(altitudeFromCameraRatio(0.5)).toBe(2)
    expect(altitudeFromCameraRatio(12)).toBe(1 / 12)
  })

  it('reads anything the camera could not actually be at as the fit', () => {
    expect(altitudeFromCameraRatio(0)).toBe(1)
    expect(altitudeFromCameraRatio(-1)).toBe(1)
    expect(altitudeFromCameraRatio(Number.NaN)).toBe(1)
    expect(altitudeFromCameraRatio(Number.POSITIVE_INFINITY)).toBe(1)
  })
})

describe('resolveLadderIndex', () => {
  it('promotes only once the next rung is FULLY present (at the band top)', () => {
    const ladder = fixtureLadder()
    const [, enter1, enter2] = entersOf(ladder)
    const [, top1, top2] = topsOf(ladder)

    expect(resolveLadderIndex(ladder, enter1, 0)).toBe(0)
    expect(resolveLadderIndex(ladder, top1, 0)).toBe(1)
    expect(resolveLadderIndex(ladder, enter2, 1)).toBe(1)
    expect(resolveLadderIndex(ladder, top2, 1)).toBe(2)
  })

  it('holds whichever rung it is on while x sits inside a band', () => {
    const ladder = fixtureLadder()
    const mid = (entersOf(ladder)[1] + topsOf(ladder)[1]) / 2

    expect(resolveLadderIndex(ladder, mid, 0)).toBe(0)
    expect(resolveLadderIndex(ladder, mid, 1)).toBe(1)
  })

  it('demotes only once the rung has NO presence left (at the band enter)', () => {
    const ladder = fixtureLadder()
    const [, enter1, enter2] = entersOf(ladder)

    expect(resolveLadderIndex(ladder, enter1, 1)).toBe(0)
    expect(resolveLadderIndex(ladder, enter1 * 1.001, 1)).toBe(1)
    expect(resolveLadderIndex(ladder, enter2, 2)).toBe(1)
  })

  it('jumps as many rungs as the altitude demands, in one answer', () => {
    const ladder = fixtureLadder()

    expect(resolveLadderIndex(ladder, 40, 0)).toBe(2)
    expect(resolveLadderIndex(ladder, 1, 2)).toBe(0)
  })

  it('clamps a current index that is off the ladder (or not a number at all)', () => {
    const ladder = fixtureLadder()

    expect(resolveLadderIndex(ladder, 1, 99)).toBe(0)
    expect(resolveLadderIndex(ladder, 40, -5)).toBe(2)
    expect(resolveLadderIndex(ladder, 40, 99)).toBe(2)
    expect(resolveLadderIndex(ladder, Number.NaN, Number.NaN)).toBe(0)
  })

  it('answers 0 for a ladder with no rungs at all', () => {
    expect(resolveLadderIndex(buildZoomLadder([], { includeLeaf: false }), 5, 0)).toBe(0)
  })

  it('is idempotent everywhere: resolving its own answer changes nothing', () => {
    const ladder = fixtureLadder()
    const steps = 60

    for (let step = 0; step <= steps; step++) {
      const x = 40 ** (step / steps)   // geometric sweep 1 -> 40
      for (let start = 0; start < ladder.levels.length; start++) {
        const once = resolveLadderIndex(ladder, x, start)
        expect(resolveLadderIndex(ladder, x, once)).toBe(once)
        expect(once).toBeGreaterThanOrEqual(0)
        expect(once).toBeLessThan(ladder.levels.length)
      }
    }
  })
})

describe('stepLadder', () => {
  const ladder = fixtureLadder()
  const altitude = (x: number) => ({ type: 'altitude' as const, x })
  const SETTLED = { type: 'settled' as const }

  /** Feed a whole gesture, counting how many times the published rung actually changed. */
  function run(state: LadderState, xs: number[]) {
    let changes = 0
    let current = state
    for (const x of xs) {
      const next = stepLadder(ladder, current, altitude(x))
      if (next.index !== current.index) changes += 1
      current = next
    }
    return { state: current, changes }
  }

  it('starts at the base rung, at the fit', () => {
    expect(INITIAL_LADDER_STATE).toEqual({ index: 0, phase: 'idle', x: 1 })
  })

  it('returns the SAME OBJECT when the altitude has not moved (a pan is free)', () => {
    const state: LadderState = { index: 1, phase: 'idle', x: 3 }

    expect(stepLadder(ladder, state, altitude(3))).toBe(state)
    expect(stepLadder(ladder, state, altitude(Number.NaN))).toBe(state)
    expect(stepLadder(ladder, state, altitude(Number.POSITIVE_INFINITY))).toBe(state)
  })

  it('commits a rung change and goes pending', () => {
    const next = stepLadder(ladder, INITIAL_LADDER_STATE, altitude(3))

    expect(next.index).toBe(1)
    expect(next.phase).toBe('pending')
    expect(next.x).toBe(3)
  })

  it('leaves an unchanged rung idle, recording the new altitude', () => {
    const next = stepLadder(ladder, INITIAL_LADDER_STATE, altitude(1.5))

    expect(next.index).toBe(0)
    expect(next.phase).toBe('idle')
    expect(next.x).toBe(1.5)
  })

  it('swallows every altitude while pending, recording only the latest', () => {
    const pending: LadderState = { index: 1, phase: 'pending', x: 3 }
    const next = stepLadder(ladder, pending, altitude(40))

    expect(next.index).toBe(1)
    expect(next.phase).toBe('pending')
    expect(next.x).toBe(40)
  })

  it('settles by evaluating the altitude the camera came to rest at', () => {
    const pending: LadderState = { index: 1, phase: 'pending', x: 40 }
    const settled = stepLadder(ladder, pending, SETTLED)

    expect(settled.index).toBe(2)
    expect(settled.phase).toBe('pending')
    // A settle that finds nothing to change just clears the phase.
    const again = stepLadder(ladder, settled, SETTLED)
    expect(again.index).toBe(2)
    expect(again.phase).toBe('idle')
  })

  it('resets to the base rung at the fit, or to a rung the caller names', () => {
    const state: LadderState = { index: 2, phase: 'pending', x: 40 }

    expect(stepLadder(ladder, state, { type: 'reset' })).toEqual({ index: 0, phase: 'idle', x: 1 })
    expect(stepLadder(ladder, state, { type: 'reset', index: 1 })).toEqual({ index: 1, phase: 'idle', x: 1 })
  })

  it('coalesces a wheel storm into ONE rung change, then at most one more on the settle', () => {
    const xs = [1, 2, 3, 4, 5, 6].map(n => WHEEL_NOTCH ** n)
    const storm = run(INITIAL_LADDER_STATE, xs)

    expect(storm.changes).toBe(1)
    expect(storm.state.phase).toBe('pending')
    expect(storm.state.x).toBeCloseTo(WHEEL_NOTCH ** 6, 10)

    const settled = stepLadder(ladder, storm.state, SETTLED)
    expect(settled.index).toBe(2)              // the rung the FINAL altitude belongs to
    expect(ladder.levels[settled.index]).toBe(LEAF_LEVEL)

    const again = stepLadder(ladder, settled, SETTLED)
    expect(again.index).toBe(settled.index)
    expect(again.phase).toBe('idle')
  })

  it('is symmetric on the way back out', () => {
    const deep: LadderState = { index: 2, phase: 'idle', x: WHEEL_NOTCH ** 6 }
    const xs = [5, 4, 3, 2, 1, 0].map(n => WHEEL_NOTCH ** n)
    const storm = run(deep, xs)

    expect(storm.changes).toBe(1)
    expect(storm.state.phase).toBe('pending')

    const settled = stepLadder(ladder, storm.state, SETTLED)
    expect(settled.index).toBe(0)
    expect(ladder.levels[settled.index]).toBe(1)

    const again = stepLadder(ladder, settled, SETTLED)
    expect(again.index).toBe(0)
    expect(again.phase).toBe('idle')
  })

  it('crosses two rungs in a single change when one altitude reading jumps that far', () => {
    const jumped = stepLadder(ladder, INITIAL_LADDER_STATE, altitude(40))

    expect(jumped.index).toBe(2)
    expect(jumped.phase).toBe('pending')
    expect(stepLadder(ladder, jumped, SETTLED).index).toBe(2)
  })
})
