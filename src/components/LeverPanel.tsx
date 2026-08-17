import { useState } from 'react'
import { isLiveLever } from '../lib/leverSchema.ts'
import type { LeverSchema, LeverSection, LeverValue, RangeLever } from '../lib/leverSchema.ts'

// THE GENERIC LEVER PANEL — a schema (lib/leverSchema.ts) projected onto a collapsible sidebar
// section. Ported as a PATTERN from space-client's LeverPanel.vue: one render path per lever KIND,
// no per-lever markup anywhere, and nothing in here knows what any particular knob means.
//
// WHY IT HOLDS ALMOST NO LOGIC. There is no component harness in this repo (tests are node-env,
// explicit imports, no snapshots), so anything this file computed would be untestable by construction.
// The schema module owns the shape, the ranges and the defaults; App owns the values and the
// composition rule (hooks/useLevers.ts); this renders data.
//
// The ONE exception is `LeverRange`'s draft — WHEN a drag commits — and even that decision is not made
// here: `isLiveLever` is a pure predicate over the schema, tested in leverSchema.test.ts. What lives in
// this file is only the local draft state a controlled range input needs to hold a value it has not
// committed yet, which is React plumbing rather than a claim about any knob.
//
// The chrome is the sidebar's own (.panel-title, var(--bg-tertiary), the collapsible summary button
// the LLM settings panel already uses), so the panel reads as one more sidebar section rather than as
// a new surface.

const SECTION_TITLES: Record<LeverSection, string> = {
  force: 'Force',
  antigravity: 'Antigravity',
  camera: 'Camera',
  labels: 'Labels',
  style: 'Style',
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
                  <LeverRange
                    key={lever.key}
                    lever={lever}
                    value={Number(value)}
                    onCommit={next => onChange(lever.key, next)}
                  />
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
 * ONE RANGE ROW, and the one piece of behaviour this panel does own: WHEN a drag is committed.
 *
 * A range input fires per pixel of travel. On the 'sim' channel that is exactly right — the value
 * flows to the kernel with no rebuild and the picture answers under the finger. On the 'physics' and
 * 'structural' channels every event re-creates the physics or rebuilds the whole graph, so a
 * fifty-pixel drag was fifty rebuilds — which both seizes the panel and destroys the experiment the
 * knob was being turned during (a physics rebuild drops any peek in flight). Those levers therefore
 * hold a local DRAFT while the finger is down and commit once, on release.
 *
 * The draft is also what keeps the readout honest mid-drag: the row shows where the slider is, and
 * the instant it is committed the prop takes over again, so DISPLAYED == EFFECTIVE at rest — the
 * property the whole panel is built on (hooks/useLevers.ts).
 *
 * `onKeyUp` is not redundant with `onPointerUp`: arrow-key nudges never touch the pointer, and
 * `onBlur` catches the drag that ends outside the input.
 */
function LeverRange({ lever, value, onCommit }: {
  lever: RangeLever
  value: number
  onCommit: (next: number) => void
}) {
  const live = isLiveLever(lever)
  const [draft, setDraft] = useState<number | null>(null)
  const shown = draft ?? value
  const step = lever.step
  const flush = () => {
    if (draft === null) return
    setDraft(null)
    if (draft !== value) onCommit(draft)
  }
  return (
    <label className="lever-row" title={lever.hint ?? lever.label}>
      <span>{lever.label}</span>
      <input
        type="range"
        min={lever.min}
        max={lever.max}
        step={step}
        value={shown}
        onChange={event => {
          const next = Number(event.target.value)
          if (live) onCommit(next)
          else setDraft(next)
        }}
        onPointerUp={live ? undefined : flush}
        onKeyUp={live ? undefined : flush}
        onBlur={live ? undefined : flush}
      />
      {/* The live readout. A slider with no number on it is a knob nobody can report
          a finding about, which is the whole reason this panel exists. */}
      <output className="lever-value">{formatLeverValue(shown, step)}</output>
    </label>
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
