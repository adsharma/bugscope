import { useCallback, useMemo, useState } from 'react'
import { ALL_LEVER_SCHEMA, SIM_LEVER_KEYS, defaultsOf } from '../lib/leverSchema.ts'
import type { ForceLeverValues, LeverValue, LeverValues } from '../lib/leverSchema.ts'
import type { ForceParams } from '../lib/sage/force/core/types.ts'

// THE LEVER STATE, and the one rule in it worth arguing about.
//
// The panel shows ABSOLUTE values (lib/leverSchema.ts), and the app itself already sets some of the
// same force parameters per context: the schema view wants a long link distance, and antigravity mode
// merges its own three (mode.ts ANTIGRAVITY_LAYOUT_PARAMS — collision on, a softened charge, a faster
// alpha decay). So two authorities want the same slot, and something has to say which wins.
//
// THE RULE: THE CONTEXT'S PRESET IS THE LEVERS' DEFAULT, AND A MOVED LEVER OWNS ITS SLOT.
//
//   * State here is a sparse OVERRIDES bag — only the levers the user has actually moved. Everything
//     else is DERIVED, per render, as schema default → context preset → overrides. So an untouched
//     lever always reads exactly what the app is running: in-mode the charge slider says −10, not −30,
//     and it changes by itself when the mode is entered or left, with no state to reconcile.
//   * A lever the user has MOVED wins over the preset, and KEEPS winning across a context change. That
//     is the half to be deliberate about: crank charge in ladder land, enter the mode, and it is still
//     cranked. It is the reading that matches the directive — in the lab every knob is the user's — and
//     it is the one that keeps DISPLAYED == EFFECTIVE at all times, which is the property that makes
//     the panel readable at all. (The brief's other option, clearing the touch set on every context
//     change, needs a setState-on-prop-change dance this repo's lint rules correctly reject.)
//   * NO RESET BUTTON in v1, and no presets/localStorage — see lib/leverSchema.ts's header. Reloading
//     the app is the reset.
//
// WHAT REACHES THE KERNEL is the preset with the OVERRIDDEN levers merged over it — never the whole
// values object. That matters because `diffTunableParams` treats an ABSENT key as a reset to the
// kernel's own default, which is how the mode's temporary parameters stay temporary; sending every
// slider every render would make every tunable key permanently present and break that contract.

/** What App gets back. `levers` is the whole bag; `simParams` is the force-params half, ready to merge. */
export interface LeverHandle {
  /** Every knob's EFFECTIVE value: schema default, then this context's preset, then the user's moves. */
  levers: LeverValues
  setLever: (key: keyof LeverValues, value: LeverValue) => void
  /**
   * The sim-channel levers the user has actually moved, in `ForceParams` shape. Merge OVER the preset —
   * the preset is what an untouched lever is already showing.
   */
  simParams: Partial<ForceParams>
}

/** Every lever's schema default, computed once: the bottom layer of the merge. */
const LEVER_DEFAULTS: LeverValues = defaultsOf(ALL_LEVER_SCHEMA)

export function useLevers(simPreset: Partial<ForceLeverValues>): LeverHandle {
  const [overrides, setOverrides] = useState<Partial<LeverValues>>({})

  const levers = useMemo<LeverValues>(() => (
    { ...LEVER_DEFAULTS, ...simPreset, ...overrides }
  ), [simPreset, overrides])

  const setLever = useCallback((key: keyof LeverValues, value: LeverValue) => {
    setOverrides(prev => ({ ...prev, [key]: value }))
  }, [])

  const simParams = useMemo<Partial<ForceParams>>(() => {
    const out: Partial<ForceParams> = {}
    for (const key of SIM_LEVER_KEYS) {
      const value = overrides[key]
      if (typeof value !== 'number') continue
      // `collideRadius: 0` is the slider's way of saying "collision off", and the kernel spells that
      // as the key being ABSENT rather than zero (hooks/useForceLayout.ts diffTunableParams). Sending
      // the 0 would instead run applyCollision at radius 0 for every picture from then on.
      if (key === 'collideRadius' && value === 0) continue
      out[key] = value
    }
    return out
  }, [overrides])

  return { levers, setLever, simParams }
}
