// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.
import { describe, it, expect } from 'vitest'
import { BarnesHutKernel } from './sage/force/backends/ts/barnesHut.ts'
import type { ForceParams, GraphInput } from './sage/force/core/types.ts'
import {
  DRAG_ALPHA_TARGET,
  IDLE_DRAG,
  canDrag,
  clearMoved,
  isCameraPan,
  isPrimaryPointer,
  isTouchPointer,
  markMoved,
  pressDown,
  pressUp,
} from './dragState.ts'

const LEFT = { button: 0 }
const RIGHT = { button: 2 }
const MIDDLE = { button: 1 }
const TOUCH = { touches: [{ clientX: 0, clientY: 0 }] }

describe('pointer shape', () => {
  it('tells a touch event from a mouse event without a DOM', () => {
    expect(isTouchPointer(TOUCH)).toBe(true)
    expect(isTouchPointer(LEFT)).toBe(false)
    expect(isTouchPointer(null)).toBe(false)
  })

  it('accepts the left button and touch, refuses every other button', () => {
    expect(isPrimaryPointer(LEFT)).toBe(true)
    expect(isPrimaryPointer(TOUCH)).toBe(true)
    expect(isPrimaryPointer(RIGHT)).toBe(false)
    expect(isPrimaryPointer(MIDDLE)).toBe(false)
  })
})

describe('pressDown', () => {
  it('starts a drag on a left press on a node', () => {
    expect(pressDown('n1', LEFT)).toEqual({ nodeId: 'n1', moved: false })
  })

  it('NEVER starts a pinning drag on a non-left button', () => {
    // The leak this closes: MouseCaptor sets isMouseDown for the left button only (mouse.ts:172)
    // but emits `mousedown` for any button (:185), and handleUp bails unless isMouseDown (:189).
    // A right-press drag could therefore never be ended by a mouseup — the node would follow plain
    // hover for the rest of the session.
    expect(pressDown('n1', RIGHT)).toEqual(IDLE_DRAG)
    expect(pressDown('n1', MIDDLE)).toEqual(IDLE_DRAG)
  })

  it('starts a drag on touch, which has no button at all', () => {
    expect(pressDown('n1', TOUCH)).toEqual({ nodeId: 'n1', moved: false })
  })

  it('a press that misses every node still clears the moved flag', () => {
    // F8: the flag used to be cleared only by downNode, so a drag released over the STAGE left it
    // set and the next click that arrived without an intervening node press was swallowed.
    expect(pressDown(null, LEFT)).toEqual(IDLE_DRAG)
  })
})

describe('canDrag', () => {
  const dragging = { nodeId: 'n1', moved: true }

  it('needs a node', () => {
    expect(canDrag(IDLE_DRAG, { mouseDown: true, original: LEFT })).toBe(false)
  })

  it('needs the button still down for a mouse move', () => {
    expect(canDrag(dragging, { mouseDown: true, original: LEFT })).toBe(true)
    expect(canDrag(dragging, { mouseDown: false, original: LEFT })).toBe(false)
  })

  it('lets a touch drag through, since the MOUSE captor never sees it', () => {
    expect(canDrag(dragging, { mouseDown: false, original: TOUCH })).toBe(true)
  })

  it('does not care whether the KERNEL knows the node — a ghost drag is still a live drag', () => {
    // The camera suppression hangs off this predicate alone, deliberately. A transition ghost is
    // not in the kernel, so its pin is rejected; if "live drag" meant "pin succeeded", dragging a
    // ghost would fall through to the captor and pan the stage instead of doing nothing.
    expect(canDrag({ nodeId: '__ghost__', moved: false }, { mouseDown: true, original: LEFT })).toBe(true)
  })
})

describe('isCameraPan', () => {
  it('is a button-down body move with no node drag in flight', () => {
    expect(isCameraPan(IDLE_DRAG, true)).toBe(true)
    expect(isCameraPan(IDLE_DRAG, false)).toBe(false)
    // A node drag suppresses the captor's pan, so it must not read as camera intent — otherwise
    // every node drag would disarm the graph's pending auto-fit.
    expect(isCameraPan({ nodeId: 'n1', moved: true }, true)).toBe(false)
  })
})

describe('the moved flag', () => {
  it('survives the press that ends the gesture, because the click fires after mouseup', () => {
    const moved = markMoved(pressDown('n1', LEFT))
    expect(moved.moved).toBe(true)
    const up = pressUp(moved)
    expect(up.nodeId).toBeNull()
    expect(up.moved).toBe(true)          // the trailing clickNode still has to see it
  })

  it('is dropped once the trailing click has had its chance', () => {
    expect(clearMoved(pressUp(markMoved(pressDown('n1', LEFT))))).toEqual(IDLE_DRAG)
  })

  it('is idempotent in both directions (no needless state churn per mousemove)', () => {
    const moved = markMoved(pressDown('n1', LEFT))
    expect(markMoved(moved)).toBe(moved)
    expect(clearMoved(IDLE_DRAG)).toBe(IDLE_DRAG)
    expect(pressUp(IDLE_DRAG)).toBe(IDLE_DRAG)
  })
})

// ---------------------------------------------------------------------------------------------
// DRAG ENERGY, against a real kernel. The d3 shape: ONE reheat at drag start with
// alphaTarget 0.3, position updates that do not reheat, and a release that hands alphaTarget back
// to 0 without alpha jumping first. The kernel seams this needs (the `reheat` flag on pin/unpin
// and setAlphaTarget) are the documented deviations in backends/ts/barnesHut.ts.
// ---------------------------------------------------------------------------------------------
const PARAMS: ForceParams = {
  charge: -30, linkDistance: 30, linkStrength: 1,
  center: [0, 0], centerStrength: 0.05, velocityDecay: 0.4, dt: 1, theta: 0.9,
  alpha: 1, alphaDecay: 0.0228, alphaMin: 0.001, alphaTarget: 0,
}

function ringGraph(n = 25): GraphInput {
  const nodes = Array.from({ length: n }, (_, i) => ({ id: `n${i}` }))
  const edges: { source: string; target: string }[] = []
  for (let i = 0; i < n; i++) edges.push({ source: `n${i}`, target: `n${(i + 1) % n}` })
  return { nodes, edges }
}

function settledKernel() {
  const kernel = new BarnesHutKernel()
  kernel.init(ringGraph(), { ...PARAMS }, 42)
  kernel.step(400)
  return kernel
}

describe('drag energy', () => {
  it('reheats once, then decays to alphaTarget and holds there for the whole drag', () => {
    const kernel = settledKernel()
    const index = kernel.indexOf('n7')
    expect(kernel.isSettled).toBe(true)

    // Drag start: the first pin is the one reheat, and the target is where alpha comes to rest.
    kernel.pin(index, 10, 10, true)
    kernel.setAlphaTarget(DRAG_ALPHA_TARGET)
    const startAlpha = kernel.alpha
    expect(startAlpha).toBe(1)

    const alphas: number[] = []
    for (let frame = 0; frame < 120; frame++) {
      kernel.pin(index, 10 + frame, 10, false)     // per-move position update, no reheat
      kernel.step(1)
      alphas.push(kernel.alpha)
    }

    expect(Math.max(...alphas)).toBeLessThanOrEqual(startAlpha)
    for (let i = 1; i < alphas.length; i++) expect(alphas[i]).toBeLessThan(alphas[i - 1])
    // Approaching the target from above, and still short of it after two seconds of dragging.
    const last = alphas[alphas.length - 1]
    expect(last).toBeGreaterThan(DRAG_ALPHA_TARGET)
    expect(last).toBeLessThan(0.35)
    // A drag never parks the sim: alphaTarget holds it above alphaMin for as long as it lasts.
    expect(kernel.isSettled).toBe(false)
    // …and the node really is fixed where the pointer put it.
    const positions = kernel.positions()
    expect(positions[2 * index]).toBe(10 + 119)
    expect(positions[2 * index + 1]).toBe(10)
  })

  it('release lets alpha keep cooling: it never rises above where the drag left it', () => {
    const kernel = settledKernel()
    const index = kernel.indexOf('n7')
    kernel.pin(index, 10, 10, true)
    kernel.setAlphaTarget(DRAG_ALPHA_TARGET)
    for (let frame = 0; frame < 120; frame++) {
      kernel.pin(index, 10 + frame, 10, false)
      kernel.step(1)
    }

    const atRelease = kernel.alpha
    kernel.unpin(index, false)
    kernel.setAlphaTarget(0)
    const after: number[] = []
    for (let frame = 0; frame < 200; frame++) {
      kernel.step(1)
      after.push(kernel.alpha)
    }
    expect(Math.max(...after)).toBeLessThanOrEqual(atRelease)
    expect(after[after.length - 1]).toBeLessThan(atRelease / 10)   // and it really is cooling
  })

  it('the shape this replaces: reheating per move held the sim at maximum energy', () => {
    const kernel = settledKernel()
    const index = kernel.indexOf('n7')
    const alphas: number[] = []
    for (let frame = 0; frame < 120; frame++) {
      kernel.pin(index, 10 + frame, 10)            // the historical default: reheat every move
      kernel.step(1)
      alphas.push(kernel.alpha)
    }
    expect(Math.min(...alphas)).toBeGreaterThan(0.97)
    // …and the release re-slammed it back to full.
    kernel.unpin(index)
    expect(kernel.alpha).toBe(1)
  })
})
