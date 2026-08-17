// The node-drag state machine, kept out of GraphView so the decisions are testable in a node
// environment (importing the sigma root entry evaluates WebGL2RenderingContext at module scope and
// throws outside a browser). Two fields and five transitions; the interesting part is which
// events are allowed to drive them.
//
// THE PHANTOM DRAG. MouseCaptor.handleDown sets `isMouseDown` only for the LEFT button
// (captors/mouse.ts:172-183) but emits `mousedown` for any button (:185), and handleUp bails out
// unless `isMouseDown` (:189). Sigma turns that `mousedown` into `downNode`, so a RIGHT- or
// middle-click on a node starts a drag that no `mouseup` can ever end — and `moveBody` fires on
// every document mousemove (mouse.ts:246), so from then on the node follows plain hover, forever.
// Gating the move on the captor's own button state is what closes it: the very first move with no
// button down ends the drag instead of continuing it. The same gate also catches a mouseup that
// went missing for any other reason (a native drag, a focus steal, a mouseup over another window).
//
// TOUCH. A touch drag arrives through the TOUCH captor (touchdown -> downNode, touchmove ->
// moveBody), and the MOUSE captor's isMouseDown is false throughout. So the button gate applies to
// mouse-shaped events only: a touch-shaped `original` passes on its own.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

/** The `original` field of a sigma MouseCoords: a DOM MouseEvent for mouse, a TouchEvent for touch. */
export interface PointerOriginLike {
  button?: number
  touches?: unknown
}

export interface DragState {
  /** The node under an active press, or null when nothing is being dragged. */
  readonly nodeId: string | null
  /** Did this press actually move a node? The trailing click is swallowed when it did. */
  readonly moved: boolean
}

export const IDLE_DRAG: DragState = { nodeId: null, moved: false }

/**
 * The d3-force drag energy target. d3's own drag behaviour is
 * `simulation.alphaTarget(0.3).restart()` on start and `alphaTarget(0)` on end: ONE reheat at the
 * start, then alpha decays toward 0.3 and holds there for as long as the drag lasts, so the graph
 * stays responsive without being re-slammed to full energy on every mousemove. This app used to
 * reheat to alpha=1 on every single move (kernel `pin` reheats unconditionally) and again on
 * release (`unpin` likewise), which is maximum energy for the whole gesture and a fresh 300-step
 * cooldown afterwards.
 */
export const DRAG_ALPHA_TARGET = 0.3

/** Is this a touch-shaped event? Duck-typed: TouchEvent is not defined in a node test. */
export function isTouchPointer(original: PointerOriginLike | null | undefined): boolean {
  return !!original && typeof original === 'object' && 'touches' in original
}

/**
 * May this press start a drag? Left button only for a mouse (that is the only button sigma's own
 * captor tracks, so it is the only one that can ever be released); touch has no button and always
 * counts.
 */
export function isPrimaryPointer(original: PointerOriginLike | null | undefined): boolean {
  if (!original) return true
  if (isTouchPointer(original)) return true
  return typeof original.button !== 'number' || original.button === 0
}

/**
 * A press landed. `nodeId` is null when it did not land on a node (stage or edge), which still
 * matters: ANY press clears the moved flag, and that is what stops a stale flag from a previous
 * drag from swallowing a later legitimate click on a node (the click that trails a drag has long
 * since been dispatched by the time the next press arrives).
 */
export function pressDown(nodeId: string | null, original: PointerOriginLike | null | undefined): DragState {
  if (nodeId === null || !isPrimaryPointer(original)) return IDLE_DRAG
  return { nodeId, moved: false }
}

/**
 * May this move event drive the drag? See "THE PHANTOM DRAG" above — a false here is not "skip
 * this event", it is "this drag is over".
 */
export function canDrag(
  state: DragState,
  input: { mouseDown: boolean; original: PointerOriginLike | null | undefined },
): boolean {
  if (!state.nodeId) return false
  if (isTouchPointer(input.original)) return true
  return input.mouseDown
}

/**
 * Is this body-move the user PANNING THE CAMERA? Button down and no node drag in flight — a node
 * drag calls preventSigmaDefault, so the captor never pans for one. The auto-fit that is armed for
 * the current graph's first settle is disarmed on exactly this signal (plus wheel and
 * double-click), because a fit that fires after the user has moved the camera themselves yanks the
 * view out from under them.
 */
export function isCameraPan(state: DragState, mouseDown: boolean): boolean {
  return mouseDown && !state.nodeId
}

/** The drag has moved something: the trailing click is now a drag artefact and gets swallowed. */
export function markMoved(state: DragState): DragState {
  return state.moved ? state : { nodeId: state.nodeId, moved: true }
}

/**
 * The press ended. `moved` deliberately SURVIVES: the click event fires after mouseup, and the
 * click handler is the one consumer that still has to know this gesture was a drag.
 */
export function pressUp(state: DragState): DragState {
  return state.nodeId === null ? state : { nodeId: null, moved: state.moved }
}

/**
 * Drop the moved flag once the trailing click has had its chance — the caller defers this by a
 * task, the same way MouseCaptor.handleUp defers its own `draggedEvents` reset (mouse.ts:223).
 * Without it a drag released on the STAGE leaves the flag set indefinitely, and the next click
 * that arrives without an intervening node press is swallowed for no reason.
 */
export function clearMoved(state: DragState): DragState {
  return state.moved ? { nodeId: state.nodeId, moved: false } : state
}
