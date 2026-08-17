import { useState } from 'react'
import type { LeverSchema, LeverSection, LeverValue } from '../lib/leverSchema.ts'

// THE GENERIC LEVER PANEL — a schema (lib/leverSchema.ts) projected onto a collapsible sidebar
// section. Ported as a PATTERN from space-client's LeverPanel.vue: one render path per lever KIND,
// no per-lever markup anywhere, and nothing in here knows what any particular knob means.
//
// WHY IT HOLDS NO LOGIC. There is no component harness in this repo (tests are node-env, explicit
// imports, no snapshots), so anything this file computed would be untestable by construction. It
// therefore computes nothing: the schema module owns the shape, the ranges and the defaults, App owns
// the values and the composition rule (hooks/useLevers.ts), and this renders data.
//
// The chrome is the sidebar's own (.panel-title, var(--bg-tertiary), the collapsible summary button
// the LLM settings panel already uses), so the panel reads as one more sidebar section rather than as
// a new surface.

const SECTION_TITLES: Record<LeverSection, string> = {
  force: 'Force',
  antigravity: 'Antigravity',
  camera: 'Camera',
}

interface LeverPanelProps<T> {
  /** The collapsible header's label. */
  title: string
  schema: LeverSchema<T>
  values: T
  onChange: (key: Extract<keyof T, string>, value: LeverValue) => void
  /** Open on first render? Defaults to closed — these are calibration knobs, not navigation. */
  defaultOpen?: boolean
}

export function LeverPanel<T>({ title, schema, values, onChange, defaultOpen = false }: LeverPanelProps<T>) {
  const [open, setOpen] = useState(defaultOpen)
  // The sections this schema actually contains, in schema order — so a panel handed only the force
  // rows shows no empty headings, and one handed antigravity + camera shows both in the right order.
  const sections: LeverSection[] = []
  for (const lever of schema) {
    if (!sections.includes(lever.section)) sections.push(lever.section)
  }

  return (
    <div className="lever-panel">
      <button className="lever-panel-summary" onClick={() => setOpen(value => !value)}>
        <span>{title}</span>
        <small>{open ? '▾' : '▸'}</small>
      </button>
      {open && (
        <div className="lever-panel-body">
          {sections.map(section => (
            <div className="lever-section" key={section}>
              {sections.length > 1 && <div className="panel-title">{SECTION_TITLES[section]}</div>}
              {schema.filter(lever => lever.section === section).map(lever => {
                // The schema's own `kind` is what says which of the three a value is; T is generic
                // here on purpose (the panel is not the antigravity panel), so this is the seam where
                // the schema's promise is taken at its word.
                const value = values[lever.key] as LeverValue
                if (lever.kind === 'toggle') {
                  return (
                    <label className="lever-row toggle" key={lever.key} title={lever.hint ?? lever.label}>
                      <span>{lever.label}</span>
                      <input
                        type="checkbox"
                        checked={value === true}
                        onChange={event => onChange(lever.key, event.target.checked)}
                      />
                    </label>
                  )
                }
                if (lever.kind === 'select') {
                  return (
                    <label className="lever-row select" key={lever.key} title={lever.hint ?? lever.label}>
                      <span>{lever.label}</span>
                      <select
                        value={String(value)}
                        onChange={event => onChange(lever.key, event.target.value)}
                      >
                        {lever.options.map(option => (
                          <option key={option.value} value={option.value}>
                            {option.label ?? option.value}
                          </option>
                        ))}
                      </select>
                    </label>
                  )
                }
                return (
                  <label className="lever-row" key={lever.key} title={lever.hint ?? lever.label}>
                    <span>{lever.label}</span>
                    <input
                      type="range"
                      min={lever.min}
                      max={lever.max}
                      step={lever.step}
                      value={Number(value)}
                      onChange={event => onChange(lever.key, Number(event.target.value))}
                    />
                    {/* The live readout. A slider with no number on it is a knob nobody can report
                        a finding about, which is the whole reason this panel exists. */}
                    <output className="lever-value">{formatLeverValue(Number(value), lever.step)}</output>
                  </label>
                )
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * How many decimals the readout shows: enough for the step to be visible. A 0.0005 step needs four,
 * a step of 1 needs none — a fixed precision would either round the fine levers to a constant or
 * write "−30.0000" on the coarse ones.
 */
function formatLeverValue(value: number, step: number): string {
  if (!(step > 0) || Number.isInteger(step)) return String(Math.round(value))
  const decimals = Math.min(5, Math.max(0, Math.ceil(-Math.log10(step))))
  return value.toFixed(decimals)
}
