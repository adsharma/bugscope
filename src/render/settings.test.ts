import { describe, it, expect } from 'vitest'
import {
  ANTI_ALIASING_FEATHER,
  CAMERA_DEFAULT_MAX_RATIO,
  CAMERA_DEFAULT_MIN_RATIO,
  CAMERA_ANIMATE_DURATION_MS,
  CAMERA_ANIMATE_EASING,
  DOUBLE_CLICK_TIMEOUT_MS,
  DOUBLE_CLICK_ZOOMING_DURATION_MS,
  DOUBLE_CLICK_ZOOMING_RATIO,
  DOUBLE_CLICK_ZOOM_EASING,
  DRAGGED_EVENTS_TOLERANCE,
  DRAG_TIMEOUT_MS,
  EDGE_ARROW_EXTREMITY,
  EDGE_ARROW_LENGTH_TO_THICKNESS_RATIO,
  EDGE_ARROW_WIDENESS_TO_THICKNESS_RATIO,
  EDGE_DEFAULT_COLOR,
  EDGE_DEFAULT_SIZE,
  EDGE_LABEL_FONT,
  EDGE_LABEL_SIZE,
  EDGE_LABEL_WEIGHT,
  FIT_DURATION_MS,
  INERTIA_DURATION_MS,
  INERTIA_EASING,
  INERTIA_RATIO,
  LABEL_FONT,
  LABEL_RENDERED_SIZE_THRESHOLD,
  LABEL_SIZE,
  LABEL_WEIGHT,
  MAX_CAMERA_RATIO,
  MIN_CAMERA_RATIO,
  MIN_EDGE_THICKNESS,
  NODE_DEFAULT_COLOR,
  NODE_DEFAULT_SIZE,
  SIGMA_SETTINGS,
  STAGE_PADDING,
  TAP_MOVE_TOLERANCE,
  WHEEL_DELTA_DETAIL_FACTOR,
  WHEEL_DELTA_Y_FACTOR,
  WHEEL_DIRECTION_WINDOW_MS,
  WHEEL_ZOOM_DURATION_MS,
  WHEEL_ZOOM_EASING,
  WHEEL_ZOOMING_RATIO,
  ZOOM_TO_SIZE_RATIO,
} from './settings.ts'

// The feel-change seam (docs/sigma-ectomy-plan.md Part 2 + Part 3): every pinned gesture /
// rendering constant, frozen. These tests lock the VALUES the plan's table pins — if a session
// ever re-tunes the feel, it changes settings.ts AND this file's expectations together.

describe('the Part 3 pins', () => {
  it('pins the rendering-geometry constants to the table values', () => {
    expect(STAGE_PADDING).toBe(30)          // settings.ts:130
    expect(MIN_EDGE_THICKNESS).toBe(1.7)    // settings.ts:134
    expect(ANTI_ALIASING_FEATHER).toBe(1)   // settings.ts:135
  })

  it('pins zoomToSizeRatio to Math.sqrt (the fork default)', () => {
    expect(ZOOM_TO_SIZE_RATIO).toBe(Math.sqrt)   // settings.ts:150
  })

  it('pins the camera clamps to 0.03 / 12', () => {
    expect(MIN_CAMERA_RATIO).toBe(0.03)
    expect(MAX_CAMERA_RATIO).toBe(12)
    // the owned Camera defaults its min/max to those same pins
    expect(CAMERA_DEFAULT_MIN_RATIO).toBe(MIN_CAMERA_RATIO)
    expect(CAMERA_DEFAULT_MAX_RATIO).toBe(MAX_CAMERA_RATIO)
  })

  it('pins the edge/arrow geometry (E4 edge programs, edge-arrow-head/index.ts + sigma.ts)', () => {
    expect(EDGE_ARROW_LENGTH_TO_THICKNESS_RATIO).toBe(2.5)  // edge-arrow-head/index.ts:34
    expect(EDGE_ARROW_WIDENESS_TO_THICKNESS_RATIO).toBe(2)  // edge-arrow-head/index.ts:35
    expect(EDGE_ARROW_EXTREMITY).toBe('target')             // edge-arrow-head/index.ts:33
    expect(EDGE_DEFAULT_SIZE).toBe(0.5)                     // sigma.ts:97 applyEdgeDefaults
    expect(EDGE_DEFAULT_COLOR).toBe('#ccc')                 // settings.ts:120 defaultEdgeColor
    expect(NODE_DEFAULT_SIZE).toBe(2)                       // sigma.ts:75 applyNodeDefaults
    expect(NODE_DEFAULT_COLOR).toBe('#999')                 // settings.ts:118 defaultNodeColor
  })

  it('pins the label fonts and sizes (fork defaults plus the app\'s edge-label overrides)', () => {
    expect(LABEL_FONT).toBe('Arial')        // settings.ts:122
    expect(LABEL_SIZE).toBe(14)             // settings.ts:123
    expect(LABEL_WEIGHT).toBe('normal')     // settings.ts:124
    expect(EDGE_LABEL_FONT).toBe('Arial')   // settings.ts:126
    expect(EDGE_LABEL_SIZE).toBe(11)        // app override of settings.ts:127
    expect(EDGE_LABEL_WEIGHT).toBe('600')   // app override of settings.ts:128
    expect(LABEL_RENDERED_SIZE_THRESHOLD).toBe(0)  // app override of settings.ts:158
  })
})

describe('the Part 2 gesture constants', () => {
  it('pins the wheel chain: 1.7x notch, 250ms quadraticOut, 50ms direction window', () => {
    expect(WHEEL_ZOOMING_RATIO).toBe(1.7)        // settings.ts:143 / mouse.ts:328
    expect(WHEEL_ZOOM_DURATION_MS).toBe(250)     // settings.ts:142 / mouse.ts:348
    expect(WHEEL_ZOOM_EASING).toBe('quadraticOut') // mouse.ts:349
    expect(WHEEL_DIRECTION_WINDOW_MS).toBe(50)   // zoomDuration / 5 (mouse.ts:341)
    expect(WHEEL_DIRECTION_WINDOW_MS).toBe(WHEEL_ZOOM_DURATION_MS / 5)
  })

  it('pins the wheel delta extraction factors (captor.ts:124-131)', () => {
    expect(WHEEL_DELTA_Y_FACTOR).toBeCloseTo(-3 / 360, 12)
    expect(WHEEL_DELTA_DETAIL_FACTOR).toBeCloseTo(1 / -9, 12)
  })

  it('pins double-click zoom: 2.2x in 200ms with a 300ms window', () => {
    expect(DOUBLE_CLICK_ZOOMING_RATIO).toBe(2.2)            // settings.ts:145
    expect(DOUBLE_CLICK_ZOOMING_DURATION_MS).toBe(200)      // settings.ts:146
    expect(DOUBLE_CLICK_ZOOM_EASING).toBe('quadraticInOut') // mouse.ts:164
    expect(DOUBLE_CLICK_TIMEOUT_MS).toBe(300)               // settings.ts:144
  })

  it('pins pan inertia and click-vs-drag', () => {
    expect(INERTIA_RATIO).toBe(3)              // settings.ts:141
    expect(INERTIA_DURATION_MS).toBe(200)      // settings.ts:140
    expect(INERTIA_EASING).toBe('quadraticOut') // mouse.ts:211
    expect(DRAG_TIMEOUT_MS).toBe(100)          // settings.ts:138
    expect(DRAGGED_EVENTS_TOLERANCE).toBe(3)   // settings.ts:139
  })

  it('pins the touch tap tolerance', () => {
    expect(TAP_MOVE_TOLERANCE).toBe(10)        // settings.ts:147
  })

  it('pins the camera animate defaults and the fit override', () => {
    expect(CAMERA_ANIMATE_DURATION_MS).toBe(150)      // utils/animate.ts:14-17
    expect(CAMERA_ANIMATE_EASING).toBe('quadraticInOut')
    expect(FIT_DURATION_MS).toBe(400)                 // the table's explicit fit override
  })
})

describe('the SIGMA_SETTINGS object', () => {
  it('is frozen, so a mutation attempt fails instead of silently diverging', () => {
    expect(Object.isFrozen(SIGMA_SETTINGS)).toBe(true)
    expect(() => { (SIGMA_SETTINGS as { stagePadding: number }).stagePadding = 999 }).toThrow()
  })

  it('carries every pin into the sigma settings object by reference to the seam', () => {
    expect(SIGMA_SETTINGS.stagePadding).toBe(STAGE_PADDING)
    expect(SIGMA_SETTINGS.minEdgeThickness).toBe(MIN_EDGE_THICKNESS)
    expect(SIGMA_SETTINGS.antiAliasingFeather).toBe(ANTI_ALIASING_FEATHER)
    expect(SIGMA_SETTINGS.zoomToSizeRatioFunction).toBe(ZOOM_TO_SIZE_RATIO)
    expect(SIGMA_SETTINGS.minCameraRatio).toBe(MIN_CAMERA_RATIO)
    expect(SIGMA_SETTINGS.maxCameraRatio).toBe(MAX_CAMERA_RATIO)
    expect(SIGMA_SETTINGS.labelFont).toBe(LABEL_FONT)
    expect(SIGMA_SETTINGS.labelSize).toBe(LABEL_SIZE)
    expect(SIGMA_SETTINGS.edgeLabelSize).toBe(EDGE_LABEL_SIZE)
    expect(SIGMA_SETTINGS.edgeLabelWeight).toBe(EDGE_LABEL_WEIGHT)
    expect(SIGMA_SETTINGS.labelRenderedSizeThreshold).toBe(LABEL_RENDERED_SIZE_THRESHOLD)
  })

  it('is typed: the sigma-facing keys have the sigma settings shapes', () => {
    // Compile-time shape check: every key the construction site feeds sigma must be present and
    // typed, and the object must NOT smuggle the React-closing reducer/callback keys.
    const shape: {
      minCameraRatio: number
      stagePadding: number
      enableEdgeEvents: boolean
      zoomToSizeRatioFunction: (ratio: number) => number
      defaultEdgeType: string
    } = SIGMA_SETTINGS
    expect(shape).toBe(SIGMA_SETTINGS)
    expect('nodeReducer' in SIGMA_SETTINGS).toBe(false)
  })
})
