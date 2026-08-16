import { describe, it, expect } from 'vitest'
import type { BBox } from './forceSeam.ts'
import {
  BBOX_EASE_DURATION_MS,
  bboxScale,
  bboxesEqual,
  beginBboxEase,
  smoothstep,
  stepBboxEase,
} from './bboxEase.ts'

const FRAME_MS = 1000 / 60

/** Scale `bbox` about its own centre, and shift it — the shape of every real re-pin. */
function scaled(bbox: BBox, factor: number, shift = 0): BBox {
  const cx = (bbox.x[0] + bbox.x[1]) / 2 + shift
  const cy = (bbox.y[0] + bbox.y[1]) / 2 + shift
  const hw = ((bbox.x[1] - bbox.x[0]) / 2) * factor
  const hh = ((bbox.y[1] - bbox.y[0]) / 2) * factor
  return { x: [cx - hw, cx + hw], y: [cy - hh, cy + hh] }
}

/** Run an ease to completion at 60fps, returning every intermediate box (start included). */
function play(from: BBox, to: BBox, frameMs = FRAME_MS, maxFrames = 600): BBox[] {
  let ease = beginBboxEase(from, to)
  const boxes: BBox[] = [ease.current]
  let guard = 0
  while (!ease.done && guard++ < maxFrames) {
    ease = stepBboxEase(ease, frameMs)
    boxes.push(ease.current)
  }
  return boxes
}

describe('smoothstep', () => {
  it('is clamped, symmetric, and flat at both ends', () => {
    expect(smoothstep(-1)).toBe(0)
    expect(smoothstep(0)).toBe(0)
    expect(smoothstep(0.5)).toBeCloseTo(0.5, 12)
    expect(smoothstep(1)).toBe(1)
    expect(smoothstep(2)).toBe(1)
    // Flat at the ends is the whole point: an EMA's first frame is its biggest jump.
    expect(smoothstep(0.05)).toBeLessThan(0.05)
    expect(smoothstep(0.95)).toBeGreaterThan(0.95)
  })
})

describe('bboxesEqual', () => {
  it('compares by value, on all four edges', () => {
    const a: BBox = { x: [-1, 1], y: [-2, 2] }
    expect(bboxesEqual(a, { x: [-1, 1], y: [-2, 2] })).toBe(true)
    expect(bboxesEqual(a, { x: [-1, 1], y: [-2, 2.0001] })).toBe(false)
    expect(bboxesEqual(a, { x: [-1.0001, 1], y: [-2, 2] })).toBe(false)
  })
})

describe('stepBboxEase', () => {
  const from: BBox = { x: [-100, 100], y: [-60, 60] }

  it('an ease with nowhere to go is born done', () => {
    const ease = beginBboxEase(from, { x: [-100, 100], y: [-60, 60] })
    expect(ease.done).toBe(true)
    expect(stepBboxEase(ease, FRAME_MS)).toBe(ease)
  })

  it('converges monotonically and lands exactly on the target', () => {
    const to = scaled(from, 1 / 1.3426, 12)          // the measured settle snap, off-centre
    const boxes = play(from, to)
    for (let i = 1; i < boxes.length; i++) {
      const prev = boxes[i - 1], next = boxes[i]
      // Every edge travels toward its target and never past it.
      expect(Math.abs(to.x[0] - next.x[0])).toBeLessThanOrEqual(Math.abs(to.x[0] - prev.x[0]) + 1e-12)
      expect(Math.abs(to.x[1] - next.x[1])).toBeLessThanOrEqual(Math.abs(to.x[1] - prev.x[1]) + 1e-12)
      expect(Math.abs(to.y[0] - next.y[0])).toBeLessThanOrEqual(Math.abs(to.y[0] - prev.y[0]) + 1e-12)
      expect(Math.abs(to.y[1] - next.y[1])).toBeLessThanOrEqual(Math.abs(to.y[1] - prev.y[1]) + 1e-12)
    }
    expect(bboxesEqual(boxes[boxes.length - 1], to)).toBe(true)
  })

  it('THE BUDGET: no frame moves the normalized scale by more than 3%', () => {
    // The two measured worst cases: the settle snap (x1.3426 scale, i.e. the span shrinking to
    // 0.745 of itself) and the biggest mid-run grow re-pin (x0.701 scale, span x1.427).
    for (const factor of [1 / 1.3426, 1.427]) {
      const boxes = play(from, scaled(from, factor, 5))
      let worst = 0
      for (let i = 1; i < boxes.length; i++) {
        const k0 = bboxScale(boxes[i - 1]), k1 = bboxScale(boxes[i])
        worst = Math.max(worst, Math.abs(k1 - k0) / k0)
      }
      expect(worst).toBeLessThan(0.03)
      // …and the swap it replaces is exactly the jump being budgeted against.
      const total = Math.abs(bboxScale(boxes[boxes.length - 1]) - bboxScale(from)) / bboxScale(from)
      expect(total).toBeGreaterThan(0.25)
    }
  })

  it('finishes inside the duration, and is not secretly a snap', () => {
    const boxes = play(from, scaled(from, 0.6))
    const frames = boxes.length - 1
    expect(frames).toBeLessThanOrEqual(Math.ceil(BBOX_EASE_DURATION_MS / FRAME_MS))
    expect(frames).toBeGreaterThanOrEqual(10)
    // A single huge dt lands it immediately rather than overshooting.
    const one = stepBboxEase(beginBboxEase(from, scaled(from, 0.6)), 5000)
    expect(one.done).toBe(true)
    expect(bboxesEqual(one.current, scaled(from, 0.6))).toBe(true)
  })

  it('ignores a negative or zero dt instead of running backwards', () => {
    const ease = stepBboxEase(beginBboxEase(from, scaled(from, 0.5)), -100)
    expect(ease.elapsed).toBe(0)
    expect(bboxesEqual(ease.current, from)).toBe(true)
  })

  it('INTERRUPTION: a new target mid-ease stays monotone toward the new one', () => {
    // Half a settle ease, then a grow re-pin lands on top of it — the real interleaving.
    let ease = beginBboxEase(from, scaled(from, 0.7))
    for (let i = 0; i < 9; i++) ease = stepBboxEase(ease, FRAME_MS)
    expect(ease.done).toBe(false)
    const interrupted = ease.current

    const to = scaled(from, 1.6, 30)
    const boxes = play(interrupted, to)
    for (let i = 1; i < boxes.length; i++) {
      expect(Math.abs(to.x[1] - boxes[i].x[1])).toBeLessThanOrEqual(Math.abs(to.x[1] - boxes[i - 1].x[1]) + 1e-12)
      expect(Math.abs(to.y[0] - boxes[i].y[0])).toBeLessThanOrEqual(Math.abs(to.y[0] - boxes[i - 1].y[0]) + 1e-12)
    }
    expect(bboxesEqual(boxes[boxes.length - 1], to)).toBe(true)
    // Continuity: the new ease starts exactly where the old one was, so nothing jumps at the swap.
    expect(bboxesEqual(boxes[0], interrupted)).toBe(true)
  })

  it('survives a stalled tab: a 2s gap is one clamped frame away from done, not a rewind', () => {
    // The caller clamps dt (the frame loop caps at 64ms); this checks the reducer end of it.
    const ease = stepBboxEase(beginBboxEase(from, scaled(from, 0.5)), 64)
    expect(ease.done).toBe(false)
    expect(ease.elapsed).toBe(64)
    expect(bboxScale(ease.current)).toBeGreaterThan(bboxScale(from))
  })
})

describe('bboxScale', () => {
  it('is 1/span — the factor sigma divides the world by', () => {
    expect(bboxScale({ x: [-100, 100], y: [-10, 10] })).toBeCloseTo(1 / 200, 12)
    expect(bboxScale({ x: [0, 0], y: [0, 0] })).toBe(1)
  })
})
