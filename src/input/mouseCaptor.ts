// Mouse captor — a verbatim port of the fork's `core/captors/mouse.ts` (366 lines), with ONE
// structural change: the `renderer: Sigma` dependency becomes a narrow injected `CaptorPort`.
//
// E3 module rule (docs/sigma-ectomy-plan.md Part 7): `input/*` must not import React, the browser
// sigma root, or the DOM beyond the injected element. It must be node-testable with a stubbed
// EventTarget-like container and `vi.useFakeTimers()`.
//
// What the mouse captor actually touches on the fork's renderer (line-for-line, so the port is
// exactly this):
//   - renderer.getCamera()             -> getState / setState / animate / getBoundedRatio
//   - renderer.viewportToFramedGraph   -> the pan offset in handleMove (mouse.ts:272, 275)
//   - renderer.getViewportZoomedState  -> wheel + double-click zoom targets (mouse.ts:348, 163)
// `getDimensions`/`getStagePadding` are on the port for the touch captor (E3 session 2) and for
// the owning wiring; the mouse captor itself never reads them.
//
// The `hideEdgesOnMove` branch is DROPPED (never enabled — the app pinned hideEdgesOnMove: false
// in the fork's settings object, and the plan's Part 3 "Deleted, no successor" list names
// hideEdges/LabelsOnMove). That removes the release-time refresh-if-hideEdges block
// (mouse.ts:228-233) and the renderer.getSetting('hideEdgesOnMove') read at mouse.ts:231.
//
// The feel constants come from src/render/settings.ts (Part 2 table row citations): every number
// in this file was previously `this.settings.*` reading SIGMA's DEFAULT_SETTINGS; it now reads
// the identical pinned constant from the seam.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import {
  DOUBLE_CLICK_ZOOMING_RATIO,
  DOUBLE_CLICK_ZOOMING_DURATION_MS,
  DOUBLE_CLICK_ZOOM_EASING,
  DOUBLE_CLICK_TIMEOUT_MS,
  DRAG_TIMEOUT_MS,
  DRAGGED_EVENTS_TOLERANCE,
  INERTIA_RATIO,
  INERTIA_DURATION_MS,
  INERTIA_EASING,
  WHEEL_ZOOMING_RATIO,
  WHEEL_ZOOM_DURATION_MS,
  WHEEL_ZOOM_EASING,
} from '../render/settings.ts'
import {
  type CameraStateLike,
  type ContainerLike,
  type CoordinatesLike,
  getMouseCoords,
  getPosition,
  getWheelCoords,
  getWheelDelta,
  type DimensionsLike,
  type MouseCoordsLike,
  TypedEmitter,
  type WheelCoordsLike,
} from './captorUtils.ts'

// ---------------------------------------------------------------------------------------------
// The narrow injected port (the mouse captor's only view of the renderer/camera)
// ---------------------------------------------------------------------------------------------

/** The camera-like object the port hands the captor. Structurally satisfied by the fork's Camera
 *  (and by its owned successor in E4). */
export interface CameraLike {
  getState(): CameraStateLike
  getPreviousState(): CameraStateLike | null
  setState(state: Partial<CameraStateLike>): unknown
  animate(state: Partial<CameraStateLike>, opts: { easing?: string; duration: number }, callback?: () => void): void | Promise<void>
  getBoundedRatio(ratio: number): number
  /** The fork's camera.enabledZooming — the wheel gate (mouse.ts:322). */
  enabledZooming?: boolean
}

/** The whole surface a captor consumes from its owning renderer. Constructed in GraphView
 *  over the live sigma renderer (delegating viewportToFramedGraph / getViewportZoomedState /
 *  getCamera / getDimensions to the fork's own methods so feel is byte-identical) and, after E5,
 *  over the owned GraphRenderer. */
export interface CaptorPort {
  getCamera(): CameraLike
  /** The touch captor uses the override form `viewportToFramedGraph(point, { cameraState })`
   *  (touch.ts assertion) — the second argument is optional so the mouse captor never pays for it. */
  viewportToFramedGraph(point: CoordinatesLike, override?: { cameraState: CameraStateLike }): CoordinatesLike
  getViewportZoomedState(pos: CoordinatesLike, ratio: number): CameraStateLike
  getDimensions(): DimensionsLike
  /** The fork reads this as renderer.getSetting('stagePadding') (touch.ts:242). */
  getStagePadding(): number
}

// ---------------------------------------------------------------------------------------------
// Settings — kept as a shape so the captor keeps the fork's `setSettings` API; the DEFAULTS are
// pinned from src/render/settings.ts.
// ---------------------------------------------------------------------------------------------

export const MOUSE_SETTINGS_KEYS = [
  'doubleClickTimeout',
  'doubleClickZoomingDuration',
  'doubleClickZoomingRatio',
  'dragTimeout',
  'draggedEventsTolerance',
  'inertiaDuration',
  'inertiaRatio',
  'zoomDuration',
  'zoomingRatio',
] as const

export type MouseSettings = {
  doubleClickTimeout: number
  doubleClickZoomingDuration: number
  doubleClickZoomingRatio: number
  dragTimeout: number
  draggedEventsTolerance: number
  inertiaDuration: number
  inertiaRatio: number
  zoomDuration: number
  zoomingRatio: number
}

/** The fork's DEFAULT_MOUSE_SETTINGS (mouse.ts:29-38), sourced from the Part 2 pinned constants
 *  instead of SIGMA's DEFAULT_SETTINGS. */
export const DEFAULT_MOUSE_SETTINGS: MouseSettings = {
  doubleClickTimeout: DOUBLE_CLICK_TIMEOUT_MS,
  doubleClickZoomingDuration: DOUBLE_CLICK_ZOOMING_DURATION_MS,
  doubleClickZoomingRatio: DOUBLE_CLICK_ZOOMING_RATIO,
  dragTimeout: DRAG_TIMEOUT_MS,
  draggedEventsTolerance: DRAGGED_EVENTS_TOLERANCE,
  inertiaDuration: INERTIA_DURATION_MS,
  inertiaRatio: INERTIA_RATIO,
  zoomDuration: WHEEL_ZOOM_DURATION_MS,
  zoomingRatio: WHEEL_ZOOMING_RATIO,
}

/**
 * Event types — verbatim from the fork (mouse.ts:42-54).
 */
export type MouseCaptorEvents = {
  click(coordinates: MouseCoordsLike): void
  rightClick(coordinates: MouseCoordsLike): void
  doubleClick(coordinates: MouseCoordsLike): void
  mouseup(coordinates: MouseCoordsLike): void
  mousedown(coordinates: MouseCoordsLike): void
  mousemove(coordinates: MouseCoordsLike): void
  mousemovebody(coordinates: MouseCoordsLike): void
  mouseleave(coordinates: MouseCoordsLike): void
  mouseenter(coordinates: MouseCoordsLike): void
  wheel(coordinates: WheelCoordsLike): void
}

/**
 * MouseCaptor — verbatim port of mouse.ts, with `renderer` replaced by the injected `port`.
 */
export class MouseCaptor extends TypedEmitter<MouseCaptorEvents> {
  // State — every field from mouse.ts:56-75, with the same initial values.
  enabled = true
  draggedEvents = 0
  downStartTime: number | null = null
  lastMouseX: number | null = null
  lastMouseY: number | null = null
  isMouseDown = false
  isMoving = false
  movingTimeout: ReturnType<typeof setTimeout> | null = null
  startCameraState: CameraStateLike | null = null
  clicks = 0
  doubleClickTimeout: ReturnType<typeof setTimeout> | null = null

  currentWheelDirection: -1 | 0 | 1 = 0
  lastWheelTriggerTime?: number

  settings: MouseSettings = DEFAULT_MOUSE_SETTINGS

  private readonly container
  private readonly port

  constructor(container: ContainerLike, port: CaptorPort) {
    super()
    this.container = container
    this.port = port

    // Mount on the same element sigma's own captors used (the mouse overlay), so the fork's
    // `e.target === this.container` rule keeps meaning what it always meant.
    container.addEventListener('click', this.handleClick, { capture: false })
    container.addEventListener('contextmenu', this.handleRightClick, { capture: false })
    container.addEventListener('mousedown', this.handleDown, { capture: false })
    container.addEventListener('wheel', this.handleWheel, { capture: false })
    container.addEventListener('mouseleave', this.handleLeave, { capture: false })
    container.addEventListener('mouseenter', this.handleEnter, { capture: false })

    document.addEventListener('mousemove', this.handleMove, { capture: false })
    document.addEventListener('mouseup', this.handleUp, { capture: false })
  }

  kill(): void {
    const container = this.container
    container.removeEventListener('click', this.handleClick)
    container.removeEventListener('contextmenu', this.handleRightClick)
    container.removeEventListener('mousedown', this.handleDown)
    container.removeEventListener('wheel', this.handleWheel)
    container.removeEventListener('mouseleave', this.handleLeave)
    container.removeEventListener('mouseenter', this.handleEnter)

    document.removeEventListener('mousemove', this.handleMove)
    document.removeEventListener('mouseup', this.handleUp)
  }

  handleClick = (e: MouseEvent): void => {
    if (!this.enabled) return

    this.clicks++

    if (this.clicks === 2) {
      this.clicks = 0
      if (this.doubleClickTimeout !== null) {
        clearTimeout(this.doubleClickTimeout)
        this.doubleClickTimeout = null
      }
      return this.handleDoubleClick(e)
    }

    // BUG-FOR-BUG with mouse.ts:131: the fork does NOT store this timeout id, which makes the
    // clearTimeout at mouse.ts:124 dead code (doubleClickTimeout is never anything but null).
    // Assigning it here would start actually cancelling the reset and change triple-click
    // sequences — so the bare setTimeout stays. Do not "fix" this.
    setTimeout(() => {
      this.clicks = 0
      this.doubleClickTimeout = null
    }, this.settings.doubleClickTimeout)

    // NOTE: this is here to prevent click events on drag
    if (this.draggedEvents < this.settings.draggedEventsTolerance)
      this.emit('click', getMouseCoords(e, this.container))
  }

  handleRightClick = (e: MouseEvent): void => {
    if (!this.enabled) return
    this.emit('rightClick', getMouseCoords(e, this.container))
  }

  handleDoubleClick = (e: MouseEvent): void => {
    if (!this.enabled) return

    e.preventDefault()
    e.stopPropagation()

    const mouseCoords = getMouseCoords(e, this.container)
    this.emit('doubleClick', mouseCoords)

    if (mouseCoords.sigmaDefaultPrevented) return

    // default behavior
    const camera = this.port.getCamera()
    const newRatio = camera.getBoundedRatio(camera.getState().ratio / this.settings.doubleClickZoomingRatio)

    camera.animate(this.port.getViewportZoomedState(getPosition(e, this.container), newRatio), {
      easing: DOUBLE_CLICK_ZOOM_EASING,
      duration: this.settings.doubleClickZoomingDuration,
    })
  }

  handleDown = (e: MouseEvent): void => {
    if (!this.enabled) return

    // We only start dragging on left button
    if (e.button === 0) {
      this.startCameraState = this.port.getCamera().getState()

      const { x, y } = getPosition(e, this.container)
      this.lastMouseX = x
      this.lastMouseY = y

      this.draggedEvents = 0

      this.downStartTime = Date.now()
      this.isMouseDown = true
    }

    this.emit('mousedown', getMouseCoords(e, this.container))
  }

  handleUp = (e: MouseEvent): void => {
    if (!this.enabled || !this.isMouseDown) return

    const camera = this.port.getCamera()
    this.isMouseDown = false

    if (this.movingTimeout !== null) {
      clearTimeout(this.movingTimeout)
      this.movingTimeout = null
    }

    const { x, y } = getPosition(e, this.container)

    const cameraState = camera.getState(),
      previousCameraState = camera.getPreviousState() || { x: 0, y: 0 }

    if (this.isMoving) {
      camera.animate(
        {
          x: cameraState.x + this.settings.inertiaRatio * (cameraState.x - previousCameraState.x),
          y: cameraState.y + this.settings.inertiaRatio * (cameraState.y - previousCameraState.y),
        },
        {
          duration: this.settings.inertiaDuration,
          easing: INERTIA_EASING,
        },
      )
    } else if (this.lastMouseX !== x || this.lastMouseY !== y) {
      camera.setState({
        x: cameraState.x,
        y: cameraState.y,
      })
    }

    this.isMoving = false
    // NOTE: the deferred `draggedEvents` reset (mouse.ts:223-233) survives, but the block that
    // refreshed the renderer when `hideEdgesOnMove` was on is DROPPED (mouse.ts:230-232) — that
    // setting is never enabled in this app, and the owned renderer has no such branch.
    setTimeout(() => {
      this.draggedEvents = 0
    }, 0)
    this.emit('mouseup', getMouseCoords(e, this.container))
  }

  handleMove = (e: MouseEvent): void => {
    if (!this.enabled) return

    const mouseCoords = getMouseCoords(e, this.container)

    // Always trigger a "mousemovebody" event, so that it is possible to develop
    // a drag-and-drop effect that works even when the mouse is out of the
    // container:
    this.emit('mousemovebody', mouseCoords)

    // Only trigger the "mousemove" event when the mouse is actually hovering
    // the container, to avoid weirdly hovering nodes and/or edges when the
    // mouse is not hover the container:
    if (e.target === (this.container as unknown as EventTarget) || e.composedPath()[0] === (this.container as unknown as EventTarget)) {
      this.emit('mousemove', mouseCoords)
    }

    if (mouseCoords.sigmaDefaultPrevented) return

    // Handle the case when "isMouseDown" all the time, to allow dragging the
    // stage while the mouse is not hover the container:
    if (this.isMouseDown) {
      this.isMoving = true
      this.draggedEvents++

      if (this.movingTimeout !== null) {
        clearTimeout(this.movingTimeout)
      }

      this.movingTimeout = setTimeout(() => {
        this.movingTimeout = null
        this.isMoving = false
      }, this.settings.dragTimeout)

      const camera = this.port.getCamera()

      const { x: eX, y: eY } = getPosition(e, this.container)

      const lastMouse = this.port.viewportToFramedGraph({
        x: this.lastMouseX as number,
        y: this.lastMouseY as number,
      })

      const mouse = this.port.viewportToFramedGraph({ x: eX, y: eY })

      const offsetX = lastMouse.x - mouse.x
      const offsetY = lastMouse.y - mouse.y

      const cameraState = camera.getState()

      const x = cameraState.x + offsetX
      const y = cameraState.y + offsetY

      camera.setState({ x, y })

      this.lastMouseX = eX
      this.lastMouseY = eY

      e.preventDefault()
      e.stopPropagation()
    }
  }

  handleLeave = (e: MouseEvent): void => {
    this.emit('mouseleave', getMouseCoords(e, this.container))
  }

  handleEnter = (e: MouseEvent): void => {
    this.emit('mouseenter', getMouseCoords(e, this.container))
  }

  handleWheel = (e: WheelEvent): void => {
    const camera = this.port.getCamera()
    if (!this.enabled || !camera.enabledZooming) return

    const delta = getWheelDelta(e)

    if (!delta) return

    const wheelCoords = getWheelCoords(e, this.container)
    this.emit('wheel', wheelCoords)

    if (wheelCoords.sigmaDefaultPrevented) {
      e.preventDefault()
      e.stopPropagation()
      return
    }

    // Default behavior
    const currentRatio = camera.getState().ratio
    const ratioDiff = delta > 0 ? 1 / this.settings.zoomingRatio : this.settings.zoomingRatio
    const newRatio = camera.getBoundedRatio(currentRatio * ratioDiff)
    const wheelDirection = delta > 0 ? 1 : -1
    const now = Date.now()

    // Exit early without preventing default behavior when ratio doesn't change:
    if (currentRatio === newRatio) return

    e.preventDefault()
    e.stopPropagation()

    // Cancel events that are too close each other and in the same direction:
    if (
      this.currentWheelDirection === wheelDirection &&
      this.lastWheelTriggerTime &&
      now - this.lastWheelTriggerTime < this.settings.zoomDuration / 5
    ) {
      return
    }

    camera.animate(
      this.port.getViewportZoomedState(getPosition(e, this.container), newRatio),
      {
        easing: WHEEL_ZOOM_EASING,
        duration: this.settings.zoomDuration,
      },
      () => {
        this.currentWheelDirection = 0
      },
    )

    this.currentWheelDirection = wheelDirection
    this.lastWheelTriggerTime = now
  }

  setSettings(settings: MouseSettings): void {
    this.settings = settings
  }
}