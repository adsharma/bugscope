import { describe, it, expect } from 'vitest'
import {
  CAMERA_ANIMATE_DEFAULTS,
  cameraEasings,
  createCameraTween,
  cubicOut,
  linear,
  quadraticInOut,
  quadraticOut,
  resolveCameraEasing,
} from './cameraTween.ts'

const HOME = { x: 0.5, y: 0.5, ratio: 1, angle: 0 }

describe('createCameraTween', () => {
  it('interpolates every targeted key at a known coefficient', () => {
    const tween = createCameraTween(HOME, { x: 1.5, y: -0.5, ratio: 3, angle: 2 })
    expect(tween.step(0)).toEqual(HOME)
    expect(tween.step(0.5)).toEqual({ x: 1, y: 0, ratio: 2, angle: 1 })
  })

  it('lands on the target VERBATIM at coefficient 1 (fork parity: setState(validState))', () => {
    // 0.1 + (0.3 - 0.1) * 1 is not bit-exact 0.3; the final step must not compute.
    const tween = createCameraTween({ ...HOME, x: 0.1 }, { x: 0.3 })
    expect(tween.step(1).x).toBe(0.3)
    expect(tween.step(1.5).x).toBe(0.3)
  })

  it('a partial target moves only the keys it names', () => {
    const tween = createCameraTween({ x: 0.5, y: 0.25, ratio: 4, angle: 0 }, { ratio: 1 })
    const mid = tween.step(0.5)
    expect(mid).toEqual({ ratio: 2.5 })
    expect('x' in mid).toBe(false)
    expect('y' in mid).toBe(false)
  })

  it('reuses one state object across steps (zero allocation per tick)', () => {
    const tween = createCameraTween(HOME, { ratio: 2 })
    const first = tween.step(0.25)
    const second = tween.step(0.75)
    expect(second).toBe(first)
    expect(first.ratio).toBe(1.75)
  })

  it('an empty target animates nothing and steps to an empty partial', () => {
    const tween = createCameraTween(HOME, {})
    expect(tween.step(0.5)).toEqual({})
    expect(tween.step(1)).toEqual({})
  })
})

describe('the fork easing table', () => {
  it('matches the fork curves at known points', () => {
    expect(linear(0.3)).toBe(0.3)
    expect(quadraticOut(0.5)).toBe(0.75) // k * (2 - k)
    expect(quadraticInOut(0.25)).toBe(0.125) // 0.5 * (2k)^2 below the midpoint
    expect(quadraticInOut(0.75)).toBe(0.875)
    expect(cubicOut(0.5)).toBe(0.875) // (k-1)^3 + 1
    for (const name of Object.keys(cameraEasings)) {
      expect(cameraEasings[name](0)).toBe(0)
      expect(cameraEasings[name](1)).toBe(1)
    }
  })
})

describe('resolveCameraEasing', () => {
  it('passes a function through, resolves names, and defaults to the fork default', () => {
    const custom = (t: number) => t * t
    expect(resolveCameraEasing(custom)).toBe(custom)
    expect(resolveCameraEasing('quadraticOut')).toBe(quadraticOut)
    expect(resolveCameraEasing(undefined)).toBe(quadraticInOut)
    expect(CAMERA_ANIMATE_DEFAULTS.easing).toBe('quadraticInOut')
    expect(CAMERA_ANIMATE_DEFAULTS.duration).toBe(150)
  })

  it('falls back to the default for an unknown name (divergence: the fork would throw)', () => {
    expect(resolveCameraEasing('bounceOutOfNowhere')).toBe(quadraticInOut)
  })
})
