// THE FEEL-CHANGE SEAM (docs/sigma-ectomy-plan.md Part 2 + Part 3, E1).
//
// Every pinned gesture/feel constant lives here and nowhere else. If a future session needs the
// wheel to feel different, or the stage padding to change, THIS file is the only place to touch.
// Everything is frozen, so a consumer that tries to mutate a pin fails at runtime instead of
// silently diverging from the seam.
//
// Values are transcribed from the fork at `.deps/sigma.js/packages/sigma/src/`; each pin cites
// its file:line. The Part 2 parity table in docs/sigma-ectomy-plan.md is the authority on WHAT
// is pinned; the citations below are the authority on WHERE each value came from.

// ---------------------------------------------------------------------------------------------
// Rendering geometry (Part 3 pins)
// ---------------------------------------------------------------------------------------------

/** The stage padding in CSS px: the gap the fitted graph keeps from the container edges.
 *  Fork: settings.ts:130 `stagePadding: 30`. Consumed by sigma through the settings object
 *  (SIGMA_SETTINGS.stagePadding) and by every owned projection (viewTransform's frame). */
export const STAGE_PADDING = 30

/** Floor for drawn edge thickness in screen px — the same floor the edge programs and CPU
 *  picking use. Fork: settings.ts:134 `minEdgeThickness: 1.7`. */
export const MIN_EDGE_THICKNESS = 1.7

/** Anti-aliasing feather of the node/edge programs, in px. Fork: settings.ts:135
 *  `antiAliasingFeather: 1`. */
export const ANTI_ALIASING_FEATHER = 1

/** How node sizes and edge thicknesses scale with the camera ratio: size / sqrt(ratio).
 *  Fork: settings.ts:150 `zoomToSizeRatioFunction: Math.sqrt` (the app's `itemSizesReference`
 *  is "screen", settings.ts:151, so scaleSize = size / f(ratio) with no further factor). */
export const ZOOM_TO_SIZE_RATIO: (ratio: number) => number = Math.sqrt

// ---------------------------------------------------------------------------------------------
// Edge/arrow geometry (Part 3 edge program pins)
// ---------------------------------------------------------------------------------------------

/** The edge program's clamped length-to-thickness ratio (arrow head length relative to edge
 *  thickness). Fork: edge-arrow-head/index.ts:34 `lengthToThicknessRatio: 2.5`. */
export const EDGE_ARROW_LENGTH_TO_THICKNESS_RATIO = 2.5

/** The arrow head's wideness-to-thickness ratio (head half-width relative to edge thickness).
 *  Fork: edge-arrow-head/index.ts:35 `widenessToThicknessRatio: 2`. */
export const EDGE_ARROW_WIDENESS_TO_THICKNESS_RATIO = 2

/** Which end of an edge carries the arrow head. Fork: edge-arrow-head/index.ts:33
 *  `extremity: "target"` (DEFAULT_EDGE_ARROW_HEAD_PROGRAM_OPTIONS). */
export const EDGE_ARROW_EXTREMITY = 'target' as const

/** The fallback edge thickness when an edge attribute carries no `size`. Fork:
 *  sigma.ts:97 applyEdgeDefaults `if (!data.size) data.size = 0.5`. */
export const EDGE_DEFAULT_SIZE = 0.5

/** The fallback edge colour when an edge attribute carries no `color`. Fork: settings.ts:120
 *  `defaultEdgeColor: "#ccc"`. */
export const EDGE_DEFAULT_COLOR = '#ccc'

/** The fallback node size when an attribute carries no `size`. Fork: sigma.ts:75 applyNodeDefaults
 *  `if (!data.size) data.size = 2`. */
export const NODE_DEFAULT_SIZE = 2

/** The fallback node colour (also the resolver's unknown-node fallback). Fork: settings.ts:118
 *  `defaultNodeColor: "#999"`. */
export const NODE_DEFAULT_COLOR = '#999'

// ---------------------------------------------------------------------------------------------
// Camera clamps (Part 2 table row "Camera clamps")
// ---------------------------------------------------------------------------------------------

/** The minimum camera ratio (max zoom-in) — camera.ts:114-132 getBoundedRatio/validateState.
 *  App pin (was inline in SigmaGraphView's sigma settings object: minCameraRatio). */
export const MIN_CAMERA_RATIO = 0.03

/** The maximum camera ratio (max zoom-out). App pin (was inline: maxCameraRatio). */
export const MAX_CAMERA_RATIO = 12

/** The default min camera ratio for an owned `Camera` (the app pins 0.03). */
export const CAMERA_DEFAULT_MIN_RATIO = MIN_CAMERA_RATIO

/** The default max camera ratio for an owned `Camera` (the app pins 12). */
export const CAMERA_DEFAULT_MAX_RATIO = MAX_CAMERA_RATIO

// ---------------------------------------------------------------------------------------------
// Label fonts and sizes (Part 3 pins)
// ---------------------------------------------------------------------------------------------

/** Node label font family. Fork: settings.ts:122 `labelFont: "Arial"`. */
export const LABEL_FONT = 'Arial'
/** Node label size in px. Fork: settings.ts:123 `labelSize: 14`. */
export const LABEL_SIZE = 14
/** Node label weight. Fork: settings.ts:124 `labelWeight: "normal"`. */
export const LABEL_WEIGHT = 'normal'
/** Edge label font family. Fork: settings.ts:126 `edgeLabelFont: "Arial"`. */
export const EDGE_LABEL_FONT = 'Arial'
/** Edge label size in px. App override of the fork's 14 (settings.ts:127); was inline in
 *  SigmaGraphView's sigma settings object (edgeLabelSize: 11). */
export const EDGE_LABEL_SIZE = 11
/** Edge label weight. App override of the fork's "normal" (settings.ts:128); was inline
 *  (edgeLabelWeight: '600'). */
export const EDGE_LABEL_WEIGHT = '600'
/** Labels smaller than this rendered size (px) are not drawn by sigma's own label loop. App
 *  override of the fork's 6 (settings.ts:158); was inline (labelRenderedSizeThreshold: 0) so
 *  every candidate the flex competition promotes is actually painted. */
export const LABEL_RENDERED_SIZE_THRESHOLD = 0

/** Horizontal off-screen slack, in CSS px, before a node's label is culled by the label pass.
 *  A label sits to the RIGHT of its node and can be wide, so the fork's x margin is generous.
 *  Fork: sigma.ts:51 `const X_LABEL_MARGIN = 150`. Pinned here per the plan's Part 5 risk note
 *  ("pin X/Y_LABEL_MARGIN values during E4"). */
export const X_LABEL_MARGIN = 150

/** Vertical off-screen slack, in CSS px, before a node's label is culled. Fork: sigma.ts:52
 *  `const Y_LABEL_MARGIN = 50`. */
export const Y_LABEL_MARGIN = 50

// ---------------------------------------------------------------------------------------------
// Wheel zoom (Part 2 table)
// ---------------------------------------------------------------------------------------------

/** Zoom factor per wheel notch: ratio * 1.7 (in) or / 1.7 (out). The delta MAGNITUDE is
 *  ignored — the sign alone chooses the direction (mouse.ts:327-328 uses
 *  `delta > 0 ? 1 / this.settings.zoomingRatio : this.settings.zoomingRatio`).
 *  Fork: settings.ts:143 `zoomingRatio: 1.7`. */
export const WHEEL_ZOOMING_RATIO = 1.7

/** Wheel zoom animation duration, ms. Fork: settings.ts:142 `zoomDuration: 250`;
 *  mouse.ts:348-357 animates with this duration. */
export const WHEEL_ZOOM_DURATION_MS = 250

/** Wheel zoom easing — NOT the camera default. Fork: mouse.ts:349 `easing: "quadraticOut"`. */
export const WHEEL_ZOOM_EASING = 'quadraticOut'

/** Same-direction drop window: two wheel notches closer than this (ms) in the SAME direction
 *  coalesce into one animation. Fork computes it as `this.settings.zoomDuration / 5`
 *  (mouse.ts:341) — 250/5 = 50ms. */
export const WHEEL_DIRECTION_WINDOW_MS = WHEEL_ZOOM_DURATION_MS / 5

/** Wheel delta extraction: `(e.deltaY * -3) / 360` — the deltaY factor, sign-flipped and
 *  normalised. Fork: captors/captor.ts:126 getWheelDelta. */
export const WHEEL_DELTA_Y_FACTOR = -3 / 360

/** Wheel delta extraction, legacy path: `e.detail / -9`. Fork: captors/captor.ts:128. */
export const WHEEL_DELTA_DETAIL_FACTOR = 1 / -9

// ---------------------------------------------------------------------------------------------
// Double-click zoom (Part 2 table)
// ---------------------------------------------------------------------------------------------

/** Double-click zoom: ratio / 2.2. Fork: settings.ts:145 `doubleClickZoomingRatio: 2.2`;
 *  mouse.ts:163. */
export const DOUBLE_CLICK_ZOOMING_RATIO = 2.2

/** Double-click zoom animation duration, ms. Fork: settings.ts:146
 *  `doubleClickZoomingDuration: 200`; mouse.ts:165. */
export const DOUBLE_CLICK_ZOOMING_DURATION_MS = 200

/** Double-click zoom easing. Fork: mouse.ts:164 `easing: "quadraticInOut"`. */
export const DOUBLE_CLICK_ZOOM_EASING = 'quadraticInOut'

/** How long two clicks have to arrive within to count as a double-click, ms. Fork:
 *  settings.ts:144 `doubleClickTimeout: 300`; mouse.ts:133. */
export const DOUBLE_CLICK_TIMEOUT_MS = 300

// ---------------------------------------------------------------------------------------------
// Pan and inertia (Part 2 table)
// ---------------------------------------------------------------------------------------------

/** Pan inertia: on release while still moving, animate to `pos + 3 × (pos − prev)`. Fork:
 *  settings.ts:141 `inertiaRatio: 3`; mouse.ts:206. */
export const INERTIA_RATIO = 3

/** Pan inertia animation duration, ms. Fork: settings.ts:140 `inertiaDuration: 200`;
 *  mouse.ts:210. */
export const INERTIA_DURATION_MS = 200

/** Pan inertia easing. Fork: mouse.ts:211 `easing: "quadraticOut"`. */
export const INERTIA_EASING = 'quadraticOut'

/** How long a held pan keeps the "moving" flag alive after the last move event, ms. Fork:
 *  settings.ts:138 `dragTimeout: 100`; mouse.ts:217. */
export const DRAG_TIMEOUT_MS = 100

/** Click-vs-drag: a click is suppressed once this many draggedEvents have accumulated on the
 *  press. Fork: settings.ts:139 `draggedEventsTolerance: 3`; mouse.ts:136. */
export const DRAGGED_EVENTS_TOLERANCE = 3

// ---------------------------------------------------------------------------------------------
// Touch (Part 2 table)
// ---------------------------------------------------------------------------------------------

/** Tap tolerance in px — a touch moving less than this is a tap, not a pan. Fork:
 *  settings.ts:147 `tapMoveTolerance: 10`. */
export const TAP_MOVE_TOLERANCE = 10

// ---------------------------------------------------------------------------------------------
// Camera animation defaults (Part 2 table row "Camera animate defaults")
// ---------------------------------------------------------------------------------------------

/** The default camera animation duration, ms. Fork: utils/animate.ts:14-17
 *  (ANIMATE_DEFAULTS), spread by camera.ts:184-187. The fit overrides it explicitly. */
export const CAMERA_ANIMATE_DURATION_MS = 150

/** The default camera animation easing. Fork: utils/animate.ts:15 `easing: "quadraticInOut"`. */
export const CAMERA_ANIMATE_EASING = 'quadraticInOut'

/** Zoom-to-fit duration, ms — the app's explicit fit override of the 150ms default (the Part 2
 *  row's parenthetical). Was FIT_DURATION_MS in SigmaGraphView; the camera's animatedReset is
 *  called with this. */
export const FIT_DURATION_MS = 400

// ---------------------------------------------------------------------------------------------
// The sigma settings object (Part 3: "sigma constructed from settings constants")
// ---------------------------------------------------------------------------------------------

/**
 * The static portion of the `new Sigma(...)` settings object, frozen.
 *
 * NO RUNTIME CONSUMERS AS OF E5 — the cutover replaced `new Sigma(...)` with `GraphRenderer`, and
 * every pin this object aggregated is now read directly, by name, by the module that needs it
 * (the captors, the display pipeline, the overlay, the renderer). It survives this phase as the
 * documentary record of what the fork was configured with — several modules still cite it when
 * explaining why a fork branch was dropped ("the app pins hideEdgesOnMove: false") — and as the
 * subject of the settings tests. E6, which deletes the `.deps` fork itself, deletes this too.
 *
 * All keys here match the fork's DEFAULT_SETTINGS (settings.ts:95-167) exactly.
 */
export const SIGMA_SETTINGS = Object.freeze({
  // Rendering geometry
  stagePadding: STAGE_PADDING,
  minEdgeThickness: MIN_EDGE_THICKNESS,
  antiAliasingFeather: ANTI_ALIASING_FEATHER,
  zoomToSizeRatioFunction: ZOOM_TO_SIZE_RATIO,
  itemSizesReference: 'screen',
  // Labels
  labelFont: LABEL_FONT,
  labelSize: LABEL_SIZE,
  labelWeight: LABEL_WEIGHT,
  edgeLabelFont: EDGE_LABEL_FONT,
  edgeLabelSize: EDGE_LABEL_SIZE,
  edgeLabelWeight: EDGE_LABEL_WEIGHT,
  labelRenderedSizeThreshold: LABEL_RENDERED_SIZE_THRESHOLD,
  // Features the app turns on
  allowInvalidContainer: true,
  defaultEdgeType: 'arrow',
  enableEdgeEvents: true,
  renderLabels: true,
  renderEdgeLabels: true,
  hideEdgesOnMove: false,
  hideLabelsOnMove: false,
  labelDensity: 1,
  labelGridCellSize: 100,
  autoRescale: true,
  autoCenter: true,
  zIndex: false,
  enableCameraZooming: true,
  enableCameraPanning: true,
  enableCameraRotation: true,
  cameraPanBoundaries: null,
  // Camera clamps
  minCameraRatio: MIN_CAMERA_RATIO,
  maxCameraRatio: MAX_CAMERA_RATIO,
})
