import { describe, it, expect } from 'vitest'
import {
  INCREMENTAL_ALPHA_MAX,
  INCREMENTAL_ALPHA_MIN,
  classifySwap,
  swapPolicy,
} from './swapClass.ts'
import type { PictureKey } from './swapClass.ts'

const key = (over: Partial<PictureKey> = {}): PictureKey => ({
  world: 1, expansion: 0, path: '', rung: null, ...over,
})

describe('classifySwap', () => {
  it('is fresh with no previous picture at all (the first graph of a mount)', () => {
    expect(classifySwap(null, key())).toBe('fresh')
  })

  it('is fresh whenever the world changed, whatever else moved with it', () => {
    expect(classifySwap(key(), key({ world: 2 }))).toBe('fresh')
    // A new load resets the path and the rung too; the world still decides.
    expect(classifySwap(key({ path: '1:0', rung: 1 }), key({ world: 2 }))).toBe('fresh')
  })

  it('is incremental for an expansion, even though it rewrites the path', () => {
    expect(classifySwap(key(), key({ expansion: 1 }))).toBe('incremental')
    expect(classifySwap(key({ path: '1:0' }), key({ expansion: 1, path: '' }))).toBe('incremental')
  })

  it('is a drill when only the path moved', () => {
    expect(classifySwap(key(), key({ path: '1:0' }))).toBe('drill')
    expect(classifySwap(key({ path: '1:0/0:2' }), key({ path: '1:0' }))).toBe('drill')
  })

  it('is a morph when only the rung moved', () => {
    expect(classifySwap(key(), key({ rung: 0 }))).toBe('morph')
    expect(classifySwap(key({ rung: 1 }), key({ rung: null }))).toBe('morph')
  })

  it('takes the path over the rung when both moved', () => {
    // Entering a drill turns the ladder off, so both change at once — and it is a drill, which is
    // the kind that keeps the camera fit.
    expect(classifySwap(key({ rung: 1 }), key({ path: '1:0', rung: null }))).toBe('drill')
  })

  it('is incremental for two identical keys (an in-place edit of the same node set)', () => {
    // LLM cluster naming: setGraphData with the same nodes and new labels. Nothing in the picture
    // identity moves, which is exactly what makes it recognisable.
    expect(classifySwap(key({ path: '1:0', rung: 2 }), key({ path: '1:0', rung: 2 }))).toBe('incremental')
  })
})

describe('swapPolicy', () => {
  it('starts a fresh picture cold, at full energy, with a hard frame and a fit', () => {
    expect(swapPolicy('fresh', 0)).toEqual({ warmSeed: false, alpha: 1, preserveFrame: false, armFit: true })
  })

  it('warm-starts a drill and keeps the fit (the user asked to be taken there)', () => {
    expect(swapPolicy('drill', 0)).toEqual({ warmSeed: true, alpha: 0.3, preserveFrame: true, armFit: true })
  })

  it('warm-starts a morph and DISARMS the fit (the camera is the input to the swap)', () => {
    expect(swapPolicy('morph', 0)).toEqual({ warmSeed: true, alpha: 0.3, preserveFrame: true, armFit: false })
  })

  it('preserves the frame on every non-fresh kind', () => {
    for (const kind of ['drill', 'morph', 'incremental'] as const) {
      expect(swapPolicy(kind, 0.5).preserveFrame).toBe(true)
    }
  })

  it('scales incremental energy with how much of the picture is newborn', () => {
    expect(swapPolicy('incremental', 0).alpha).toBeCloseTo(INCREMENTAL_ALPHA_MIN, 10)
    expect(swapPolicy('incremental', 0.15).alpha).toBeCloseTo(0.25, 10)
    expect(swapPolicy('incremental', 1).alpha).toBe(INCREMENTAL_ALPHA_MAX)
  })

  it('clamps both ends, so no swap is ever motionless or ever a reshuffle', () => {
    expect(swapPolicy('incremental', -5).alpha).toBe(INCREMENTAL_ALPHA_MIN)
    expect(swapPolicy('incremental', 99).alpha).toBe(INCREMENTAL_ALPHA_MAX)
  })

  it('never asks a warm start for full energy, and never asks a cold one for less', () => {
    expect(swapPolicy('fresh', 1).alpha).toBe(1)
    for (const kind of ['drill', 'morph', 'incremental'] as const) {
      expect(swapPolicy(kind, 1).alpha).toBeLessThan(1)
      expect(swapPolicy(kind, 1).warmSeed).toBe(true)
    }
  })
})
