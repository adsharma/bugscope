import { describe, expect, it } from 'vitest'
import { shouldAssemble, shouldRunLabelPass, shouldTakeKernelPositions } from './frameGates.ts'

// The frame's three gates. These are the assertions the one-loop assembly's "and not at all when
// nothing moved" half rests on — the frame itself is React-bound, so the predicates are what a node
// test can pin, and every case below names a real frame the app produces.

describe('shouldAssemble — the dense-work gate', () => {
  const gate = (over: Partial<Parameters<typeof shouldAssemble>[0]> = {}) => ({
    worldMoved: false, labelSetDirty: false, dragReading: false, disclosureDirty: false, ...over,
  })

  it('a settled, pointer-only frame does NO dense work', () => {
    // The hover-sweep frame: the pointer moved (which is why there is a frame at all), the world did
    // not, the label set did not. Nothing per-node may run.
    expect(shouldAssemble(gate())).toBe(false)
  })

  it('a moving world always assembles', () => {
    expect(shouldAssemble(gate({ worldMoved: true }))).toBe(true)
  })

  it('a changed label set assembles over a still world — the pan-of-a-settled-graph case', () => {
    // The set is folded into every node's resolved `label`; without this the labels would freeze
    // while the camera keeps panning.
    expect(shouldAssemble(gate({ labelSetDirty: true }))).toBe(true)
  })

  it('a consumed drag reading assembles', () => {
    expect(shouldAssemble(gate({ dragReading: true }))).toBe(true)
  })

  it('a moved disclosure assembles over a settled kernel — antigravity\'s size channel', () => {
    // A well still travelling on a frame the kernel calls settled: every seat's drawn radius is
    // collideRadius·collideMul(q), so the picture on screen is stale until the pass runs again.
    expect(shouldAssemble(gate({ disclosureDirty: true }))).toBe(true)
  })

  it('is exactly the OR of its four inputs (no hidden clause)', () => {
    for (const worldMoved of [false, true]) {
      for (const labelSetDirty of [false, true]) {
        for (const dragReading of [false, true]) {
          for (const disclosureDirty of [false, true]) {
            expect(shouldAssemble({ worldMoved, labelSetDirty, dragReading, disclosureDirty }))
              .toBe(worldMoved || labelSetDirty || dragReading || disclosureDirty)
          }
        }
      }
    }
  })
})

describe('shouldRunLabelPass', () => {
  it('skips the 15k-wide competition on a provably idle frame', () => {
    expect(shouldRunLabelPass({ nothingChanged: true, labelInputsDirty: false })).toBe(false)
  })

  it('runs whenever anything the picture depends on moved', () => {
    expect(shouldRunLabelPass({ nothingChanged: false, labelInputsDirty: false })).toBe(true)
  })

  it('runs on an idle frame when a label input changed outside the frame (budget, focus, resize)', () => {
    // The budget/focus/surface/resize writers set the flag precisely because `nothingChanged` cannot
    // see them: without this clause a budget change on a parked graph would never re-rank.
    expect(shouldRunLabelPass({ nothingChanged: true, labelInputsDirty: true })).toBe(true)
  })
})

describe('shouldTakeKernelPositions', () => {
  const gate = (over: Partial<Parameters<typeof shouldTakeKernelPositions>[0]> = {}) => ({
    hasPositions: true, bandLive: false, rendererHoldsExpectedGraph: true, ...over,
  })

  it('takes the kernel buffer on the ordinary plateau frame', () => {
    expect(shouldTakeKernelPositions(gate())).toBe(true)
  })

  it('refuses before the kernel has published a buffer (the async wasm build)', () => {
    expect(shouldTakeKernelPositions(gate({ hasPositions: false }))).toBe(false)
  })

  it('refuses during a band — the band owns every drawn position', () => {
    expect(shouldTakeKernelPositions(gate({ bandLive: true }))).toBe(false)
  })

  it('refuses in a swap commit window — the renderer still holds the outgoing graph', () => {
    expect(shouldTakeKernelPositions(gate({ rendererHoldsExpectedGraph: false }))).toBe(false)
  })
})
