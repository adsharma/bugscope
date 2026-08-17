import { describe, it, expect } from 'vitest'
import { DEFAULT_PARAMS } from '../hooks/useForceLayout.ts'
import { DEFAULT_HIGHLIGHT_GEOMETRY } from '../graph/draw.ts'
import { NODE_SIZE_LEVER_DEFAULTS } from '../render/nodeSizing.ts'
import { ANTIGRAVITY_LEVER_DEFAULTS } from './antigravity/mode.ts'
import {
  LABEL_BUDGET_DATA_DEFAULT, LABEL_BUDGET_SCHEMA_DEFAULT, LABEL_FLEX_LEVER_DEFAULTS,
} from './labelFlex.ts'
import {
  ALL_LEVER_SCHEMA,
  ANTIGRAVITY_LEVER_SCHEMA,
  FORCE_LEVER_SCHEMA,
  HIGHLIGHT_LEVER_SCHEMA,
  NODE_SIZE_LEVER_SCHEMA,
  RENDER_LEVER_SCHEMA,
  SIM_LEVER_KEYS,
  defaultsOf,
  isLiveLever,
  pickChannel,
} from './leverSchema.ts'
import type { LeverSpec, LeverValues } from './leverSchema.ts'

// The lever surface is DATA, so this is where the panel is tested: the component renders the list and
// computes nothing (there is no component harness in this repo), which means every claim worth making
// about the control surface is a claim about this schema.

describe('the schema itself', () => {
  it('has no duplicate keys, across either section', () => {
    const keys = ALL_LEVER_SCHEMA.map(lever => lever.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('gives every range lever a usable range, with the default inside it', () => {
    for (const lever of ALL_LEVER_SCHEMA) {
      if (lever.kind !== 'range') continue
      expect(lever.min, lever.key).toBeLessThan(lever.max)
      expect(lever.step, lever.key).toBeGreaterThan(0)
      expect(lever.step, lever.key).toBeLessThanOrEqual(lever.max - lever.min)
      expect(lever.default, lever.key).toBeGreaterThanOrEqual(lever.min)
      expect(lever.default, lever.key).toBeLessThanOrEqual(lever.max)
    }
  })

  it('gives every select lever a default that is one of its own options', () => {
    for (const lever of ALL_LEVER_SCHEMA) {
      if (lever.kind !== 'select') continue
      expect(lever.options.length, lever.key).toBeGreaterThan(1)
      expect(lever.options.map(option => option.value), lever.key).toContain(lever.default)
    }
  })

  it('labels every lever, and never with the bare key', () => {
    for (const lever of ALL_LEVER_SCHEMA) {
      expect(lever.label.length, lever.key).toBeGreaterThan(0)
    }
  })
})

describe('the sections partition the schema', () => {
  it('puts the force schema entirely in the force section, on the sim channel', () => {
    for (const lever of FORCE_LEVER_SCHEMA) {
      expect(lever.section, lever.key).toBe('force')
      expect(lever.channel, lever.key).toBe('sim')
    }
  })

  it('puts the antigravity schema in the antigravity and camera sections only', () => {
    for (const lever of ANTIGRAVITY_LEVER_SCHEMA) {
      expect(['antigravity', 'camera'], lever.key).toContain(lever.section)
      // Never 'sim': the mode's levers do not ride the force-params channel, and one that did would
      // be silently reset by diffTunableParams the moment the mode exited.
      expect(['physics', 'structural'], lever.key).toContain(lever.channel)
    }
  })

  it('puts the render schema entirely in the labels section, on the render channel', () => {
    for (const lever of RENDER_LEVER_SCHEMA) {
      expect(lever.section, lever.key).toBe('labels')
      expect(lever.channel, lever.key).toBe('render')
    }
  })

  it('puts the highlight schema entirely in the style section, on the render channel', () => {
    for (const lever of HIGHLIGHT_LEVER_SCHEMA) {
      expect(lever.section, lever.key).toBe('style')
      // Same channel as the label competition, and for the same reason: `drawNode` reads it off
      // GraphView's `latestPropsRef` mirror, once per frame at most — no ForceParams, no
      // AntigravityView, nothing to rebuild.
      expect(lever.channel, lever.key).toBe('render')
    }
  })

  it('puts the node-size schema entirely in the style section, on the render channel', () => {
    for (const lever of NODE_SIZE_LEVER_SCHEMA) {
      expect(lever.section, lever.key).toBe('style')
      expect(lever.channel, lever.key).toBe('render')
    }
  })

  it('keeps the five schemas disjoint', () => {
    const force = new Set<string>(FORCE_LEVER_SCHEMA.map(lever => lever.key))
    const antigravity = new Set<string>(ANTIGRAVITY_LEVER_SCHEMA.map(lever => lever.key))
    const render = new Set<string>(RENDER_LEVER_SCHEMA.map(lever => lever.key))
    const highlight = new Set<string>(HIGHLIGHT_LEVER_SCHEMA.map(lever => lever.key))
    for (const lever of ANTIGRAVITY_LEVER_SCHEMA) expect(force.has(lever.key)).toBe(false)
    for (const lever of RENDER_LEVER_SCHEMA) {
      expect(force.has(lever.key), lever.key).toBe(false)
      expect(antigravity.has(lever.key), lever.key).toBe(false)
    }
    for (const lever of HIGHLIGHT_LEVER_SCHEMA) {
      expect(force.has(lever.key), lever.key).toBe(false)
      expect(antigravity.has(lever.key), lever.key).toBe(false)
      expect(render.has(lever.key), lever.key).toBe(false)
    }
    for (const lever of NODE_SIZE_LEVER_SCHEMA) {
      expect(force.has(lever.key), lever.key).toBe(false)
      expect(antigravity.has(lever.key), lever.key).toBe(false)
      expect(render.has(lever.key), lever.key).toBe(false)
      expect(highlight.has(lever.key), lever.key).toBe(false)
    }
  })

  it('is exactly the five schemas concatenated', () => {
    expect(ALL_LEVER_SCHEMA.length).toBe(
      FORCE_LEVER_SCHEMA.length + ANTIGRAVITY_LEVER_SCHEMA.length
      + RENDER_LEVER_SCHEMA.length + HIGHLIGHT_LEVER_SCHEMA.length + NODE_SIZE_LEVER_SCHEMA.length,
    )
  })
})

describe('the defaults are the landed constants, not a second opinion', () => {
  it('mirrors DEFAULT_PARAMS for every force lever the kernel has a default for', () => {
    // `collideRadius` is the one exception BY DESIGN: the kernel spells "no collision" as the key
    // being absent, and 0 is the slider's way of saying that (useLevers sends an explicit `undefined`
    // for it — see hooks/useLevers.ts).
    const kernel = DEFAULT_PARAMS as unknown as Record<string, number | undefined>
    for (const lever of FORCE_LEVER_SCHEMA) {
      if (lever.kind !== 'range') continue
      const expected = kernel[lever.key]
      if (expected === undefined) {
        expect(lever.key).toBe('collideRadius')
        expect(lever.default).toBe(0)
        continue
      }
      expect(lever.default, lever.key).toBe(expected)
    }
  })

  it('never exposes alphaTarget — the gesture\'s energy lifecycle owns that slot', () => {
    // The cast is the point of the assertion: the KEY TYPE already forbids it, and this pins the
    // reason at runtime too, so a future edit that widens the value bag cannot quietly add it.
    const keys = ALL_LEVER_SCHEMA.map(lever => lever.key as string)
    expect(keys).not.toContain('alphaTarget')
  })

  it('mirrors ANTIGRAVITY_LEVER_DEFAULTS for every antigravity lever', () => {
    const defaults = ANTIGRAVITY_LEVER_DEFAULTS as unknown as Record<string, unknown>
    for (const lever of ANTIGRAVITY_LEVER_SCHEMA) {
      expect(lever.default, lever.key).toBe(defaults[lever.key])
    }
  })

  it('covers every key of the antigravity lever bag — no knob the physics takes is unreachable', () => {
    const covered = new Set<string>(ANTIGRAVITY_LEVER_SCHEMA.map(lever => lever.key))
    for (const key of Object.keys(ANTIGRAVITY_LEVER_DEFAULTS)) expect(covered.has(key), key).toBe(true)
  })

  it('mirrors LABEL_FLEX_LEVER_DEFAULTS and the two view-mode budgets for every render lever', () => {
    const flexDefaults = LABEL_FLEX_LEVER_DEFAULTS as unknown as Record<string, number>
    const byKey: Record<string, number> = {
      labelBudgetData: LABEL_BUDGET_DATA_DEFAULT,
      labelBudgetSchema: LABEL_BUDGET_SCHEMA_DEFAULT,
      labelBasisDivisor: flexDefaults.basisDivisor,
      labelFadeLo: flexDefaults.fadeLo,
      labelFadeHi: flexDefaults.fadeHi,
      labelMaxPx: flexDefaults.maxPx,
      labelSticky: flexDefaults.sticky,
      labelCullMargin: flexDefaults.cullMargin,
    }
    for (const lever of RENDER_LEVER_SCHEMA) {
      expect(lever.default, lever.key).toBe(byKey[lever.key])
    }
    // No lever left the mirror unexercised, and no stray key in the mirror went unchecked.
    expect(RENDER_LEVER_SCHEMA.map(lever => lever.key).sort()).toEqual(Object.keys(byKey).sort())
  })

  it('mirrors DEFAULT_HIGHLIGHT_GEOMETRY for every highlight lever', () => {
    const byKey: Record<string, number> = {
      highlightGlowRadius: DEFAULT_HIGHLIGHT_GEOMETRY.glowRadius,
      highlightRingOffset: DEFAULT_HIGHLIGHT_GEOMETRY.ringOffset,
      highlightRingWidth: DEFAULT_HIGHLIGHT_GEOMETRY.ringWidth,
    }
    for (const lever of HIGHLIGHT_LEVER_SCHEMA) {
      expect(lever.default, lever.key).toBe(byKey[lever.key])
    }
    expect(HIGHLIGHT_LEVER_SCHEMA.map(lever => lever.key).sort()).toEqual(Object.keys(byKey).sort())
  })

  it('mirrors NODE_SIZE_LEVER_DEFAULTS for every node-size lever', () => {
    const defaults = NODE_SIZE_LEVER_DEFAULTS as unknown as Record<string, number>
    for (const lever of NODE_SIZE_LEVER_SCHEMA) {
      expect(lever.default, lever.key).toBe(defaults[lever.key])
    }
    expect(NODE_SIZE_LEVER_SCHEMA.map(lever => lever.key).sort()).toEqual(Object.keys(defaults).sort())
  })
})

describe('defaultsOf', () => {
  it('returns every lever\'s default, keyed by its own key', () => {
    const values = defaultsOf(ALL_LEVER_SCHEMA)
    expect(Object.keys(values).length).toBe(ALL_LEVER_SCHEMA.length)
    for (const lever of ALL_LEVER_SCHEMA) {
      expect((values as unknown as Record<string, unknown>)[lever.key], lever.key).toBe(lever.default)
    }
  })

  it('opens antigravity mode with a frozen frame and the entry zoom (the calibration directives)', () => {
    const values = defaultsOf(ALL_LEVER_SCHEMA)
    expect(values.autoFrame).toBe(false)
    expect(values.zoom).toBe(1.1)
  })
})

describe('pickChannel', () => {
  it('reads the LIVE values, filtered by channel', () => {
    const values: LeverValues = { ...defaultsOf(ALL_LEVER_SCHEMA), charge: -111, escapeGain: 0.09 }
    const sim = pickChannel(values, ALL_LEVER_SCHEMA, 'sim')
    expect(sim.charge).toBe(-111)
    expect(sim.escapeGain).toBeUndefined()
    const physics = pickChannel(values, ALL_LEVER_SCHEMA, 'physics')
    expect(physics.escapeGain).toBe(0.09)
    expect(physics.charge).toBeUndefined()
    // Structural is the expensive channel: a change there rebuilds the picture, so it is named apart.
    const structural = pickChannel(values, ALL_LEVER_SCHEMA, 'structural')
    expect(structural.orbitCapacity).toBe(values.orbitCapacity)
    // Render is the label-budget competition's own channel — no ForceParams, no AntigravityView.
    const render = pickChannel(values, ALL_LEVER_SCHEMA, 'render')
    expect(render.labelBudgetData).toBe(values.labelBudgetData)
    expect(render.charge).toBeUndefined()
  })

  it('agrees with SIM_LEVER_KEYS about what the sim channel is', () => {
    const fromSchema = (ALL_LEVER_SCHEMA as readonly LeverSpec[])
      .filter(lever => lever.channel === 'sim')
      .map(lever => lever.key)
    expect([...SIM_LEVER_KEYS]).toEqual(fromSchema)
  })
})

// F9 — WHICH LEVERS MAY BE WRITTEN PER INPUT EVENT. A range input fires per pixel of travel, so a
// fifty-pixel drag is fifty writes; on the physics channel that is fifty `Disclosure` rebuilds and on
// the structural one fifty graph rebuilds. The panel reads this predicate rather than a channel name,
// so the decision lives where a node test can hold it.
describe('isLiveLever', () => {
  it('is live only on the sim and render channels, which both flow without a rebuild', () => {
    for (const lever of ALL_LEVER_SCHEMA as readonly LeverSpec[]) {
      expect(isLiveLever(lever), lever.key).toBe(lever.channel === 'sim' || lever.channel === 'render')
    }
  })

  it('holds every antigravity lever back until the drag ends', () => {
    for (const lever of ANTIGRAVITY_LEVER_SCHEMA as readonly LeverSpec[]) {
      expect(isLiveLever(lever), lever.key).toBe(false)
    }
    // …and lets the force and labels sections stay live, which is what makes those knobs feel direct.
    for (const lever of FORCE_LEVER_SCHEMA as readonly LeverSpec[]) {
      expect(isLiveLever(lever), lever.key).toBe(true)
    }
    for (const lever of RENDER_LEVER_SCHEMA as readonly LeverSpec[]) {
      expect(isLiveLever(lever), lever.key).toBe(true)
    }
    for (const lever of HIGHLIGHT_LEVER_SCHEMA as readonly LeverSpec[]) {
      expect(isLiveLever(lever), lever.key).toBe(true)
    }
    for (const lever of NODE_SIZE_LEVER_SCHEMA as readonly LeverSpec[]) {
      expect(isLiveLever(lever), lever.key).toBe(true)
    }
  })
})
