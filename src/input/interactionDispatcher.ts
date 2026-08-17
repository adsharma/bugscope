// Interaction dispatcher — a port of `bindEventHandlers` (sigma.ts:401-561) as an owned class.
//
// E3 module rule: input/* must not import React, the browser sigma root, or the DOM beyond the
// injected element. This class wires ONE captor (the mouse captor; the touch captor arrives in
// E3 session 2) + the pickCache into THOSE typed events the app consumes
// (`enterNode/leaveNode/enterEdge/leaveEdge/enterStage/leaveStage`, `clickNode/clickStage/...`,
// `rightClick*`/`doubleClick*`/`down*`/`up*`, `moveBody`), with the sigmaDefaultPrevented
// ordering and the node>edge>stage precedence intact.
//
// SIGMA'S PICKING IS REPLACED: bindEventHandlers' `getNodeAtPosition`/`getEdgeAtPoint`
// (sigma.ts:424/:442/:509/:511) become `pickCache.nodeAt/edgeAt`. Everything else is the fork's
// hover machine, re-typed over our event payloads.
//
// Divergence from the plan's "container + captors in": the dispatcher itself never touches the
// container — bindEventHandlers only ever reads captor events and the picking methods — so the
// constructor takes the captor + pickCache + the highlight-dirty callback. The container is the
// captor's own concern.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import { cleanMouseCoords, TypedEmitter } from './captorUtils.ts'
import type { MouseCoordsLike, TouchCoordsLike } from './captorUtils.ts'
import type { MouseCaptor } from './mouseCaptor.ts'
import type { TouchCaptor } from './touchCaptor.ts'
import type { PickCache } from './pickCache.ts'

// ---------------------------------------------------------------------------------------------
// Event payload types — the sigma.ts SigmaNodeEventPayload/SigmaEdgeEventPayload shape.
//
// RETAINED FORK NAMES (E6, deliberate — same rationale as `sigmaDefaultPrevented` in
// captorUtils.ts): these four type names and the `preventSigmaDefault` member ARE the event
// contract's vocabulary, shared verbatim by the captors, this dispatcher and every app binding.
// The fork is gone, but the contract is not, and renaming it would un-anchor the port from the
// citations that prove it faithful without changing a single byte of behaviour.
// ---------------------------------------------------------------------------------------------

export interface SigmaBaseEventPayload {
  event: MouseCoordsLike
  preventSigmaDefault(): void
}
export interface SigmaNodeEventPayload extends SigmaBaseEventPayload {
  node: string
}
export interface SigmaEdgeEventPayload extends SigmaBaseEventPayload {
  edge: string
}
export type SigmaStageEventPayload = SigmaBaseEventPayload

export type DispatcherInteraction = 'click' | 'rightClick' | 'doubleClick' | 'wheel' | 'down' | 'up'

type InteractionNodeEvents = {
  [E in DispatcherInteraction as `${E}Node`]: (payload: SigmaNodeEventPayload) => void
}
type InteractionEdgeEvents = {
  [E in DispatcherInteraction as `${E}Edge`]: (payload: SigmaEdgeEventPayload) => void
}
type InteractionStageEvents = {
  [E in DispatcherInteraction as `${E}Stage`]: (payload: SigmaStageEventPayload) => void
}

/** The dispatch event surface. App bindings consume exactly these names (re-pointed from
 *  `renderer.on(...)`). */
export interface DispatcherEvents
  extends InteractionNodeEvents, InteractionEdgeEvents, InteractionStageEvents {
  enterNode(payload: SigmaNodeEventPayload): void
  leaveNode(payload: SigmaNodeEventPayload): void
  enterEdge(payload: SigmaEdgeEventPayload): void
  leaveEdge(payload: SigmaEdgeEventPayload): void
  enterStage(payload: SigmaStageEventPayload): void
  leaveStage(payload: SigmaStageEventPayload): void
  moveBody(payload: SigmaStageEventPayload): void
}

/**
 * The dispatcher. Owns the hovered node/edge state until the touch captor (session 2) extends it;
 * the `highlight-dirty` notification is the app's repaint hook (in GraphView that is the
 * scheduleHighlightedNodesRender redirect: set the flag + wake the loop).
 *
 * HOVER RESOLVES IN THE FRAME, NOT AT EVENT TIME (the hot-path diet, T1) — a DELIBERATE,
 * DOCUMENTED BEHAVIOUR CHANGE, sanctioned by the same ≤1-frame record-and-wake contract every
 * other input in this app already lives under.
 *
 * WHAT MOVED. `handleMove` used to run the whole hover state machine synchronously inside the
 * mousemove dispatch, which meant a full node scan AND a full edge scan (15k + 43k items at the
 * "thicc" fixture) per pointer event — and then the frame's own precompute scanned again at the
 * very same position moments later, because `precompute()` forced a compute instead of consulting
 * the answer the event had just cached. Two complete picks per pointer move, three when two
 * mousemoves landed in one frame.
 *
 * WHAT IT IS NOW. `handleMove` is O(1): it records the pointer and asks the host to wake the loop.
 * The frame calls `resolveHover(px, py)` exactly once per tick with the pick the frame computed,
 * and THAT drives the machine. Every emission — `enterNode`/`leaveNode`/`enterEdge`/`leaveEdge`,
 * the leave-before-enter ordering on a direct node-to-node hop, the node > edge precedence — is
 * byte-identical; only the moment it fires moved, from "inside the mousemove" to "inside the next
 * frame".
 *
 * THE LATENCY IS UNCHANGED IN PRACTICE. The old path emitted at event time but only SET A FLAG and
 * woke the loop; the highlight was painted by the following frame. The new path emits from that
 * same frame, before its repaint. The ring and the hover label appear on exactly the frame they
 * appeared on before.
 *
 * PARKING IS UNCHANGED. `handleMove` wakes the loop only when the pointer actually MOVED, so a
 * stationary pointer over a parked graph still holds nothing awake; and a frame whose pick found no
 * change emits nothing, sets no flag, and lets the park proceed.
 *
 * THE SYNCHRONOUS PATH SURVIVES FOR PRESS/CLICK. `createInteractionListener` still resolves
 * on the spot through `pickCache.nodeAt/edgeAt` (cache-served when fresh, computed on miss) —
 * `downNode` gates the drag machine and cannot wait a frame, and clicks are rare enough that an
 * occasional miss costs nothing.
 */
export class InteractionDispatcher extends TypedEmitter<DispatcherEvents> {
  hoveredNode: string | null = null
  hoveredEdge: string | null = null

  private readonly mouseCaptor: MouseCaptor
  private readonly touchCaptor?: TouchCaptor
  private readonly pickCache: PickCache
  private readonly onHighlightDirty: () => void
  private readonly onPointerMoved: () => void
  /** The latest pointer, recorded by `handleMove` and consumed by the frame. Reused object — the
   *  O(1) rule for event-rate handlers extends to not allocating in them. */
  private readonly pointer = { x: 0, y: 0, seen: false, moved: false }
  /** The event the frame's emissions are stamped with: the last move's cleaned coordinates. Kept
   *  so a frame-time `enterNode` payload carries the same `event` shape the event-time one did. */
  private lastMoveEvent: MouseCoordsLike | null = null

  constructor(
    mouseCaptor: MouseCaptor,
    pickCache: PickCache,
    onHighlightDirty: () => void,
    touchCaptor?: TouchCaptor,
    /** "The pointer moved" — the frame's wake. Defaults to the highlight-dirty callback so an
     *  existing two-argument construction keeps waking on a move. */
    onPointerMoved?: () => void,
  ) {
    super()
    this.mouseCaptor = mouseCaptor
    this.touchCaptor = touchCaptor
    this.pickCache = pickCache
    this.onHighlightDirty = onHighlightDirty
    this.onPointerMoved = onPointerMoved ?? onHighlightDirty

    mouseCaptor.on('mousemove', this.handleMove)
    mouseCaptor.on('mousemovebody', this.handleMoveBody)
    mouseCaptor.on('click', this.handleClick)
    mouseCaptor.on('rightClick', this.handleRightClick)
    mouseCaptor.on('doubleClick', this.handleDoubleClick)
    mouseCaptor.on('wheel', this.handleWheel)
    mouseCaptor.on('mousedown', this.handleDown)
    mouseCaptor.on('mouseup', this.handleUp)
    mouseCaptor.on('mouseleave', this.handleLeave)
    mouseCaptor.on('mouseenter', this.handleEnter)

    // Touch wiring — the fork's bindEventHandlers touch table (sigma.ts:545-551).
    if (touchCaptor) {
      touchCaptor.on('touchdown', this.handleDown)
      touchCaptor.on('touchdown', this.handleMove)
      touchCaptor.on('touchup', this.handleUp)
      touchCaptor.on('touchmove', this.handleMove)
      touchCaptor.on('tap', this.handleClick)
      touchCaptor.on('doubletap', this.handleDoubleClick)
      touchCaptor.on('touchmove', this.handleMoveBody)
    }
  }

  /** Remove every listener registered on the mouse (+ optional touch) captor. Call alongside the
   *  captors' own kill() (a StrictMode re-mount must not double-fire). */
  kill(): void {
    const c = this.mouseCaptor
    c.removeListener('mousemove', this.handleMove)
    c.removeListener('mousemovebody', this.handleMoveBody)
    c.removeListener('click', this.handleClick)
    c.removeListener('rightClick', this.handleRightClick)
    c.removeListener('doubleClick', this.handleDoubleClick)
    c.removeListener('wheel', this.handleWheel)
    c.removeListener('mousedown', this.handleDown)
    c.removeListener('mouseup', this.handleUp)
    c.removeListener('mouseleave', this.handleLeave)
    c.removeListener('mouseenter', this.handleEnter)

    const t = this.touchCaptor
    if (t) {
      t.removeListener('touchdown', this.handleDown)
      t.removeListener('touchdown', this.handleMove)
      t.removeListener('touchup', this.handleUp)
      t.removeListener('touchmove', this.handleMove)
      t.removeListener('tap', this.handleClick)
      t.removeListener('doubletap', this.handleDoubleClick)
      t.removeListener('touchmove', this.handleMoveBody)
    }
  }

  // --- handlers -------------------------------------------------------------------------------

  // The pointer recorder — what `handleMove` became. O(1) by construction: two number writes, a
  // moved test, and (only when the pointer actually moved) the host's wake. NOTHING resolves here.
  private handleMove = (e: MouseCoordsLike | TouchCoordsLike): void => {
    const event = cleanMouseCoords(e)
    this.lastMoveEvent = event
    const pointer = this.pointer
    if (pointer.seen && pointer.x === event.x && pointer.y === event.y) return
    pointer.x = event.x
    pointer.y = event.y
    pointer.seen = true
    pointer.moved = true
    // The wake condition is "the pointer moved", which is exactly what it always was — the old
    // path woke through onHighlightDirty on an enter/leave, and through GraphView's own pointer
    // recorder for the precompute. A stationary pointer still wakes nothing.
    this.onPointerMoved()
  }

  /** The latest recorded pointer, or null if the pointer has never been over the stage. The frame
   *  reads this to know where to pick. */
  getPointer(): { x: number; y: number } | null {
    return this.pointer.seen ? this.pointer : null
  }

  /** Did the pointer move since the last `resolveHover`? The frame's wake bookkeeping reads it. */
  get pointerMoved(): boolean {
    return this.pointer.moved
  }

  /**
   * THE HOVER MACHINE — port of sigma.ts handleMove (:419-447), now driven by the FRAME instead of
   * the mousemove. The node > edge precedence and the leave-then-enter-on-direct-node-hop
   * semantics are the fork's, unchanged; so are the event names, the payload shape and the
   * ordering. `node`/`edge` are the frame's one pick at the frame's pointer.
   *
   * Returns whether anything was emitted, so the frame can tell a hover change (which owes a
   * repaint) from a no-op (which must not hold the loop awake).
   */
  resolveHover(node: string | null, edge: string | null): boolean {
    this.pointer.moved = false
    const event = this.lastMoveEvent
    if (!event) return false
    const baseEvent = {
      event,
      preventSigmaDefault(): void {
        event.preventSigmaDefault()
      },
    }

    // `node` is already null for a HIDDEN node (pickNodeAt skips size <= 0), so the fork's
    // `!this.nodeDataCache[nodeToHover].hidden` guard (sigma.ts:424) is absorbed by the pick.
    if (node && this.hoveredNode !== node) {
      // Handling passing from one node to the other directly
      if (this.hoveredNode) this.emit('leaveNode', { ...baseEvent, node: this.hoveredNode })
      this.hoveredNode = node
      this.emit('enterNode', { ...baseEvent, node })
      this.onHighlightDirty()
      return true
    }

    // Checking if the hovered node is still hovered
    if (this.hoveredNode && node !== this.hoveredNode) {
      const left = this.hoveredNode
      this.hoveredNode = null
      this.emit('leaveNode', { ...baseEvent, node: left })
      this.onHighlightDirty()
      return true
    }

    // Edge events. This app pinned enableEdgeEvents: true in the fork's settings object, so the
    // fork's `if (this.settings.enableEdgeEvents)` gate (sigma.ts:440) is always open here.
    const edgeToHover = this.hoveredNode ? null : edge
    if (edgeToHover !== this.hoveredEdge) {
      if (this.hoveredEdge) this.emit('leaveEdge', { ...baseEvent, edge: this.hoveredEdge })
      if (edgeToHover) this.emit('enterEdge', { ...baseEvent, edge: edgeToHover })
      this.hoveredEdge = edgeToHover
      return true
    }
    return false
  }

  // moveBody relay — port of sigma.ts handleMoveBody (:450-460). Fires on every document
  // mousemove (the captor's `mousemovebody` is *always* emitted; `mousemove` is the container-
  // gated one), so a drag works even with the pointer off the container.
  private handleMoveBody = (e: MouseCoordsLike | TouchCoordsLike): void => {
    const event = cleanMouseCoords(e)
    this.emit('moveBody', {
      event,
      preventSigmaDefault(): void {
        event.preventSigmaDefault()
      },
    })
  }

  // Stage leave — port of sigma.ts handleLeave (:462-488). NOTE: like the fork, this does NOT
  // clear hoveredNode/hoveredEdge; the next mousemove self-corrects (the leave-then-re-enter
  // case resolves there).
  //
  // It DOES retire the recorded pointer. With hover resolving in the frame, a pointer left sitting
  // at its last on-stage coordinate would have the very next frame re-pick the node this leave just
  // emitted a `leaveNode` for and enter it again, with the cursor nowhere near the stage. No
  // pointer, no pick: the frame skips the hover machine entirely until a real move arrives.
  private handleLeave = (e: MouseCoordsLike | TouchCoordsLike): void => {
    this.pointer.seen = false
    this.pointer.moved = false
    const event = cleanMouseCoords(e)
    const baseEvent = {
      event,
      preventSigmaDefault(): void {
        event.preventSigmaDefault()
      },
    }
    if (this.hoveredNode) {
      this.emit('leaveNode', { ...baseEvent, node: this.hoveredNode })
      this.onHighlightDirty()
    }
    if (this.hoveredEdge) {
      this.emit('leaveEdge', { ...baseEvent, edge: this.hoveredEdge })
      this.onHighlightDirty()
    }
    this.emit('leaveStage', { ...baseEvent })
  }

  // Stage enter — port of sigma.ts handleEnter (:490-503).
  private handleEnter = (e: MouseCoordsLike | TouchCoordsLike): void => {
    const event = cleanMouseCoords(e)
    const baseEvent = {
      event,
      preventSigmaDefault(): void {
        event.preventSigmaDefault()
      },
    }
    this.emit('enterStage', { ...baseEvent })
  }

  // Interaction listeners — port of sigma.ts createInteractionListener (:506-524) + the wiring
  // (:541-550). Node > edge > stage precedence; the interaction is the captor's already-
  // prevention-checked event (the captor emits click only when not a drag, etc.).
  private createInteractionListener(interaction: DispatcherInteraction): (e: MouseCoordsLike | TouchCoordsLike) => void {
    return (e): void => {
      const event = cleanMouseCoords(e)
      const baseEvent = {
        event,
        preventSigmaDefault: () => {
          event.preventSigmaDefault()
        },
      }
      const nodeAtPosition = this.pickCache.nodeAt(event.x, event.y)
      if (nodeAtPosition)
        return this.emit(`${interaction}Node`, { ...baseEvent, node: nodeAtPosition }) as unknown as void
      const edge = this.pickCache.edgeAt(event.x, event.y)
      if (edge) return this.emit(`${interaction}Edge`, { ...baseEvent, edge }) as unknown as void
      return this.emit(`${interaction}Stage`, baseEvent) as unknown as void
    }
  }

  private readonly handleClick = this.createInteractionListener('click')
  private readonly handleRightClick = this.createInteractionListener('rightClick')
  private readonly handleDoubleClick = this.createInteractionListener('doubleClick')
  private readonly handleWheel = this.createInteractionListener('wheel')
  private readonly handleDown = this.createInteractionListener('down')
  private readonly handleUp = this.createInteractionListener('up')
}