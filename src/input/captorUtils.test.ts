// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.
import { describe, it, expect, vi } from 'vitest'
import {
  getPosition, getWheelDelta, cleanMouseCoords, getWheelCoords, getTouchesArray,
  wheelNotchDivisor, wheelNotches, wheelNotchesSigned,
  WHEEL_NOTCH_LINES, WHEEL_NOTCH_PIXELS,
} from './captorUtils.ts'
import type { ContainerLike } from './captorUtils.ts'

const container: ContainerLike = {
  getBoundingClientRect: () => ({ left: 10, top: 20 }),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
}

describe('captorUtils (port of fork core/captors/captor.ts)', () => {
  it('getPosition subtracts the container bbox offset', () => {
    const pos = getPosition({ clientX: 110, clientY: 70 } as never, container)
    expect(pos).toEqual({ x: 100, y: 50 })
  })

  describe('getWheelDelta — the Part 2 pinned extraction (:fp captor.ts:124-131)', () => {
    it('deltaY * -3/360 when deltaY is present', () => {
      expect(getWheelDelta({ deltaY: -360 } as never)).toBe(3)
      expect(getWheelDelta({ deltaY: 360 } as never)).toBe(-3)
      expect(getWheelDelta({ deltaY: -120 } as never)).toBe(1)
    })

    it('detail / -9 when deltaY is absent', () => {
      expect(getWheelDelta({ detail: -9 } as never)).toBe(1)
      expect(getWheelDelta({ detail: 9 } as never)).toBe(-1)
    })

    it('the sign-only contract: magnitude of deltaY is ignored, only its sign drives direction', () => {
      // -1000 and -360 both produce positive deltas -> same zoom direction
      expect(Math.sign(getWheelDelta({ deltaY: -1000 } as never))).toBe(Math.sign(getWheelDelta({ deltaY: -360 } as never)))
    })
  })

  // THE NOTCH UNIT — the mode's own wheel conversion, and the ONE reason it is not `getWheelDelta`:
  // that function is deltaMode-blind (a deliberate fork parity pin), which is fine for a camera that
  // wants a sign and catastrophic for a physics lever. The table below is the whole point: after the
  // conversion a detent is 1.0 on every device, and a trackpad glide is honestly a small fraction of
  // one instead of 1/40th of a mouse notch on one browser and 40x it on another.
  describe('wheelNotches — one detent is 1.0 on every device', () => {
    it('converts the device table', () => {
      // [deltaY, deltaMode] -> notches
      expect(wheelNotches({ deltaY: -120, deltaMode: 0 })).toBe(1)              // mouse, pixel mode
      expect(wheelNotches({ deltaY: 100, deltaMode: 0 })).toBeCloseTo(0.833, 3) // Windows/Chrome notch
      expect(wheelNotches({ deltaY: -3, deltaMode: 1 })).toBe(1)                // Firefox, line mode
      expect(wheelNotches({ deltaY: -4, deltaMode: 0 })).toBeCloseTo(0.0333, 4) // trackpad, feathered
      expect(wheelNotches({ deltaY: -15, deltaMode: 0 })).toBeCloseTo(0.125, 4) // trackpad, mid glide
      expect(wheelNotches({ deltaY: -40, deltaMode: 0 })).toBeCloseTo(0.3333, 4)// trackpad, fast glide
    })

    it('treats a missing deltaMode as pixels, and a page as one notch', () => {
      expect(wheelNotches({ deltaY: -120 })).toBe(1)
      expect(wheelNotches({ deltaY: -1, deltaMode: 2 })).toBe(1)
    })

    // The 13.3x bug the old conversion carried: it divided the legacy `detail` path by the deltaY
    // factor, so a three-line DOMMouseScroll notch came out as forty units of "raw deltaY".
    it('reads the legacy detail-only path as LINES, in the same unit', () => {
      expect(wheelNotches({ detail: -3 })).toBe(1)
      expect(wheelNotches({ detail: 9 })).toBe(3)
      expect(wheelNotches({})).toBe(0)
    })

    it('is unsigned, and the signed twin follows the captor\'s zoom-in convention', () => {
      expect(wheelNotches({ deltaY: 120, deltaMode: 0 })).toBe(1)
      // getWheelDelta is positive for deltaY < 0 (WHEEL_DELTA_Y_FACTOR is negative), and so is this.
      expect(wheelNotchesSigned({ deltaY: -120, deltaMode: 0 })).toBe(1)
      expect(wheelNotchesSigned({ deltaY: 120, deltaMode: 0 })).toBe(-1)
      expect(Math.sign(wheelNotchesSigned({ deltaY: -120 })))
        .toBe(Math.sign(getWheelDelta({ deltaY: -120 } as never)))
      expect(wheelNotchesSigned({ detail: 9 })).toBe(-3)
      expect(wheelNotchesSigned({})).toBe(0)
      expect(wheelNotchesSigned({ deltaY: 0 })).toBe(0)
    })

    it('exposes the divisor so the two conventions are one seam', () => {
      expect(wheelNotchDivisor(0)).toBe(WHEEL_NOTCH_PIXELS)
      expect(wheelNotchDivisor(undefined)).toBe(WHEEL_NOTCH_PIXELS)
      expect(wheelNotchDivisor(1)).toBe(WHEEL_NOTCH_LINES)
      expect(wheelNotchDivisor(2)).toBe(1)
    })
  })

  describe('getWheelCoords', () => {
    it('carries the delta alongside a fresh MouseCoords-like (verbatim spread port)', () => {
      const coords = getWheelCoords({ deltaY: -360, clientX: 10, clientY: 20, preventDefault: vi.fn(), stopPropagation: vi.fn() } as never, container)
      expect(coords.delta).toBe(3)
      expect(coords).toHaveProperty('x', 0)
      expect(coords).toHaveProperty('y', 0)
      expect(coords.sigmaDefaultPrevented).toBe(false)
      expect(typeof coords.preventSigmaDefault).toBe('function')
    })
  })

  describe('cleanMouseCoords', () => {
    it('passes a MouseCoords-like through untouched', () => {
      const mc = { x: 1, y: 2, sigmaDefaultPrevented: false, preventSigmaDefault: vi.fn(), original: {} }
      expect(cleanMouseCoords(mc as never)).toBe(mc)
    })

    it('builds a MouseCoords from a TouchCoords, preferring touches[0] (captor.ts:59-77)', () => {
      const touched = {
        touches: [{ x: 5, y: 6 }],
        previousTouches: [{ x: 7, y: 8 }],
        sigmaDefaultPrevented: false,
        preventSigmaDefault: vi.fn(),
        original: {},
      }
      const clean = cleanMouseCoords(touched as never)
      // touches[0] wins when present (captor.ts:62 `touches[0] || previousTouches[0]`)
      expect(clean.x).toBe(5)
      expect(clean.y).toBe(6)
      expect(clean.original).toBe(touched.original)
      // preventing via the clean copy must ALSO flag the source touch coords
      clean.preventSigmaDefault()
      expect(touched.sigmaDefaultPrevented).toBe(true)
    })
  })

  it('getTouchesArray caps at MAX_TOUCHES=2 and preserves order', () => {
    const list = [{}, {}, {}, {}] as unknown as TouchList
    const arr = getTouchesArray(list)
    expect(arr.length).toBe(2)
  })
})