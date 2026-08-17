import { describe, it, expect } from 'vitest'
import {
  INCREMENTAL_ALPHA_MAX,
  INCREMENTAL_ALPHA_MIN,
  MORPH_BIRTH_ALPHA,
  MORPH_SURVIVOR_ALPHA,
  classifySwap,
  regimeDirection,
  swapPolicy,
} from './swapClass.ts'
import type { PictureKey } from './swapClass.ts'

const key = (over: Partial<PictureKey> = {}): PictureKey => ({
  world: 1, expansion: 0, path: '', rung: null, regime: 'ladder', disclosure: 0, ...over,
})

describe('classifySwap', () => {
  it('is fresh with no previous picture at all (the first graph of a mount)', () => {
    expect(classifySwap(null, key())).toBe('fresh')
  })

  it('is fresh whenever the world changed, whatever else moved with it', () => {
    expect(classifySwap(key(), key({ world: 2 }))).toBe('fresh')
    // A new load resets the path and the rung too; the world still decides.
    expect(classifySwap(key({ path: '1:0', rung: 'L1' }), key({ world: 2 }))).toBe('fresh')
  })

  it('is incremental for an expansion, even though it rewrites the path', () => {
    expect(classifySwap(key(), key({ expansion: 1 }))).toBe('incremental')
    expect(classifySwap(key({ path: '1:0' }), key({ expansion: 1, path: '' }))).toBe('incremental')
  })

  it('is incremental for an antigravity spawn, and does NOT outrank an expansion', () => {
    // A spawn adds a ring of children to the picture the user is looking at: warm seed, no re-fit.
    expect(classifySwap(key(), key({ disclosure: 1 }))).toBe('incremental')
    // Ranked below the expansion counter (both answer 'incremental', so this pins the ORDER by
    // showing a spawn cannot turn a path move into a drill).
    expect(classifySwap(key(), key({ disclosure: 1, path: '1:0' }))).toBe('incremental')
    expect(classifySwap(key(), key({ disclosure: 1, rung: 'L1' }))).toBe('incremental')
    // …and a new world still decides over it.
    expect(classifySwap(key(), key({ world: 2, disclosure: 1 }))).toBe('fresh')
  })

  it('is a drill when only the path moved', () => {
    expect(classifySwap(key(), key({ path: '1:0' }))).toBe('drill')
    expect(classifySwap(key({ path: '1:0/0:2' }), key({ path: '1:0' }))).toBe('drill')
  })

  it('is a morph when only the rung moved, whichever shapes the rung strings take', () => {
    expect(classifySwap(key(), key({ rung: 'L0' }))).toBe('morph')
    expect(classifySwap(key({ rung: 'L1' }), key({ rung: null }))).toBe('morph')
    // Plateau <-> band and band <-> band crossings are rung moves like any other.
    expect(classifySwap(key({ rung: 'L1' }), key({ rung: 'B1:0' }))).toBe('morph')
    expect(classifySwap(key({ rung: 'B1:0' }), key({ rung: 'L0' }))).toBe('morph')
    expect(classifySwap(key({ rung: 'B1:0' }), key({ rung: 'B0:-1' }))).toBe('morph')
    expect(classifySwap(key({ rung: null }), key({ rung: 'B1:0' }))).toBe('morph')
  })

  it('takes the path over the rung when both moved', () => {
    // Entering a drill turns the ladder off, so both change at once — and it is a drill, which is
    // the kind that keeps the camera fit.
    expect(classifySwap(key({ rung: 'L1' }), key({ path: '1:0', rung: null }))).toBe('drill')
    expect(classifySwap(key({ rung: 'B1:0' }), key({ path: '1:0', rung: null }))).toBe('drill')
  })

  it('is a REGIME flip in both directions — the mechanism drawing the picture changed', () => {
    expect(classifySwap(key(), key({ regime: 'antigravity' }))).toBe('regime')
    expect(classifySwap(key({ regime: 'antigravity' }), key())).toBe('regime')
  })

  it('takes the regime over the frozen rung, which is the whole reason it exists', () => {
    // THE EXIT COMMIT, exactly as it arrives. useZoomGranularity is suspended in-mode and its reset
    // is a passive effect one commit behind, so the rung the exit commit carries is the STALE one the
    // ladder froze at — every field identical, and a wholly different graph underneath. Before the
    // regime field this classified as `incremental`: no fit, and the camera left at antigravity
    // coordinates framing ladder content.
    const inMode = key({ regime: 'antigravity', rung: 'L2' })
    const exited = key({ regime: 'ladder', rung: 'L2' })
    expect(classifySwap(inMode, exited)).toBe('regime')
    expect(swapPolicy('regime', 0).armFit).toBe(true)
    // ONE TICK LATER the deferred reset lands and moves the rung on its own. That second swap is a
    // plain morph of a picture the regime swap already re-fitted — and a morph never DISARMS a
    // pending fit, so the fit the flip armed still lands.
    expect(classifySwap(exited, key({ regime: 'ladder', rung: null }))).toBe('morph')
    // Entry misclassified symmetrically, and is symmetric now.
    expect(classifySwap(key({ rung: 'L2' }), key({ regime: 'antigravity', rung: 'L2' }))).toBe('regime')
  })

  it('ranks the regime above the path, the rung and a spawn, and below the world and an expansion', () => {
    expect(classifySwap(key({ path: '1:0' }), key({ regime: 'antigravity', path: '' }))).toBe('regime')
    expect(classifySwap(key({ rung: 'B1:0' }), key({ regime: 'antigravity', rung: null }))).toBe('regime')
    expect(classifySwap(key(), key({ regime: 'antigravity', disclosure: 3 }))).toBe('regime')
    // A new world is still a new world, and the expansion counter keeps its in-place-reveal claim.
    expect(classifySwap(key(), key({ world: 2, regime: 'antigravity' }))).toBe('fresh')
    expect(classifySwap(key(), key({ expansion: 1, regime: 'antigravity' }))).toBe('incremental')
  })

  it('is not a regime change when the mode merely spawns or scrubs inside itself', () => {
    const inMode = key({ regime: 'antigravity' })
    expect(classifySwap(inMode, key({ regime: 'antigravity', disclosure: 1 }))).toBe('incremental')
    expect(classifySwap(inMode, inMode)).toBe('incremental')
  })

  it('is incremental for two identical keys (an in-place edit of the same node set)', () => {
    // LLM cluster naming: setGraphData with the same nodes and new labels. Nothing in the picture
    // identity moves, which is exactly what makes it recognisable — a band rung included.
    expect(classifySwap(key({ path: '1:0', rung: 'L2' }), key({ path: '1:0', rung: 'L2' }))).toBe('incremental')
    expect(classifySwap(key({ rung: 'B1:0' }), key({ rung: 'B1:0' }))).toBe('incremental')
  })
})

describe('regimeDirection', () => {
  it('names which way a mechanism flip goes, and says nothing otherwise', () => {
    expect(regimeDirection(key(), key({ regime: 'antigravity' }))).toBe('enter-antigravity')
    expect(regimeDirection(key({ regime: 'antigravity' }), key())).toBe('exit-antigravity')
    expect(regimeDirection(key(), key())).toBe('none')
    expect(regimeDirection(key({ regime: 'antigravity' }), key({ regime: 'antigravity' }))).toBe('none')
    // A rung or path change carries no regime claim, even though it IS a swap.
    expect(regimeDirection(key({ rung: 'L1' }), key({ rung: 'L2' }))).toBe('none')
  })

  it('reads the first picture of a mount as no direction at all', () => {
    // The mount's own entry pin is what handles a mount that lands in the mode (GraphView's
    // `enteringAntigravity`); the POLICY table is never consulted for a `fresh` first picture's fit.
    expect(regimeDirection(null, key({ regime: 'antigravity' }))).toBe('none')
    expect(regimeDirection(null, key())).toBe('none')
  })
})

describe('swapPolicy', () => {
  it('starts a fresh picture cold, at full energy, with a hard frame and a fit', () => {
    expect(swapPolicy('fresh', 0)).toEqual({ warmSeed: false, alpha: 1, preserveFrame: false, armFit: true })
  })

  it('warm-starts a drill and keeps the fit (the user asked to be taken there)', () => {
    expect(swapPolicy('drill', 0)).toEqual({ warmSeed: true, alpha: 0.3, preserveFrame: true, armFit: true })
  })

  it('gives a regime flip the drill\'s policy — warm, moderate, framed, and re-fitted', () => {
    // Its own row, deliberately identical values: nothing else will move the camera across a
    // mechanism change (the ladder is suspended on one side, the mode owns the wheel on the other).
    expect(swapPolicy('regime', 0)).toEqual({ warmSeed: true, alpha: 0.3, preserveFrame: true, armFit: true })
    expect(swapPolicy('regime', 1)).toEqual(swapPolicy('drill', 1))
  })

  it('DISARMS the fit when the regime flip is INTO antigravity mode, and only then', () => {
    // Directive 1 of the first calibration session: in the lab the camera is the user's, so entering
    // must not fit. Leaving keeps it — nothing else would move a camera the mode parked, which was a
    // real stranded-camera bug (see RegimeDirection).
    expect(swapPolicy('regime', 0, 'enter-antigravity').armFit).toBe(false)
    expect(swapPolicy('regime', 0, 'exit-antigravity').armFit).toBe(true)
    expect(swapPolicy('regime', 0, 'none').armFit).toBe(true)
    // …and nothing else about the swap moves with the direction: same seed, same energy, same frame.
    expect({ ...swapPolicy('regime', 0, 'enter-antigravity'), armFit: true })
      .toEqual(swapPolicy('regime', 0, 'exit-antigravity'))
  })

  it('ignores the direction for every other kind (only the regime row reads it)', () => {
    for (const kind of ['fresh', 'drill', 'morph', 'incremental'] as const) {
      expect(swapPolicy(kind, 0.5, 'enter-antigravity')).toEqual(swapPolicy(kind, 0.5))
    }
  })

  it('warm-starts a morph and DISARMS the fit (the camera is the input to the swap)', () => {
    expect(swapPolicy('morph', 0.25)).toEqual({ warmSeed: true, alpha: 0.3, preserveFrame: true, armFit: false })
  })

  it('gives a morph birth energy only when the kernel actually has births', () => {
    // Mounting a band from its coarse plateau births every child; from its fine plateau the
    // kernel bodies are the picture already on screen, and 0.3 would visibly stir a held state.
    expect(swapPolicy('morph', 1).alpha).toBe(MORPH_BIRTH_ALPHA)
    expect(swapPolicy('morph', 0.01).alpha).toBe(MORPH_BIRTH_ALPHA)
    expect(swapPolicy('morph', 0).alpha).toBe(MORPH_SURVIVOR_ALPHA)
  })

  it('preserves the frame on every non-fresh kind', () => {
    for (const kind of ['regime', 'drill', 'morph', 'incremental'] as const) {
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
    for (const kind of ['regime', 'drill', 'morph', 'incremental'] as const) {
      expect(swapPolicy(kind, 1).alpha).toBeLessThan(1)
      expect(swapPolicy(kind, 1).warmSeed).toBe(true)
    }
  })
})
