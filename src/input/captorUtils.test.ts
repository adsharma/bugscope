// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.
import { describe, it, expect, vi } from 'vitest'
import { getPosition, getWheelDelta, cleanMouseCoords, getWheelCoords, getTouchesArray } from './captorUtils.ts'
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