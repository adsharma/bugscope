import { describe, it, expect } from 'vitest'
import { LEVER_DEFAULTS, effectiveLevers, simParamsOf } from './useLevers.ts'
import { DEFAULT_PARAMS, diffTunableParams, foldTunableParams } from './useForceLayout.ts'
import { ANTIGRAVITY_LAYOUT_PARAMS } from '../lib/antigravity/mode.ts'
import type { ForceParams } from '../lib/sage/force/core/types.ts'

// The hook is two `useMemo`s over the two pure functions below (there is no component harness in this
// repo), so this is where the composition rule is held: SCHEMA DEFAULT -> CONTEXT PRESET -> THE USER'S
// MOVES, with DISPLAYED == EFFECTIVE at every step.

const AG_PRESET = { linkDistance: 40, ...ANTIGRAVITY_LAYOUT_PARAMS }

describe('effectiveLevers — the composition rule', () => {
  it('shows the context preset for an untouched lever', () => {
    const out = effectiveLevers(AG_PRESET, {})
    expect(out.charge).toBe(ANTIGRAVITY_LAYOUT_PARAMS.charge)          // −10 in-mode, not the schema −30
    expect(out.collideRadius).toBe(ANTIGRAVITY_LAYOUT_PARAMS.collideRadius)
    expect(out.linkDistance).toBe(40)
    // …and the schema default everywhere the preset says nothing.
    expect(out.escapeGain).toBe(LEVER_DEFAULTS.escapeGain)
  })

  it('lets a moved lever win, and keep winning across a context change', () => {
    const overrides = { charge: -111 }
    expect(effectiveLevers(AG_PRESET, overrides).charge).toBe(-111)
    expect(effectiveLevers({ linkDistance: 40 }, overrides).charge).toBe(-111)
  })

  it('never lets a force-channel context preset touch a render lever', () => {
    // simPreset is a Partial<ForceLeverValues> — it has no opinion about labelBudgetData, and no
    // channel-preset layer exists for 'render' the way ANTIGRAVITY_LAYOUT_PARAMS is one for 'sim'.
    // An untouched render lever therefore reads the schema default in every context, in-mode or not.
    expect(effectiveLevers(AG_PRESET, {}).labelBudgetData).toBe(LEVER_DEFAULTS.labelBudgetData)
    const overrides = { labelBudgetData: 9 }
    expect(effectiveLevers(AG_PRESET, overrides).labelBudgetData).toBe(9)
    expect(effectiveLevers({}, overrides).labelBudgetData).toBe(9)
  })
})

describe('simParamsOf — what actually reaches the kernel', () => {
  it('sends only the levers the user has moved', () => {
    expect(simParamsOf({})).toEqual({})
    expect(simParamsOf({ charge: -111 })).toEqual({ charge: -111 })
    // A physics lever is not a force parameter and must never ride this channel.
    expect(simParamsOf({ escapeGain: 12 })).toEqual({})
  })

  // F10 — THE COLLIDE-RADIUS ZERO. The panel says 0 and the kernel must run collision OFF, which the
  // kernel spells as ABSENT. Dropping the key instead let the in-mode preset's 10 win the merge, so the
  // slider read 0 while the sim collided at 10.
  it('turns a collideRadius of 0 into an explicit undefined, not a dropped key', () => {
    const params = simParamsOf({ collideRadius: 0 })
    expect('collideRadius' in params).toBe(true)
    expect(params.collideRadius).toBeUndefined()
  })

  it('makes the kernel run collision-off while the panel still reads 0', () => {
    const overrides = { collideRadius: 0 }
    // THE PANEL: the effective value the row displays.
    expect(effectiveLevers(AG_PRESET, overrides).collideRadius).toBe(0)
    // THE KERNEL: layoutParams is the preset with the overrides merged over it (App.tsx), and the
    // explicit undefined is what beats the preset's 10.
    const layoutParams: Partial<ForceParams> = { ...AG_PRESET, ...simParamsOf(overrides) }
    expect(layoutParams.collideRadius).toBeUndefined()
    // …and that is exactly the value diffTunableParams resets a live kernel to.
    const live: ForceParams = { ...DEFAULT_PARAMS, ...ANTIGRAVITY_LAYOUT_PARAMS }
    expect(live.collideRadius).toBe(10)
    expect(foldTunableParams(live, layoutParams)).toBe(true)
    expect(live.collideRadius).toBeUndefined()
    expect(diffTunableParams(live, layoutParams)).toBeNull()
  })

  it('still sends a NON-zero collide radius as itself', () => {
    expect(simParamsOf({ collideRadius: 14 })).toEqual({ collideRadius: 14 })
  })
})
