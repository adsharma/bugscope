// Characterization tests for the zoom ladder: the band geometry on the wheel-notch lattice, the
// log-hermite crossfade progress, and the resolver that maps a camera altitude to a ZoomView
// (plateau or band). Pure module — no React, no sigma, no graph types.

import { describe, it, expect } from 'vitest'
import {
  INITIAL_ZOOM_VIEW,
  LADDER_FADE,
  LADDER_FADE_SHARE,
  LADDER_FIRST_NOTCH,
  LADDER_LAST_NOTCH,
  LEAF_LEVEL,
  WHEEL_NOTCH,
  altitudeFromCameraRatio,
  bandProgress,
  buildZoomLadder,
  resolveZoomView,
  sameZoomView,
  zoomViewRungKey,
} from './zoomLadder.ts'
import type { ZoomLadder, ZoomView } from './zoomLadder.ts'

/** The ladder the clustered fixture produces: two cluster levels plus the leaf -> two bands. */
function fixtureLadder(): ZoomLadder {
  return buildZoomLadder([0, 1])
}

/**
 * The PARITY FLAG: LADDER_FADE = 1 collapses every band to a zero-width step and the ladder
 * degenerates to the old discrete behaviour. The blocks below that characterize the TWO-NOTCH
 * geometry (band placement, the hermite quarter points, mid-band resolution) only describe the
 * ladder off the flag, so they run only there; everything about plateaus, dormancy and the
 * degenerate step itself runs under both settings — which is what makes `LADDER_FADE = 1` plus a
 * full green gate the parity proof.
 */
const TWO_NOTCH_FADE = LADDER_FADE === WHEEL_NOTCH * WHEEL_NOTCH

const BASE: ZoomView = { kind: 'plateau', level: null }
const bandView = (ladder: ZoomLadder, index: number): ZoomView => ({ kind: 'band', ...ladder.bands[index] })

/** Sigma's `minCameraRatio: 0.03` — the deepest altitude the camera can ever reach. */
const MAX_ALTITUDE = 1 / 0.03

describe('buildZoomLadder — band geometry', () => {
  it('orders levels coarsest first with the leaf last, and connects adjacent pairs', () => {
    const ladder = fixtureLadder()

    expect(ladder.levels).toEqual([1, 0, LEAF_LEVEL])
    expect(ladder.bands.map(band => [band.from, band.to])).toEqual([[1, 0], [0, LEAF_LEVEL]])
  })

  it.runIf(TWO_NOTCH_FADE)('spans two notches per band (the fade is the notch squared)', () => {
    expect(LADDER_FADE).toBeCloseTo(WHEEL_NOTCH * WHEEL_NOTCH, 12)
  })

  it.runIf(TWO_NOTCH_FADE)('places the fixture bands where the notch arithmetic says', () => {
    const ladder = fixtureLadder()

    // enter_0 = sqrt(1.7/2.89)·1.7^1, enter_1 = sqrt(1.7/2.89)·1.7^4 — one notch in, then four —
    // and each top is one fade (two notches) above its enter.
    expect(ladder.bands[0].enter).toBeCloseTo(1.304, 3)
    expect(ladder.bands[0].top).toBeCloseTo(3.768, 3)
    expect(ladder.bands[1].enter).toBeCloseTo(6.406, 3)
    expect(ladder.bands[1].top).toBeCloseTo(18.513, 3)
  })

  it.runIf(TWO_NOTCH_FADE)('leaves exactly one notch of plateau between the fixture bands', () => {
    const ladder = fixtureLadder()
    expect(ladder.bands[1].enter / ladder.bands[0].top).toBeCloseTo(WHEEL_NOTCH, 10)
  })

  it('pins the first and last bands to their notch counts however many levels there are', () => {
    const four = buildZoomLadder([0, 1, 2, 3])
    const six = buildZoomLadder([0, 1, 2, 3, 4, 5])
    const anchor = Math.sqrt(WHEEL_NOTCH / LADDER_FADE)

    expect(four.levels).toEqual([3, 2, 1, 0, LEAF_LEVEL])
    expect(six.levels).toEqual([5, 4, 3, 2, 1, 0, LEAF_LEVEL])
    for (const ladder of [four, six]) {
      const enters = ladder.bands.map(band => band.enter)
      expect(enters[0]).toBeCloseTo(anchor * WHEEL_NOTCH ** LADDER_FIRST_NOTCH, 10)
      expect(enters[enters.length - 1]).toBeCloseTo(anchor * WHEEL_NOTCH ** LADDER_LAST_NOTCH, 10)
    }
  })

  it('derives the band geometry from a custom reactive notch (fade = notch², anchor = sqrt(1/notch))', () => {
    const ladder = buildZoomLadder([0, 1], { notch: 2 })
    const fade = 2 * 2
    const anchor = Math.sqrt(2 / fade) // sqrt(1/notch)
    expect(ladder.levels).toEqual([1, 0, LEAF_LEVEL])
    expect(ladder.bands[0].enter).toBeCloseTo(anchor * 2 ** LADDER_FIRST_NOTCH, 10)
    expect(ladder.bands[0].top).toBeCloseTo(ladder.bands[0].enter * fade, 10)
    // and it differs from the default-notch ladder — the live ladder really is reactive to it.
    expect(ladder.bands[0].enter).not.toBeCloseTo(buildZoomLadder([0, 1]).bands[0].enter, 5)
  })

  it('narrows the fade to spacing^share once the bands crowd tighter than the fade itself', () => {
    // Band counts 2..6: exponentStep = 3/(bands-1), so spacing = 1.7^(3/(bands-1)). At two bands
    // the cap still wins (1.7^2.25 > 2.89); from three on, the clamp binds.
    for (let bandCount = 2; bandCount <= 6; bandCount++) {
      const ladder = buildZoomLadder(Array.from({ length: bandCount }, (_, i) => i))
      expect(ladder.bands).toHaveLength(bandCount)
      const spacing = WHEEL_NOTCH ** ((LADDER_LAST_NOTCH - LADDER_FIRST_NOTCH) / (bandCount - 1))
      const expectedFade = Math.min(LADDER_FADE, spacing ** LADDER_FADE_SHARE)
      const fade = ladder.bands[0].top / ladder.bands[0].enter
      expect(fade).toBeCloseTo(expectedFade, 10)
      if (bandCount === 2) expect(fade).toBeCloseTo(LADDER_FADE, 10)
      else if (TWO_NOTCH_FADE) expect(fade).toBeLessThan(LADDER_FADE)
    }
  })

  it('dedupes and sorts its input descending', () => {
    expect(buildZoomLadder([1, 0, 1, 2, 0]).levels).toEqual([2, 1, 0, LEAF_LEVEL])
  })

  it('drops the leaf rung when asked, leaving a single band at the first notch', () => {
    const ladder = buildZoomLadder([0, 1], { includeLeaf: false })

    expect(ladder.levels).toEqual([1, 0])
    expect(ladder.bands).toHaveLength(1)
    expect(ladder.bands[0].enter)
      .toBeCloseTo(Math.sqrt(WHEEL_NOTCH / LADDER_FADE) * WHEEL_NOTCH ** LADDER_FIRST_NOTCH, 10)
    expect(ladder.bands[0].top / ladder.bands[0].enter).toBeCloseTo(LADDER_FADE, 10)
  })

  it('is dormant with fewer than two rungs: no bands at all', () => {
    expect(buildZoomLadder([]).bands).toEqual([])
    expect(buildZoomLadder([]).levels).toEqual([LEAF_LEVEL])
    expect(buildZoomLadder([0], { includeLeaf: false }).bands).toEqual([])
    expect(buildZoomLadder([], { includeLeaf: false })).toEqual({ levels: [], bands: [] })
  })

  it('holds its invariants for 1 through 6 cluster levels', () => {
    for (let count = 1; count <= 6; count++) {
      const ladder = buildZoomLadder(Array.from({ length: count }, (_, i) => i))
      expect(ladder.levels).toHaveLength(count + 1)
      expect(ladder.bands).toHaveLength(count)

      for (let i = 0; i < ladder.bands.length; i++) {
        const band = ladder.bands[i]
        // every band strictly above the fit, top never below enter (equal only under parity)…
        expect(band.enter).toBeGreaterThan(1)
        expect(band.top).toBeGreaterThanOrEqual(band.enter)
        if (TWO_NOTCH_FADE) expect(band.top).toBeGreaterThan(band.enter)
        // …never overlapping the next band's enter (a plateau always separates two bands)…
        if (i + 1 < ladder.bands.length) expect(band.top).toBeLessThanOrEqual(ladder.bands[i + 1].enter)
      }
      // …and the whole ladder reachable inside sigma's camera limits.
      expect(ladder.bands[ladder.bands.length - 1].top).toBeLessThan(MAX_ALTITUDE)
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

describe('bandProgress', () => {
  const band = fixtureLadder().bands[0]

  it.runIf(TWO_NOTCH_FADE)('is 0 at the enter edge and 1 at the top edge, clamped beyond both', () => {
    expect(bandProgress(band.enter, band.top, band.enter)).toBe(0)
    expect(bandProgress(band.enter, band.top, band.top)).toBe(1)
    expect(bandProgress(band.enter, band.top, band.enter / 2)).toBe(0)
    expect(bandProgress(band.enter, band.top, band.top * 2)).toBe(1)
  })

  it.runIf(TWO_NOTCH_FADE)('rests the two interior notches at the log-symmetric hermite quarter points', () => {
    // The band spans [anchor·1.7, anchor·1.7·1.7²]; the notches 1.7¹ and 1.7² sit at log
    // fractions 1/4 and 3/4, and hermite(1/4) = 0.15625, hermite(3/4) = 0.84375.
    expect(bandProgress(band.enter, band.top, WHEEL_NOTCH ** 1)).toBeCloseTo(0.156, 3)
    expect(bandProgress(band.enter, band.top, WHEEL_NOTCH ** 2)).toBeCloseTo(0.844, 3)
    expect(
      bandProgress(band.enter, band.top, WHEEL_NOTCH ** 1)
      + bandProgress(band.enter, band.top, WHEEL_NOTCH ** 2),
    ).toBeCloseTo(1, 10)
  })

  it.runIf(TWO_NOTCH_FADE)('crosses 0.5 exactly at the geometric middle of the band', () => {
    expect(bandProgress(band.enter, band.top, Math.sqrt(band.enter * band.top))).toBeCloseTo(0.5, 10)
  })

  it.runIf(TWO_NOTCH_FADE)('is monotonic in x across the band', () => {
    let last = -1
    for (let step = 0; step <= 50; step++) {
      const x = band.enter * (band.top / band.enter) ** (step / 50)
      const p = bandProgress(band.enter, band.top, x)
      expect(p).toBeGreaterThanOrEqual(last)
      last = p
    }
  })

  it('degenerates to a hard step when the band has no width (the LADDER_FADE = 1 parity case)', () => {
    expect(bandProgress(2, 2, 1.999)).toBe(0)
    expect(bandProgress(2, 2, 2)).toBe(1)
    expect(bandProgress(2, 2, 40)).toBe(1)
  })

  it('reads anything the camera could not be at as the coarse side', () => {
    expect(bandProgress(band.enter, band.top, Number.NaN)).toBe(0)
    expect(bandProgress(band.enter, band.top, 0)).toBe(0)
    expect(bandProgress(band.enter, band.top, -3)).toBe(0)
    expect(bandProgress(band.enter, band.top, Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('zoomViewRungKey and sameZoomView', () => {
  it('keys the base plateau as null so the ladder-off picture key is unchanged', () => {
    expect(zoomViewRungKey(INITIAL_ZOOM_VIEW)).toBeNull()
    expect(zoomViewRungKey({ kind: 'plateau', level: 0 })).toBe('L0')
    expect(zoomViewRungKey({ kind: 'plateau', level: LEAF_LEVEL })).toBe('L-1')
    expect(zoomViewRungKey({ kind: 'band', from: 1, to: 0, enter: 1.3, top: 3.8 })).toBe('B1:0')
    expect(zoomViewRungKey({ kind: 'band', from: 0, to: -1, enter: 6.4, top: 18.5 })).toBe('B0:-1')
  })

  it('compares plateaus by level and bands by all four fields', () => {
    expect(sameZoomView(BASE, { kind: 'plateau', level: null })).toBe(true)
    expect(sameZoomView(BASE, { kind: 'plateau', level: 0 })).toBe(false)
    const band: ZoomView = { kind: 'band', from: 1, to: 0, enter: 1.3, top: 3.8 }
    expect(sameZoomView(band, { ...band })).toBe(true)
    expect(sameZoomView(band, { ...band, top: 3.9 })).toBe(false)
    expect(sameZoomView(band, BASE)).toBe(false)
  })
})

describe('resolveZoomView', () => {
  const ladder = fixtureLadder()
  const [band0, band1] = ladder.bands
  const mid = (band: { enter: number; top: number }) => Math.sqrt(band.enter * band.top)

  it.runIf(TWO_NOTCH_FADE)('mounts a band on ANY reading strictly inside it — animating readings included', () => {
    const animating = resolveZoomView(ladder, mid(band0), BASE, false)
    expect(animating).toEqual(bandView(ladder, 0))
    const resting = resolveZoomView(ladder, mid(band0), BASE, true)
    expect(resting).toEqual(bandView(ladder, 0))
  })

  it('returns the CURRENT object when the reading resolves to the view already up', () => {
    expect(resolveZoomView(ladder, 1, BASE, true)).toBe(BASE)
    if (!TWO_NOTCH_FADE) return
    const current = resolveZoomView(ladder, mid(band0), BASE, false)
    expect(resolveZoomView(ladder, mid(band0) * 1.01, current, false)).toBe(current)
  })

  it.runIf(TWO_NOTCH_FADE)('demotes a band to a plateau ONLY on a resting reading', () => {
    const band = bandView(ladder, 0)
    // Past the top mid-animation: hold the band (the wheel animation is still scrubbing it).
    expect(resolveZoomView(ladder, band0.top * 1.1, band, false)).toBe(band)
    expect(resolveZoomView(ladder, 1, band, false)).toBe(band)
    // The same readings at rest commit the plateau on the side the camera stopped on.
    expect(resolveZoomView(ladder, band0.top * 1.1, band, true)).toEqual({ kind: 'plateau', level: 0 })
    expect(resolveZoomView(ladder, 1, band, true)).toEqual({ kind: 'plateau', level: null })
  })

  it.runIf(TWO_NOTCH_FADE)('switches band -> different band immediately, even mid-animation', () => {
    const band = bandView(ladder, 0)
    expect(resolveZoomView(ladder, mid(band1), band, false)).toEqual(bandView(ladder, 1))
  })

  it.runIf(TWO_NOTCH_FADE)('resolves exact-edge readings to plateaus, on the matching side', () => {
    expect(resolveZoomView(ladder, band0.enter, BASE, true)).toEqual({ kind: 'plateau', level: null })
    expect(resolveZoomView(ladder, band0.top, BASE, true)).toEqual({ kind: 'plateau', level: 0 })
    expect(resolveZoomView(ladder, band1.enter, BASE, true)).toEqual({ kind: 'plateau', level: 0 })
    expect(resolveZoomView(ladder, band1.top, BASE, true)).toEqual({ kind: 'plateau', level: LEAF_LEVEL })
  })

  it('maps plateau index 0 to level null (the base rung stays a drill-builder no-op)', () => {
    expect(resolveZoomView(ladder, 1, BASE, true)).toEqual({ kind: 'plateau', level: null })
    expect(resolveZoomView(ladder, band0.enter * 0.99, { kind: 'plateau', level: 0 }, true))
      .toEqual({ kind: 'plateau', level: null })
  })

  it('jumps as many plateaus as a resting reading demands, in one answer', () => {
    expect(resolveZoomView(ladder, 40, BASE, true)).toEqual({ kind: 'plateau', level: LEAF_LEVEL })
    expect(resolveZoomView(ladder, 1, { kind: 'plateau', level: LEAF_LEVEL }, true)).toEqual(BASE)
  })

  it('is dormant with a single rung: the base plateau, whatever the altitude does', () => {
    const single = buildZoomLadder([0], { includeLeaf: false })
    expect(resolveZoomView(single, 40, BASE, true)).toBe(BASE)
    expect(resolveZoomView(single, 40, { kind: 'plateau', level: 0 }, false))
      .toEqual({ kind: 'plateau', level: null })
  })

  it('never mounts a band when the fade is 1 (parity: enter === top means only plateaus publish)', () => {
    const step: ZoomLadder = {
      levels: [1, 0],
      bands: [{ from: 1, to: 0, enter: 2, top: 2 }],
    }
    for (const x of [1, 1.99, 2, 2.01, 40]) {
      const view = resolveZoomView(step, x, BASE, true)
      expect(view.kind).toBe('plateau')
    }
    expect(resolveZoomView(step, 1.99, BASE, true)).toEqual({ kind: 'plateau', level: null })
    expect(resolveZoomView(step, 2, BASE, true)).toEqual({ kind: 'plateau', level: 0 })
    expect(resolveZoomView(step, 40, BASE, true)).toEqual({ kind: 'plateau', level: 0 })
  })
})
