// Touch captor — a verbatim port of the fork's `core/captors/touch.ts` (324 lines), with the same
// ONE structural change as the mouse captor: `renderer: Sigma` becomes the injected `CaptorPort`.
//
// The fork's touch captor touches on the renderer:
//   - renderer.getCamera()               -> getState / setState / animate / getBoundedRatio
//   - renderer.viewportToFramedGraph     -> 1-finger pan (touch.ts:236,239) AND 2-finger pinch
//                                            with the { cameraState } override (touch.ts:268-270)
//   - renderer.getSetting('stagePadding')-> the pinch's smallestDimension (touch.ts:242)
//   - this.getDimensions() (captor-local) -> reads container.offsetWidth/offsetHeight; here the
//                                            port's getDimensions() is authoritative instead.
//     ACCEPTED DIVERGENCE: the fork reads the element LIVE (touch.ts:88-93) while the port serves
//     the renderer's CACHED dimensions (refreshed on resize). The two differ only in the window
//     between a container resize and the renderer's resize handler — a frame at most, mid-pinch —
//     and one consistent frame across the whole gesture is the property this port exists for.
//
// The 2-finger pinch derives its position via the override form (a frozen start-camera frame), so
// the port's viewportToFramedGraph must accept the optional second argument — see CaptorPort in
// ./mouseCaptor.ts.
//
// The feel constants come from the Part 2 pinned seam (src/render/settings.ts), matching the
// fork's DEFAULT_TOUCH_SETTINGS (touch.ts:21-31):
//   dragTimeout, inertiaDuration, inertiaRatio, doubleClickTimeout, doubleClickZoomingRatio,
//   doubleClickZoomingDuration, tapMoveTolerance.
// The sync of `doubleClickZoomingEasing` rides INERTIA_EASING/DOUBLE_CLICK_ZOOM_EASING.
//
// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.

import {
  DOUBLE_CLICK_TIMEOUT_MS,
  DOUBLE_CLICK_ZOOMING_RATIO,
  DOUBLE_CLICK_ZOOMING_DURATION_MS,
  DOUBLE_CLICK_ZOOM_EASING,
  DRAG_TIMEOUT_MS,
  INERTIA_RATIO,
  INERTIA_DURATION_MS,
  INERTIA_EASING,
  TAP_MOVE_TOLERANCE,
} from '../render/settings.ts'
import {
  type ContainerLike,
  type CoordinatesLike,
  type CameraStateLike,
  getPosition,
  getTouchCoords,
  getTouchesArray,
  TypedEmitter,
  type TouchCoordsLike,
} from './captorUtils.ts'
import type { CaptorPort } from './mouseCaptor.ts'

export const TOUCH_SETTINGS_KEYS = [
  'dragTimeout',
  'inertiaDuration',
  'inertiaRatio',
  'doubleClickTimeout',
  'doubleClickZoomingRatio',
  'doubleClickZoomingDuration',
  'tapMoveTolerance',
] as const

export type TouchSettings = {
  dragTimeout: number
  inertiaDuration: number
  inertiaRatio: number
  doubleClickTimeout: number
  doubleClickZoomingRatio: number
  doubleClickZoomingDuration: number
  tapMoveTolerance: number
}

/** The fork's DEFAULT_TOUCH_SETTINGS (touch.ts:21-31), sourced from the Part 2 seam. */
export const DEFAULT_TOUCH_SETTINGS: TouchSettings = {
  dragTimeout: DRAG_TIMEOUT_MS,
  inertiaDuration: INERTIA_DURATION_MS,
  inertiaRatio: INERTIA_RATIO,
  doubleClickTimeout: DOUBLE_CLICK_TIMEOUT_MS,
  doubleClickZoomingRatio: DOUBLE_CLICK_ZOOMING_RATIO,
  doubleClickZoomingDuration: DOUBLE_CLICK_ZOOMING_DURATION_MS,
  tapMoveTolerance: TAP_MOVE_TOLERANCE,
}

export type TouchCaptorEventType = 'touchdown' | 'touchup' | 'touchmove' | 'touchmovebody' | 'tap' | 'doubletap'
export type TouchCaptorEvents = Record<TouchCaptorEventType, (coordinates: TouchCoordsLike) => void>

/**
 * TouchCaptor — verbatim port of touch.ts, `renderer` replaced by the injected `port`.
 */
export class TouchCaptor extends TypedEmitter<TouchCaptorEvents> {
  // State — every field from touch.ts:56-69.
  enabled = true
  isMoving = false
  hasMoved = false
  startCameraState?: CameraStateLike
  touchMode = 0 // number of touches down
  movingTimeout: ReturnType<typeof setTimeout> | null = null

  startTouchesAngle?: number
  startTouchesDistance?: number
  startTouchesPositions: CoordinatesLike[] = []
  lastTouchesPositions?: CoordinatesLike[]
  lastTouches: Touch[] = []
  lastTap: null | { position: CoordinatesLike; time: number } = null

  settings: TouchSettings = DEFAULT_TOUCH_SETTINGS

  private readonly container
  private readonly port

  constructor(container: ContainerLike, port: CaptorPort) {
    super()
    this.container = container
    this.port = port

    container.addEventListener('touchstart', this.handleStart, { capture: false })
    container.addEventListener('touchcancel', this.handleLeave, { capture: false })
    ;(document as Document).addEventListener('touchend', this.handleLeave, { capture: false, passive: false })
    ;(document as Document).addEventListener('touchmove', this.handleMove, { capture: false, passive: false })
  }

  kill(): void {
    const container = this.container
    container.removeEventListener('touchstart', this.handleStart)
    container.removeEventListener('touchcancel', this.handleLeave)
    ;(document as Document).removeEventListener('touchend', this.handleLeave)
    ;(document as Document).removeEventListener('touchmove', this.handleMove)
  }

  handleStart = (e: TouchEvent): void => {
    if (!this.enabled) return

    e.preventDefault()

    const touches = getTouchesArray(e.touches)
    this.touchMode = touches.length

    this.startCameraState = this.port.getCamera().getState()
    this.startTouchesPositions = touches.map((touch) => getPosition(touch, this.container))

    // When there are two touches down, let's record distance and angle as well:
    if (this.touchMode === 2) {
      const [{ x: x0, y: y0 }, { x: x1, y: y1 }] = this.startTouchesPositions
      this.startTouchesAngle = Math.atan2(y1 - y0, x1 - x0)
      this.startTouchesDistance = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2)
    }

    this.emit('touchdown', getTouchCoords(e, this.lastTouches, this.container))
    this.lastTouches = touches
    this.lastTouchesPositions = this.startTouchesPositions
  }

  handleLeave = (e: TouchEvent): void => {
    if (!this.enabled || !this.startTouchesPositions.length) return

    if (e.cancelable) e.preventDefault()

    if (this.movingTimeout) {
      this.isMoving = false
      clearTimeout(this.movingTimeout)
    }

    switch (this.touchMode) {
      case 2:
        // Two fingers lifted together (0 touches remaining): the fork falls through to the single-
        // finger release handling (touch.ts:161-163). Reproduced here WITHOUT switch fall-through
        // by calling the shared release body directly. One finger remaining instead restarts a
        // fresh one-finger gesture.
        if (e.touches.length === 1) {
          this.handleStart(e)
          e.preventDefault()
          break
        }
        this.finishOneFingerRelease()
        break
      case 1:
        this.finishOneFingerRelease()
        break
      default:
        break
    }

    this.emit('touchup', getTouchCoords(e, this.lastTouches, this.container))

    // When the last touch ends and there hasn't been too much movement, trigger a "tap" or
    // "doubletap" event:
    if (!e.touches.length) {
      const position = getPosition(this.lastTouches[0], this.container)
      const downPosition = this.startTouchesPositions[0]
      const dSquare = (position.x - downPosition.x) ** 2 + (position.y - downPosition.y) ** 2

      if (dSquare < this.settings.tapMoveTolerance ** 2) {
        // Only trigger "doubletap" when the last tap is recent enough:
        if (this.lastTap && Date.now() - this.lastTap.time < this.settings.doubleClickTimeout) {
          const touchCoords = getTouchCoords(e, this.lastTouches, this.container)
          this.emit('doubletap', touchCoords)
          this.lastTap = null

          if (!touchCoords.sigmaDefaultPrevented) {
            const camera = this.port.getCamera()
            const newRatio = camera.getBoundedRatio(camera.getState().ratio / this.settings.doubleClickZoomingRatio)

            camera.animate(this.port.getViewportZoomedState(position, newRatio), {
              easing: DOUBLE_CLICK_ZOOM_EASING,
              duration: this.settings.doubleClickZoomingDuration,
            })
          }
        }
        // Else, trigger a normal "tap" event:
        else {
          const touchCoords = getTouchCoords(e, this.lastTouches, this.container)
          this.emit('tap', touchCoords)
          this.lastTap = { time: Date.now(), position: touchCoords.touches[0] || touchCoords.previousTouches[0] }
        }
      }
    }

    this.lastTouches = getTouchesArray(e.touches)
    this.startTouchesPositions = []
  }

  /** The shared single-finger/two-finger-lift release handling (fork touch.ts case-1 body). */
  private finishOneFingerRelease(): void {
    if (this.isMoving) {
      const camera = this.port.getCamera()
      const cameraState = camera.getState()
      const previousCameraState = camera.getPreviousState() || { x: 0, y: 0 }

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
    }

    this.hasMoved = false
    this.isMoving = false
    this.touchMode = 0
  }

  handleMove = (e: TouchEvent): void => {
    if (!this.enabled || !this.startTouchesPositions.length) return

    e.preventDefault()

    const touches = getTouchesArray(e.touches)
    const touchesPositions = touches.map((touch) => getPosition(touch, this.container))

    const lastTouches = this.lastTouches
    this.lastTouches = touches
    this.lastTouchesPositions = touchesPositions

    const touchCoords = getTouchCoords(e, lastTouches, this.container)
    this.emit('touchmove', touchCoords)

    if (touchCoords.sigmaDefaultPrevented) return

    // If a move was initiated at some point, and we get back to start point, we should still
    // consider that we did move. Some mobile browsers report zero-distance moves so we also
    // check that one of the touches actually moved from the origin position.
    this.hasMoved ||= touchesPositions.some((position, idx) => {
      const startPosition = this.startTouchesPositions[idx]
      return startPosition && (position.x !== startPosition.x || position.y !== startPosition.y)
    })

    if (!this.hasMoved) return

    this.isMoving = true

    if (this.movingTimeout) clearTimeout(this.movingTimeout)

    this.movingTimeout = setTimeout(() => {
      this.isMoving = false
    }, this.settings.dragTimeout)

    const camera = this.port.getCamera()
    const startCameraState = this.startCameraState as CameraStateLike
    const padding = this.port.getStagePadding()

    switch (this.touchMode) {
      case 1: {
        const { x: xStart, y: yStart } = this.port.viewportToFramedGraph(
          (this.startTouchesPositions || [])[0] as CoordinatesLike,
        )
        const { x, y } = this.port.viewportToFramedGraph(touchesPositions[0])

        camera.setState({
          x: startCameraState.x + xStart - x,
          y: startCameraState.y + yStart - y,
        })
        break
      }
      case 2: {
        const newCameraState: CameraStateLike = {
          x: 0.5,
          y: 0.5,
          angle: 0,
          ratio: 1,
        }

        const { x: x0, y: y0 } = touchesPositions[0]
        const { x: x1, y: y1 } = touchesPositions[1]

        const angleDiff = Math.atan2(y1 - y0, x1 - x0) - (this.startTouchesAngle as number)
        const ratioDiff = Math.hypot(y1 - y0, x1 - x0) / (this.startTouchesDistance as number)

        // 1. new ratio & angle from the start-vs-now two-finger vector.
        const newRatio = camera.getBoundedRatio(startCameraState.ratio / ratioDiff)
        newCameraState.ratio = newRatio
        newCameraState.angle = startCameraState.angle + angleDiff

        // 2. camera position from the frozen start frame (the override form).
        const dimensions = this.port.getDimensions()
        const touchGraphPosition = this.port.viewportToFramedGraph(
          (this.startTouchesPositions || [])[0] as CoordinatesLike,
          { cameraState: startCameraState },
        )
        const smallestDimension = Math.min(dimensions.width, dimensions.height) - 2 * padding

        const dx = smallestDimension / dimensions.width
        const dy = smallestDimension / dimensions.height
        const ratio = newRatio / smallestDimension

        // Align with center of the graph:
        let x = x0 - smallestDimension / 2 / dx
        let y = y0 - smallestDimension / 2 / dy

        // Rotate:
        ;[x, y] = [
          x * Math.cos(-newCameraState.angle) - y * Math.sin(-newCameraState.angle),
          y * Math.cos(-newCameraState.angle) + x * Math.sin(-newCameraState.angle),
        ]

        newCameraState.x = touchGraphPosition.x - x * ratio
        newCameraState.y = touchGraphPosition.y + y * ratio

        camera.setState(newCameraState)
        break
      }
      default:
        break
    }
  }

  setSettings(settings: TouchSettings): void {
    this.settings = settings
  }
}
