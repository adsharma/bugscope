import type { AntigravityLevers } from './antigravity/mode.ts'
import { ANTIGRAVITY_LEVER_DEFAULTS } from './antigravity/mode.ts'
import {
  LABEL_BUDGET_DATA_DEFAULT, LABEL_BUDGET_SCHEMA_DEFAULT, LABEL_FLEX_LEVER_DEFAULTS,
} from './labelFlex.ts'
import { DEFAULT_HIGHLIGHT_GEOMETRY } from '../graph/draw.ts'
import { NODE_SIZE_LEVER_DEFAULTS } from '../render/nodeSizing.ts'

// THE LEVER SCHEMA — a control surface described as DATA rather than as JSX.
//
// Ported (as a PATTERN, not as code) from space-client's controls/levers.ts: one flat
// `{key, label, kind, channel, section, default}` record per knob, and a generic panel
// (src/components/LeverPanel.tsx) that projects the list. What that buys, and why it is worth a
// module of its own:
//
//   * ADDING A KNOB IS ADDING A ROW. The four antigravity selects this replaces were four hand-written
//     `<label><select>` blocks in HeaderBar plus three module-level option arrays; the twelve-odd
//     values the physics actually takes were simply unreachable, which is what the first calibration
//     session ran into.
//   * THE RANGE IS PART OF THE SPEC. A number with no min/max is a number nobody can turn safely, and
//     it is exactly why the header's four levers had to be RELATIVE multipliers (see mode.ts
//     AntigravityLevers). With real ranges they can be — and now are — absolute.
//   * THE CHANNEL IS TESTABLE. `channel` names WHICH consumption path carries a lever, which used to
//     live only in prose. It is what App's wiring reads to decide where a value goes, and what a test
//     can assert about it.
//
// THE THREE CHANNELS, i.e. the three ways a value reaches the running picture:
//
//   'sim'         The live force-parameter channel. Merged into GraphView's `layoutParams`, diffed
//                 field-by-field by useForceLayout (`diffTunableParams`) and pushed through
//                 `setParams` — no kernel rebuild, no re-seed, effect on the very next frame.
//   'physics'     The antigravity view object (mode.ts AntigravityView). A change re-creates the
//                 `Disclosure` and re-projects the field (GraphView's levers effect →
//                 syncAntigravityState), which re-seeds every committed host and DROPS ANY PEEK IN
//                 FLIGHT. Pre-existing behaviour, documented at syncAntigravityState; a peek springs
//                 shut when you stop pushing anyway.
//   'structural'  Inputs to `buildAntigravityGraph`. A change rebuilds the PICTURE (a new node set, a
//                 new kernel, a warm-seeded swap) — the most expensive of the three, and the reason
//                 capacity/depth/pad/rank are tagged apart from the rest.
//   'render'      Values GraphView reads straight off its `latestPropsRef` mirror inside the per-frame
//                 label-budget competition (lib/labelFlex.ts labelFlexParams) — no ForceParams, no
//                 AntigravityView, no rebuild of anything: the very next frame's competition just reads
//                 the new number. The magic-number sweep's seam, added alongside 'sim'/'physics'/
//                 'structural' rather than folded into one of them because the plumbing genuinely
//                 differs (a GraphViewProps field, not a ForceParams merge or an AntigravityView
//                 rebuild) — see the wiring rule in useLevers.ts's header.
//
// THE FIVE SECTIONS are the panel's own grouping, and they partition the schema: 'force' is the
// kernel's own parameters (visible always), 'antigravity' the mode's physics and geometry, 'camera'
// the frame/camera behaviour the first calibration session asked for (the last two only exist
// in-mode), 'labels' the screen-space label-budget competition (visible always — flex runs in every
// picture, ladder and antigravity alike), 'style' the hover/highlight ring's own geometry
// (graph/draw.ts drawNode — also visible always, and also on the 'render' channel: it reaches the
// canvas the same way the label competition does, a props mirror with no rebuild, drawn at most
// once per frame since a hovered node is one node).
//
// NOT HERE, DELIBERATELY:
//   * `alphaTarget`, though it is a TUNABLE_KEY. The gesture's own energy lifecycle owns it
//     (mode.ts ANTIGRAVITY_GESTURE_ALPHA_TARGET, applied through `layout.setAlphaTarget`), so a lever
//     writing the same slot through `setParams` would fight the wheel for it every frame.
//   * PRESETS and localStorage. space-client's `presets.ts` is the obvious follow-up; v1 is a live
//     surface, not a saved one.

export type LeverValue = number | boolean | string
export type LeverChannel = 'sim' | 'physics' | 'structural' | 'render'
export type LeverSection = 'force' | 'antigravity' | 'camera' | 'labels' | 'style'

interface LeverBase<K extends string> {
  key: K
  label: string
  channel: LeverChannel
  section: LeverSection
  /** One line the panel shows as a tooltip. */
  hint?: string
}

export interface RangeLever<K extends string = string> extends LeverBase<K> {
  kind: 'range'
  min: number
  max: number
  step: number
  default: number
}

export interface ToggleLever<K extends string = string> extends LeverBase<K> {
  kind: 'toggle'
  default: boolean
}

export interface SelectLever<K extends string = string> extends LeverBase<K> {
  kind: 'select'
  options: readonly { value: string; label?: string }[]
  default: string
}

export type LeverSpec<K extends string = string> = RangeLever<K> | ToggleLever<K> | SelectLever<K>
export type LeverSchema<T> = readonly LeverSpec<Extract<keyof T, string>>[]

/**
 * MAY THIS LEVER BE WRITTEN ON EVERY INPUT EVENT, or only when the drag ends?
 *
 * A range input emits one event per PIXEL of travel, so dragging a slider across a panel is fifty
 * writes. On the 'sim' channel that is free and desirable — the value flows into the live params
 * object, the kernel reads it next frame, and the picture responds under the finger. On the other two
 * it is a rebuild per pixel: 'physics' re-creates the `Disclosure` and re-projects the field (dropping
 * any peek in flight), 'structural' rebuilds the whole graph and kernel. Fifty of either is a
 * seized-up panel that also resets the experiment being run.
 *
 * So: live per input on 'sim', committed once on release everywhere else. The panel reads this rather
 * than a channel name, so the decision is stated where it can be tested.
 *
 * 'render' is live too, for the same reason 'sim' is: it reaches the frame through a props mirror
 * with no rebuild anywhere on the path (see the channel's own doc above), so a drag is exactly as
 * cheap there as it is on the kernel's own parameters.
 */
export function isLiveLever(lever: LeverSpec): boolean {
  return lever.channel === 'sim' || lever.channel === 'render'
}

/**
 * Every lever's default, keyed by its own key — the initial value object for a panel.
 *
 * The cast is the sanctioned one (space-client's `defaultsOf` carries the same note): every key
 * written is `keyof T` by construction, because the schema's own element type says so.
 */
export function defaultsOf<T>(schema: LeverSchema<T>): T {
  const out: Record<string, LeverValue> = {}
  for (const lever of schema) out[lever.key] = lever.default
  return out as T
}

/** The values whose lever rides `channel`, read from the LIVE values object (never the defaults). */
export function pickChannel<T>(
  values: T,
  schema: LeverSchema<T>,
  channel: LeverChannel,
): Partial<T> {
  const out: Partial<T> = {}
  for (const lever of schema) {
    if (lever.channel !== channel) continue
    out[lever.key] = values[lever.key]
  }
  return out
}

// ---- THE FORCE SECTION ---------------------------------------------------------------------------
// One row per TUNABLE_KEYS member (hooks/useForceLayout.ts) except `alphaTarget` — see the header.
// Every default is that key's DEFAULT_PARAMS value, asserted in leverSchema.test.ts so the schema
// cannot drift from the kernel's own idea of "untouched".
//
// `collideRadius` is the one key with no DEFAULT_PARAMS entry, because the kernel spells "no
// collision" as ABSENT rather than as zero (see diffTunableParams). Its 0 here means exactly that, and
// useLevers sends an explicit `undefined` for it — so the slider reads honestly out of mode, where
// collision is off, and in-mode it reads the 10 the mode's preset turns it on with. It is also the
// ANTIGRAVITY unit (every disk and ring radius is a multiple of it), which is why the mode's view
// object reads the lever rather than the preset: drawn size and the sim must not disagree.

/** The force-layout parameters this panel drives. Keys are `ForceParams` keys, verbatim. */
export interface ForceLeverValues {
  charge: number
  linkDistance: number
  linkStrength: number
  centerStrength: number
  velocityDecay: number
  alphaDecay: number
  alphaMin: number
  collideRadius: number
  dt: number
  theta: number
}

export const FORCE_LEVER_SCHEMA: LeverSchema<ForceLeverValues> = [
  {
    kind: 'range', key: 'charge', label: 'charge', channel: 'sim', section: 'force',
    min: -300, max: 0, step: 1, default: -30,
    hint: 'Many-body repulsion. Softened to −10 in antigravity mode, where the rings do the arranging.',
  },
  {
    kind: 'range', key: 'linkDistance', label: 'link distance', channel: 'sim', section: 'force',
    min: 5, max: 200, step: 1, default: 30,
    hint: 'Edge rest length. The app itself asks for 40 in the data view and 150 in the schema view.',
  },
  {
    kind: 'range', key: 'linkStrength', label: 'link strength', channel: 'sim', section: 'force',
    min: 0, max: 2, step: 0.05, default: 1,
  },
  {
    kind: 'range', key: 'centerStrength', label: 'center pull', channel: 'sim', section: 'force',
    min: 0, max: 0.5, step: 0.005, default: 0.05,
  },
  {
    kind: 'range', key: 'velocityDecay', label: 'velocity decay', channel: 'sim', section: 'force',
    min: 0, max: 0.95, step: 0.01, default: 0.4,
  },
  {
    kind: 'range', key: 'alphaDecay', label: 'alpha decay', channel: 'sim', section: 'force',
    min: 0.002, max: 0.2, step: 0.002, default: 0.0228,
    hint: 'How fast the layout cools. 0.06 in antigravity mode — the gesture tail.',
  },
  {
    kind: 'range', key: 'alphaMin', label: 'alpha min', channel: 'sim', section: 'force',
    min: 0.0002, max: 0.05, step: 0.0002, default: 0.001,
    hint: 'The energy the sim parks at.',
  },
  {
    kind: 'range', key: 'collideRadius', label: 'collide radius', channel: 'sim', section: 'force',
    min: 0, max: 40, step: 1, default: 0,
    hint: '0 turns collision OFF (the kernel spells that as absent). 10 in antigravity mode, where it '
      + 'is the unit every disk and ring radius is measured in — so in-mode this also sets drawn size.',
  },
  {
    kind: 'range', key: 'dt', label: 'timestep', channel: 'sim', section: 'force',
    min: 0.1, max: 2, step: 0.05, default: 1,
  },
  {
    kind: 'range', key: 'theta', label: 'barnes-hut θ', channel: 'sim', section: 'force',
    min: 0.1, max: 2, step: 0.05, default: 0.9,
    hint: 'Approximation angle of the ts-bh backend. Larger is faster and coarser.',
  },
]

// ---- THE ANTIGRAVITY + CAMERA SECTIONS -----------------------------------------------------------
// Every default is read off ANTIGRAVITY_LEVER_DEFAULTS, which is itself assembled from the landed
// constants (mode.ts) — so the schema cannot claim a default the physics does not have.
//
// THE WHEEL ROWS ARE IN NOTCHES (one mouse detent = 1) and their defaults are a DERIVED OPERATING
// POINT, not feel design: see disclosure.ts DISCLOSURE_DEFAULTS for how each number was arrived at.
// The ranges are wide enough to bracket "nothing ever opens" and "one notch commits" on purpose —
// a lever whose whole range is usable is a lever that cannot show you where the edges are.

const AG = ANTIGRAVITY_LEVER_DEFAULTS

export const ANTIGRAVITY_LEVER_SCHEMA: LeverSchema<AntigravityLevers> = [
  // --- the wells ---
  {
    kind: 'range', key: 'driveWindowFrames', label: 'drive window', channel: 'physics', section: 'antigravity',
    min: 3, max: 24, step: 1, default: AG.driveWindowFrames,
    hint: 'τ — frames of scrolling the drive window remembers. With escape gain it sets the commit '
      + 'divide; alone it sets how many notches a SHORT gesture needs. Low = twitchy, high = deliberate.',
  },
  {
    kind: 'range', key: 'escapeGain', label: 'escape gain', channel: 'physics', section: 'antigravity',
    min: 1.8, max: 24, step: 0.1, default: AG.escapeGain,
    hint: 'Escape bars per notch-per-frame. The sustained commit divide is 60/this notches per second '
      + '(7.2 ⇒ ~8.3/s). 1.8 opens nothing; 24 commits on one notch.',
  },
  {
    kind: 'range', key: 'escapeBarrier', label: 'escape barrier', channel: 'physics', section: 'antigravity',
    min: 0.20, max: 0.50, step: 0.01, default: AG.escapeBarrier,
    hint: 'qb0 — where the well flips from springing shut to falling open.',
  },
  {
    kind: 'range', key: 'wellDepth', label: 'well depth', channel: 'physics', section: 'antigravity',
    min: 0.4, max: 2.5, step: 0.05, default: AG.wellDepth,
    hint: 'W — how hard the well pushes back. The wheel drive is denominated against a FIXED bar, so '
      + 'higher really is harder (it used to be sign-inverted: deeper wells opened more easily).',
  },
  {
    kind: 'range', key: 'escapeDamping', label: 'escape damping', channel: 'physics', section: 'antigravity',
    min: 0.18, max: 0.50, step: 0.01, default: AG.escapeDamping,
    hint: 'Per-frame velocity loss. 0.18 is the floor the well clamps to — below it a sub-barrier push '
      + 'integrates its way over the top anyway.',
  },
  {
    kind: 'range', key: 'barrierFloor', label: 'barrier floor', channel: 'physics', section: 'antigravity',
    min: 0.01, max: 0.20, step: 0.01, default: AG.barrierFloor,
    hint: 'How low the ease and the veto may pull the effective barrier.',
  },
  {
    kind: 'range', key: 'deadband', label: 'deadband', channel: 'physics', section: 'antigravity',
    min: 0.0005, max: 0.02, step: 0.0005, default: AG.deadband,
    hint: 'Snap distance to 0 or 1 — the park guarantee\'s arrival tolerance.',
  },
  // --- the wheel ---
  {
    kind: 'range', key: 'wheelDeltaClamp', label: 'wheel clamp', channel: 'physics', section: 'antigravity',
    min: 0.25, max: 12, step: 0.25, default: AG.wheelDeltaClamp,
    hint: 'Per-EVENT cap in NOTCHES, so a 40-notch momentum fling is worth this much. It used to read '
      + '120 raw deltaY — exactly one notch — and therefore clamped nothing.',
  },
  {
    kind: 'range', key: 'kickGain', label: 'kick gain', channel: 'physics', section: 'antigravity',
    min: 0, max: 20, step: 0.5, default: AG.kickGain,
    hint: 'Charge multiplier added per notch — how hard a push expels the neighbourhood.',
  },
  {
    kind: 'range', key: 'kickMax', label: 'kick max', channel: 'physics', section: 'antigravity',
    min: 0, max: 40, step: 1, default: AG.kickMax,
    hint: 'Kick saturation: chargeMul never exceeds 1 + this (19 ⇒ up to 20x the in-mode charge).',
  },
  {
    kind: 'range', key: 'kickDecay', label: 'kick decay', channel: 'physics', section: 'antigravity',
    min: 0.85, max: 0.98, step: 0.005, default: AG.kickDecay,
  },
  // --- the two picture signals ---
  {
    kind: 'range', key: 'apparentEase', label: 'apparent ease', channel: 'physics', section: 'antigravity',
    min: 0, max: 1, step: 0.05, default: AG.apparentEase,
    hint: 'How much a host that already fills the screen lowers its own barrier. 0 ignores apparent size.',
  },
  {
    kind: 'range', key: 'apparentRef', label: 'apparent ref', channel: 'physics', section: 'antigravity',
    min: 0.1, max: 1.5, step: 0.05, default: AG.apparentRef,
    hint: 'Â = 1 when a host\'s disk radius reaches this fraction of the viewport\'s short side.',
  },
  {
    kind: 'range', key: 'roomVeto', label: 'room veto', channel: 'physics', section: 'antigravity',
    min: 0, max: 1, step: 0.05, default: AG.roomVeto,
    hint: 'How hard a neighbourhood that has not budged resists further opening. 0 = no veto.',
  },
  // --- the geometry (a change here rebuilds the picture) ---
  {
    kind: 'range', key: 'orbitCapacity', label: 'seats per ring', channel: 'structural', section: 'antigravity',
    min: 3, max: 14, step: 1, default: AG.orbitCapacity,
    hint: 'Before the "+N more" remainder takes over. Clamped to [2, 14] by orbit.ts whatever is set.',
  },
  {
    kind: 'range', key: 'orbitDepth', label: 'pack depth', channel: 'structural', section: 'antigravity',
    min: 1, max: 4, step: 1, default: AG.orbitDepth,
    hint: 'Levels below a node that contribute to its packed footprint.',
  },
  {
    kind: 'range', key: 'ringPad', label: 'pack gap', channel: 'structural', section: 'antigravity',
    min: 1.0, max: 2.0, step: 0.05, default: AG.ringPad,
    hint: 'Area-packing slack in a host\'s own footprint.',
  },
  {
    kind: 'select', key: 'orbitRank', label: 'seat ranking', channel: 'structural', section: 'antigravity',
    options: [{ value: 'size' }, { value: 'degree' }], default: AG.orbitRank,
    hint: 'What earns a seat when a parent has more children than a ring holds.',
  },
  // --- the field ---
  {
    kind: 'range', key: 'ring', label: 'ring radius', channel: 'physics', section: 'antigravity',
    min: 1.0, max: 2.5, step: 0.05, default: AG.ring,
    hint: 'Ring radius as a multiple of the host disk. Raised per picture to the widest orbit\'s own '
      + 'floor (mode.ts effectiveRing), so a low value may not move anything.',
  },
  {
    kind: 'range', key: 'radialStrength', label: 'radial pull', channel: 'physics', section: 'antigravity',
    min: 0.1, max: 1.0, step: 0.05, default: AG.radialStrength,
    hint: 'How hard a seat is held at its slot on the ring.',
  },
  // --- the gesture surface ---
  {
    kind: 'range', key: 'wheelStageSlop', label: 'wheel slop', channel: 'physics', section: 'antigravity',
    min: 0, max: 64, step: 1, default: AG.wheelStageSlop,
    hint: 'How far from a disk a wheel still counts as aimed at it, in px. 0 requires a hit.',
  },
  {
    kind: 'toggle', key: 'dragNodes', label: 'drag nodes', channel: 'physics', section: 'antigravity',
    default: AG.dragNodes,
    hint: 'Off (the default): every press-drag pans the camera. On: a press-drag moves the node.',
  },
  // --- the camera section ---
  {
    kind: 'toggle', key: 'autoFrame', label: 'auto frame', channel: 'physics', section: 'camera',
    default: AG.autoFrame,
    hint: 'Off (the default): the frame is pinned once at entry and never re-aimed or eased — pushes '
      + 'may shove content off-screen and you pan to it. On: the ladder\'s breathing frame is back.',
  },
  {
    kind: 'range', key: 'zoom', label: 'entry zoom', channel: 'physics', section: 'camera',
    min: 0.5, max: 2.5, step: 0.05, default: AG.zoom,
    hint: 'Sigma ratio applied ONCE when the mode opens: 1 = the pinned frame exactly, >1 zoomed OUT '
      + '(1.1 = ~10% margin for pushes), <1 zoomed IN. Never re-applied while in-mode.',
  },
]

// ---- THE LABELS SECTION ---------------------------------------------------------------------------
// The screen-space label-budget competition (lib/labelFlex.ts labelFlexParams / sage/field/altitude
// flex.ts FlexSet). Visible whatever the mode — flex runs in every picture — and on the 'render'
// channel: nothing here touches ForceParams or AntigravityView, only GraphView's per-frame read of
// its own props mirror. Every default is LABEL_FLEX_LEVER_DEFAULTS or the two view-mode budgets,
// asserted in leverSchema.test.ts so this cannot drift from the landed constants labelFlex.ts owns.

export interface RenderLeverValues {
  /** How many labels the data view's competition may admit. */
  labelBudgetData: number
  /** Same, for the schema view. */
  labelBudgetSchema: number
  /** basisWorld = pinned frame span / this — see labelFlex.ts labelFlexParams for why the choice
   *  cancels the graph's own scale out of the allocation. */
  labelBasisDivisor: number
  /** Presence fade band, in px: labels are gone at fadeLo, fully in by fadeHi. */
  labelFadeLo: number
  labelFadeHi: number
  /** Allocation ceiling, in px — a label never claims more than this. */
  labelMaxPx: number
  /** Live-set score discount for an incumbent (flex.ts sticky) — how much closer a challenger has
   *  to be to steal a slot. 0 locks the set, 1 removes the hysteresis entirely. */
  labelSticky: number
  /** Viewport cull margin, in px, before a node cannot be a label candidate at all. */
  labelCullMargin: number
}

export const RENDER_LEVER_SCHEMA: LeverSchema<RenderLeverValues> = [
  {
    kind: 'range', key: 'labelBudgetData', label: 'label budget (data)', channel: 'render', section: 'labels',
    min: 0, max: 30, step: 1, default: LABEL_BUDGET_DATA_DEFAULT,
    hint: 'How many labels the screen-space competition may admit in the data view. 0 turns labels off.',
  },
  {
    kind: 'range', key: 'labelBudgetSchema', label: 'label budget (schema)', channel: 'render', section: 'labels',
    min: 0, max: 40, step: 1, default: LABEL_BUDGET_SCHEMA_DEFAULT,
    hint: 'Same, for the schema view — fewer nodes, more room per label.',
  },
  {
    kind: 'range', key: 'labelBasisDivisor', label: 'label basis divisor', channel: 'render', section: 'labels',
    min: 5, max: 200, step: 1, default: LABEL_FLEX_LEVER_DEFAULTS.basisDivisor,
    hint: 'basisWorld = pinned frame span / this. Larger divisor -> smaller allocation -> labels fade '
      + 'out sooner as the camera pulls back.',
  },
  {
    kind: 'range', key: 'labelFadeLo', label: 'label fade lo', channel: 'render', section: 'labels',
    min: 1, max: 100, step: 1, default: LABEL_FLEX_LEVER_DEFAULTS.fadeLo,
    hint: 'Allocation (px) below which every label is gone.',
  },
  {
    kind: 'range', key: 'labelFadeHi', label: 'label fade hi', channel: 'render', section: 'labels',
    min: 2, max: 200, step: 1, default: LABEL_FLEX_LEVER_DEFAULTS.fadeHi,
    hint: 'Allocation (px) at and above which every admitted label is at full presence.',
  },
  {
    kind: 'range', key: 'labelMaxPx', label: 'label max px', channel: 'render', section: 'labels',
    min: 20, max: 800, step: 10, default: LABEL_FLEX_LEVER_DEFAULTS.maxPx,
    hint: 'Allocation ceiling — a label never claims more than this many px, however far in the '
      + 'camera zooms.',
  },
  {
    kind: 'range', key: 'labelSticky', label: 'label sticky', channel: 'render', section: 'labels',
    min: 0, max: 1, step: 0.05, default: LABEL_FLEX_LEVER_DEFAULTS.sticky,
    hint: 'How much closer a challenger has to be to steal an incumbent\'s label slot. 0 locks the '
      + 'set once budget is spent; 1 removes the hysteresis and the set free-competes every frame.',
  },
  {
    kind: 'range', key: 'labelCullMargin', label: 'label cull margin', channel: 'render', section: 'labels',
    min: 0, max: 400, step: 10, default: LABEL_FLEX_LEVER_DEFAULTS.cullMargin,
    hint: 'How far outside the viewport (px) a node may still be a label candidate.',
  },
]

// ---- THE STYLE SECTION -----------------------------------------------------------------------
// The hover/highlight ring (graph/draw.ts drawNode) — the app's OWN canvas overlay design, not a
// fork parity pin. Every default is DEFAULT_HIGHLIGHT_GEOMETRY, so this cannot drift from the
// constants draw.ts owns (asserted in leverSchema.test.ts, same relationship every other section
// has with its own authority).

export interface HighlightLeverValues {
  /** Glow disc radius beyond the node's own, in world units at the drawn scale. */
  highlightGlowRadius: number
  /** Stroke ring radius beyond the node's own. */
  highlightRingOffset: number
  /** Stroke ring line width. */
  highlightRingWidth: number
}

export const HIGHLIGHT_LEVER_SCHEMA: LeverSchema<HighlightLeverValues> = [
  {
    kind: 'range', key: 'highlightGlowRadius', label: 'highlight glow radius', channel: 'render', section: 'style',
    min: 0, max: 30, step: 1, default: DEFAULT_HIGHLIGHT_GEOMETRY.glowRadius,
    hint: 'How far the soft amber glow extends past a highlighted node\'s own radius. 0 turns the '
      + 'glow off; the ring (below) still draws.',
  },
  {
    kind: 'range', key: 'highlightRingOffset', label: 'highlight ring offset', channel: 'render', section: 'style',
    min: 0, max: 20, step: 1, default: DEFAULT_HIGHLIGHT_GEOMETRY.ringOffset,
    hint: 'How far the stroked ring sits outside a highlighted node\'s own radius.',
  },
  {
    kind: 'range', key: 'highlightRingWidth', label: 'highlight ring width', channel: 'render', section: 'style',
    min: 0.5, max: 12, step: 0.5, default: DEFAULT_HIGHLIGHT_GEOMETRY.ringWidth,
    hint: 'The stroked ring\'s line width.',
  },
]

// THE PLATEAU NODE-SIZE FORMULA (render/nodeSizing.ts) — same section, same channel, and the
// same story as the highlight ring: App's own design choice (not a fork pin, not physics), read
// live through GraphView's `getNodeSize` prop with no rebuild anywhere on the path. Every default
// is NODE_SIZE_LEVER_DEFAULTS, the module's own authority.

export interface NodeSizeLeverValues {
  /** Floor of a real node's drawn radius — degree 0 lands exactly here. */
  nodeSizeMin: number
  /** How much a real node's radius grows from the floor as degree approaches the view's max. */
  nodeSizeRange: number
  /** Floor of a cluster node's drawn radius. */
  clusterSizeBase: number
  /** How hard sqrt(hiddenCount) scales a cluster's radius past its base. */
  clusterSizeScale: number
  /** Ceiling: a cluster's radius never exceeds this. */
  clusterSizeCap: number
}

export const NODE_SIZE_LEVER_SCHEMA: LeverSchema<NodeSizeLeverValues> = [
  {
    kind: 'range', key: 'nodeSizeMin', label: 'node size min', channel: 'render', section: 'style',
    min: 1, max: 20, step: 1, default: NODE_SIZE_LEVER_DEFAULTS.nodeSizeMin,
    hint: 'Drawn radius of a degree-0 node.',
  },
  {
    kind: 'range', key: 'nodeSizeRange', label: 'node size range', channel: 'render', section: 'style',
    min: 0, max: 40, step: 1, default: NODE_SIZE_LEVER_DEFAULTS.nodeSizeRange,
    hint: 'How much radius a node gains, at most, as its degree approaches the view\'s max degree.',
  },
  {
    kind: 'range', key: 'clusterSizeBase', label: 'cluster size base', channel: 'render', section: 'style',
    min: 1, max: 20, step: 1, default: NODE_SIZE_LEVER_DEFAULTS.clusterSizeBase,
    hint: 'Drawn radius of a cluster hiding exactly one member.',
  },
  {
    kind: 'range', key: 'clusterSizeScale', label: 'cluster size scale', channel: 'render', section: 'style',
    min: 0, max: 15, step: 0.5, default: NODE_SIZE_LEVER_DEFAULTS.clusterSizeScale,
    hint: 'How hard sqrt(member count) scales a cluster\'s radius past its base.',
  },
  {
    kind: 'range', key: 'clusterSizeCap', label: 'cluster size cap', channel: 'render', section: 'style',
    min: 10, max: 80, step: 1, default: NODE_SIZE_LEVER_DEFAULTS.clusterSizeCap,
    hint: 'Ceiling on a cluster\'s drawn radius, however many members it hides.',
  },
]

/** The whole 'style' section, both sources concatenated — what the panel actually renders under
 *  one "Style" heading (LeverPanel groups by `section`, so one schema array with two authorities
 *  reads as one list). */
export const STYLE_LEVER_SCHEMA: LeverSchema<HighlightLeverValues & NodeSizeLeverValues> = [
  ...HIGHLIGHT_LEVER_SCHEMA,
  ...NODE_SIZE_LEVER_SCHEMA,
]

/** Every knob the app holds as one flat object — App's `levers` state. */
export type LeverValues =
  ForceLeverValues & AntigravityLevers & RenderLeverValues & HighlightLeverValues & NodeSizeLeverValues

/** All five schemas, in panel order. `defaultsOf` over this is App's initial lever state. */
export const ALL_LEVER_SCHEMA: LeverSchema<LeverValues> = [
  ...FORCE_LEVER_SCHEMA,
  ...ANTIGRAVITY_LEVER_SCHEMA,
  ...RENDER_LEVER_SCHEMA,
  ...HIGHLIGHT_LEVER_SCHEMA,
  ...NODE_SIZE_LEVER_SCHEMA,
]

/** The sim-channel keys, for the layoutParams merge. Derived, so it cannot drift from the schema. */
export const SIM_LEVER_KEYS: readonly (keyof ForceLeverValues)[] = FORCE_LEVER_SCHEMA
  .filter(lever => lever.channel === 'sim')
  .map(lever => lever.key)
