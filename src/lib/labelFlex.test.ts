// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.
import { describe, it, expect } from 'vitest'
import type { MutablePosition } from './forceSeam.ts'
import { FlexSet } from './sage/field/altitude/flex.ts'
import { alloc } from './sage/field/altitude/primitives.ts'
import {
  LABEL_BASIS_DIVISOR,
  LABEL_CULL_MARGIN,
  LABEL_FADE_HI,
  LABEL_FADE_LO,
  LABEL_FLEX_LEVER_DEFAULTS,
  LABEL_MAX_PX,
  LABEL_STICKY,
  affineFromProbes,
  fillFlexPositions,
  labelFlexParams,
  sameIdSet,
} from './labelFlex.ts'
import type { LabelFlexLevers } from './labelFlex.ts'
import { viewportAffine } from '../render/viewTransform.ts'
import type { ViewFrame } from '../render/viewTransform.ts'

// Sigma's world -> viewport map with angle 0, reproduced from the fork's own arithmetic:
//   normalization: framed = 0.5 + (world - centre) / span        (utils/normalization.ts)
//   camera matrix: clip   = (framed - 0.5) / ratio * 2·(sd/W)·cr (utils/coordinates.ts)
//   viewport:      x = (1 + clipX)·W/2,  y = (1 - clipY)·H/2     (sigma.ts framedGraphToViewport)
// with sd = min(W, H) - 2·stagePadding. The y flip is the `1 - clipY`.
function sigmaProject(world: MutablePosition, opts: {
  span: number; centre: [number, number]; width: number; height: number; ratio: number; padding: number; cr: number
}) {
  const { span, centre, width, height, ratio, padding, cr } = opts
  const framedX = 0.5 + (world.x - centre[0]) / span
  const framedY = 0.5 + (world.y - centre[1]) / span
  const sd = Math.min(width, height) - 2 * padding
  const clipX = ((framedX - 0.5) / ratio) * 2 * (sd / width) * cr
  const clipY = ((framedY - 0.5) / ratio) * 2 * (sd / height) * cr
  return { x: ((1 + clipX) * width) / 2, y: ((1 - clipY) * height) / 2 }
}

const VIEW = { span: 200, centre: [10, -5] as [number, number], width: 1200, height: 800, ratio: 1, padding: 30, cr: 1 }
const probe = (view: typeof VIEW) => ({
  origin: sigmaProject({ x: 0, y: 0 }, view),
  unitX: sigmaProject({ x: 1, y: 0 }, view),
  unitY: sigmaProject({ x: 0, y: 1 }, view),
})

describe('affineFromProbes', () => {
  it('reproduces sigma\'s own projection for arbitrary world points', () => {
    const { origin, unitX, unitY } = probe(VIEW)
    const affine = affineFromProbes(origin, unitX, unitY)!
    expect(affine).not.toBeNull()
    for (const world of [{ x: 0, y: 0 }, { x: 55, y: -30 }, { x: -120, y: 87.5 }]) {
      const expected = sigmaProject(world, VIEW)
      // This is exactly what FlexSet computes internally, with ySign folded into the buffer.
      expect(world.x * affine.k + affine.tx).toBeCloseTo(expected.x, 6)
      expect(world.y * affine.ySign * affine.k + affine.ty).toBeCloseTo(expected.y, 6)
    }
  })

  it('recovers the y flip sigma applies (ySign is -1, never +1)', () => {
    const { origin, unitX, unitY } = probe(VIEW)
    expect(affineFromProbes(origin, unitX, unitY)!.ySign).toBeCloseTo(-1, 10)
  })

  it('tracks a zoomed and panned camera', () => {
    const zoomed = { ...VIEW, ratio: 0.4 }
    const { origin, unitX, unitY } = probe(zoomed)
    const affine = affineFromProbes(origin, unitX, unitY)!
    const expected = sigmaProject({ x: 33, y: 12 }, zoomed)
    expect(33 * affine.k + affine.tx).toBeCloseTo(expected.x, 6)
    expect(12 * affine.ySign * affine.k + affine.ty).toBeCloseTo(expected.y, 6)
  })

  it('refuses a degenerate transform instead of producing NaN candidates', () => {
    const zero = { x: 10, y: 10 }
    expect(affineFromProbes(zero, zero, { x: 10, y: 11 })).toBeNull()
    expect(affineFromProbes(zero, { x: NaN, y: 0 }, { x: 10, y: 11 })).toBeNull()
    expect(affineFromProbes(zero, { x: 11, y: 10 }, { x: 10, y: NaN })).toBeNull()
  })
})

describe('labelFlexParams', () => {
  it('derives basisWorld from the pinned frame span', () => {
    expect(labelFlexParams(400, 5).basisWorld).toBe(400 / LABEL_BASIS_DIVISOR)
    expect(labelFlexParams(0, 5).basisWorld).toBe(1 / LABEL_BASIS_DIVISOR)  // never zero
  })

  it('carries the budget through to both the cap and the promote stager', () => {
    const params = labelFlexParams(400, 12)
    expect(params.budget).toBe(12)
    expect(params.promotePerFrame).toBe(12)
    expect(params.sticky).toBe(LABEL_STICKY)
    expect(params.cullM).toBe(LABEL_CULL_MARGIN)
  })

  it('defaults to LABEL_FLEX_LEVER_DEFAULTS — byte parity with the landed constants when no '
    + 'lever has moved (leverSchema.ts RENDER_LEVER_SCHEMA)', () => {
    const withoutLevers = labelFlexParams(400, 12)
    const withDefaultsExplicit = labelFlexParams(400, 12, LABEL_FLEX_LEVER_DEFAULTS)
    expect(withoutLevers).toEqual(withDefaultsExplicit)
    expect(withoutLevers.basisWorld).toBe(400 / LABEL_BASIS_DIVISOR)
    expect(withoutLevers.fadeLo).toBe(LABEL_FADE_LO)
    expect(withoutLevers.fadeHi).toBe(LABEL_FADE_HI)
    expect(withoutLevers.maxPx).toBe(LABEL_MAX_PX)
  })

  it('reads every field from an explicit lever bag — a moved lever actually moves the params', () => {
    const levers: LabelFlexLevers = {
      basisDivisor: 20, fadeLo: 3, fadeHi: 9, maxPx: 100, sticky: 0.9, cullMargin: 10,
    }
    const params = labelFlexParams(400, 7, levers)
    expect(params.basisWorld).toBe(400 / 20)
    expect(params.fadeLo).toBe(3)
    expect(params.fadeHi).toBe(9)
    expect(params.maxPx).toBe(100)
    expect(params.sticky).toBe(0.9)
    expect(params.cullM).toBe(10)
    expect(params.budget).toBe(7)
  })

  it('THE CANCELLATION: the allocation does not depend on how big the graph is', () => {
    // basisWorld carries the span and k carries 1/span, so the two cancel and `alloc` is a
    // function of the viewport and the camera alone. Two wildly different graphs, same camera:
    const small = probe({ ...VIEW, span: 35 })     // the fixture's level-1 cluster graph
    const large = probe({ ...VIEW, span: 404 })    // the fixture's flat 25-node graph
    const aSmall = alloc(labelFlexParams(35, 5).basisWorld, affineFromProbes(small.origin, small.unitX, small.unitY)!.k, 260)
    const aLarge = alloc(labelFlexParams(404, 5).basisWorld, affineFromProbes(large.origin, large.unitX, large.unitY)!.k, 260)
    expect(aSmall).toBeCloseTo(aLarge, 6)
  })

  it('lands labels fully present at the fit camera and gone ~3x zoomed out', () => {
    const k = (ratio: number) => {
      const p = probe({ ...VIEW, ratio })
      return affineFromProbes(p.origin, p.unitX, p.unitY)!.k
    }
    const basis = labelFlexParams(VIEW.span, 5).basisWorld
    // ratio 1 is the fit; on a 1200x800 stage that is (800 - 60)/40 = 18.5px.
    expect(alloc(basis, k(1), 260)).toBeGreaterThanOrEqual(LABEL_FADE_HI)
    // 2x zoomed out is still inside the band, so the budget still runs…
    expect(alloc(basis, k(2), 260)).toBeGreaterThan(LABEL_FADE_LO)
    // …and past ~3x out it drops under fadeLo, where presence rolls to 0 and every label leaves.
    expect(alloc(basis, k(3.2), 260)).toBeLessThan(LABEL_FADE_LO)
  })
})

describe('THE TORN WINDOW: why the label pass has to run AFTER the repaint', () => {
  // E1 NOTE: the probe path this block describes is GONE — viewportAffine (above) pairs one
  // live frame, so the two halves can no longer disagree. The block is kept because the
  // ordering constraint it motivates (the label pass must read a settled frame) still holds:
  // the closed form must read the bbox and dimensions AFTER the frame's repaint-side writes.
  // The math is also the exact cancellation the closed form preserves (basisWorld carries the
  // span, k carries 1/span — the allocation cannot depend on how big the graph is).
  // `setCustomBBox` only calls scheduleRender (sigma.ts:2341) — it does NOT set needToProcess. So
  // between applying a new bbox and the next refresh, sigma holds two different frames at once:
  // getGraphDimensions() already answers with the NEW box, while normalizationFunction is still
  // the one process() built from the OLD one. graphToViewport composes normalization THEN camera
  // matrix, so a probe taken in that window carries the old span — while `labelFlexParams` reads
  // the new one straight out of our own ref. The span no longer cancels, and the competition runs
  // on an allocation for a frame that was never drawn. On the settle frame the loop then parks,
  // so that wrong label set is what stays on screen until the camera next moves.
  const OLD_SPAN = 200
  const NEW_SPAN = 200 / 1.3426           // the measured settle snap: padded frame -> true extent
  const kAt = (span: number) => {
    const p = probe({ ...VIEW, span })
    return affineFromProbes(p.origin, p.unitX, p.unitY)!.k
  }
  const allocFor = (paramsSpan: number, probeSpan: number) =>
    alloc(labelFlexParams(paramsSpan, 5).basisWorld, kAt(probeSpan), 260)

  it('mis-sizes the allocation by exactly the bbox ratio while the two halves disagree', () => {
    const torn = allocFor(NEW_SPAN, OLD_SPAN)         // params on the new box, probes on the old
    const fresh = allocFor(NEW_SPAN, NEW_SPAN)        // both on the new box (post-repaint)
    expect(torn / fresh).toBeCloseTo(NEW_SPAN / OLD_SPAN, 6)
    expect(Math.abs(torn - fresh)).toBeGreaterThan(4) // ~4.6px on a 1200x800 stage: a real shift
  })

  it('and gets it exactly right once the repaint has rebuilt the normalization', () => {
    // The cancellation only holds when basisWorld and k carry the SAME span — which is the whole
    // reason the allocation is supposed to be independent of how big the graph is.
    expect(allocFor(NEW_SPAN, NEW_SPAN)).toBeCloseTo(allocFor(OLD_SPAN, OLD_SPAN), 6)
  })

  it('and the projected positions the ranking is taken against move too', () => {
    // Not just a size error: every candidate's screen position is computed through the same
    // transform, so the centre-distance ranking is taken against the wrong picture as well.
    const world = { x: 60, y: -40 }
    const torn = sigmaProject(world, { ...VIEW, span: OLD_SPAN })
    const fresh = sigmaProject(world, { ...VIEW, span: NEW_SPAN })
    expect(Math.hypot(torn.x - fresh.x, torn.y - fresh.y)).toBeGreaterThan(20)
  })
})

describe('fillFlexPositions', () => {
  const attrsById = new Map<string, MutablePosition>([['a', { x: 3, y: 4 }], ['b', { x: -7, y: 8 }]])

  it('writes in id order with the y flip folded in', () => {
    const out = new Float32Array(4)
    fillFlexPositions(['a', 'b'], attrsById, -1, out)
    expect([...out]).toEqual([3, -4, -7, -8])
  })

  it('parks a missing node off-screen rather than at the origin', () => {
    // The origin is the viewport centre once projected, i.e. the single best score in the whole
    // competition — a node that vanished mid-frame must not win the top slot by disappearing.
    const out = new Float32Array(4)
    fillFlexPositions(['a', 'gone'], attrsById, -1, out)
    expect(out[2]).toBeGreaterThan(1e6)
    expect(out[3]).toBeGreaterThan(1e6)
  })
})

describe('sameIdSet', () => {
  it('compares by membership, not by identity or order', () => {
    expect(sameIdSet(new Set(['a', 'b']), new Set(['b', 'a']))).toBe(true)
    expect(sameIdSet(new Set(['a']), new Set(['a', 'b']))).toBe(false)
    expect(sameIdSet(new Set(['a']), new Set(['b']))).toBe(false)
    expect(sameIdSet(new Set(), new Set())).toBe(true)
  })
})

describe('the competition, with this app\'s parameters', () => {
  // Six nodes on a line through the world centre, budget 5 — the data-view budget.
  const view = VIEW
  const worlds = [{ x: 10, y: -5 }, { x: 30, y: -5 }, { x: 50, y: -5 }, { x: 70, y: -5 }, { x: 90, y: -5 }, { x: 110, y: -5 }]
  const ids = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5']

  function step(flex: FlexSet, positions: typeof worlds, budget: number, over: Partial<typeof VIEW> = {}) {
    const v = { ...view, ...over }
    const p = probe(v)
    const affine = affineFromProbes(p.origin, p.unitX, p.unitY)!
    const attrsById = new Map<string, MutablePosition>(positions.map((w, i) => [ids[i], { x: w.x, y: w.y }]))
    const pos = new Float32Array(ids.length * 2)
    fillFlexPositions(ids, attrsById, affine.ySign, pos)
    flex.step({
      pos, n: ids.length, k: affine.k, tx: affine.tx, ty: affine.ty,
      width: v.width, height: v.height, params: labelFlexParams(v.span, budget),
    })
    const live = new Set<string>()
    for (const i of flex.active) if (flex.isLive(i)) live.add(ids[i])
    return live
  }

  it('spends exactly the budget, on the nodes nearest the viewport centre', () => {
    const flex = new FlexSet()
    flex.resize(ids.length)
    // World (10, -5) is the bbox centre, so n0 projects onto the middle of the stage.
    const live = step(flex, worlds, 3)
    expect(live.size).toBe(3)
    expect(live).toEqual(new Set(['n0', 'n1', 'n2']))
  })

  it('drops every label when the camera pulls far enough out', () => {
    const flex = new FlexSet()
    flex.resize(ids.length)
    expect(step(flex, worlds, 5).size).toBe(5)
    expect(step(flex, worlds, 5, { ratio: 4 }).size).toBe(0)
  })

  it('culls what is off-stage even with budget to spare', () => {
    const flex = new FlexSet()
    flex.resize(ids.length)
    // Push n5 a long way out; everything else stays put.
    const moved = worlds.map((w, i) => (i === 5 ? { x: 100000, y: -5 } : w))
    const live = step(flex, moved, 6)
    expect(live.has('n5')).toBe(false)
    expect(live.size).toBe(5)
  })

  it('HYSTERESIS: an incumbent holds its slot against a marginally closer challenger', () => {
    const flex = new FlexSet()
    flex.resize(ids.length)
    // Budget 1. n1 starts nearer the centre than n0 and wins.
    let live = step(flex, [{ x: 60, y: -5 }, { x: 30, y: -5 }, ...worlds.slice(2)], 1)
    expect(live).toEqual(new Set(['n1']))
    // Now n0 creeps to just inside n1's distance — 19 units out against n1's 20. With sticky 0.5
    // the incumbent's squared score is halved, so a challenger has to be ~29% closer to win.
    live = step(flex, [{ x: 29, y: -5 }, { x: 30, y: -5 }, ...worlds.slice(2)], 1)
    expect(live).toEqual(new Set(['n1']))
    // Clearly closer (2 units against 20) and it finally takes the slot.
    live = step(flex, [{ x: 12, y: -5 }, { x: 30, y: -5 }, ...worlds.slice(2)], 1)
    expect(live).toEqual(new Set(['n0']))
  })

  it('a ghost is taken out of candidacy by a zero basisMul', () => {
    // How the transition keeps a node on its way out from spending a label slot.
    const flex = new FlexSet()
    flex.resize(ids.length)
    const p = probe(view)
    const affine = affineFromProbes(p.origin, p.unitX, p.unitY)!
    const attrsById = new Map<string, MutablePosition>(worlds.map((w, i) => [ids[i], { x: w.x, y: w.y }]))
    const pos = new Float32Array(ids.length * 2)
    fillFlexPositions(ids, attrsById, affine.ySign, pos)
    // n0 sits dead centre — the best score there is — but it is a ghost.
    const basisMul = Float32Array.from([0, 1, 1, 1, 1, 1])
    flex.step({
      pos, n: ids.length, k: affine.k, tx: affine.tx, ty: affine.ty,
      width: view.width, height: view.height, params: labelFlexParams(view.span, 3), basisMul,
    })
    const live = new Set<string>()
    for (const i of flex.active) if (flex.isLive(i)) live.add(ids[i])
    expect(live.has('n0')).toBe(false)
    expect(live).toEqual(new Set(['n1', 'n2', 'n3']))
  })
})

// ---------------------------------------------------------------------------------------------
// E1: THE CLOSED FORM (sigma-ectomy Part 4). viewportAffine from the owned coordinate authority
// (src/render/viewTransform.ts) replaces the three graphToViewport probes that used to be the
// only source of the world→viewport affine. The tests below assert the closed form equals the
// 3-probe recovery within 1e-9 at several camera states — the guarantee that the replacement is
// exact in f64, with no drift from the fork's own math.
// ---------------------------------------------------------------------------------------------
describe('E1: viewportAffine closed form vs 3-probe recovery', () => {
  // The test fixture from the oracle: f64 sigmaProject at the home camera (x=0.5, y=0.5).
  const VIEW = { span: 200, centre: [10, -5] as [number, number], width: 1200, height: 800, ratio: 1, padding: 30, cr: 1 }

  /** sigmaProject (the existing f64 oracle) — home camera only. */
  function sigmaProject(world: MutablePosition, opts: typeof VIEW): MutablePosition {
    const { span, centre, width, height, ratio, padding, cr } = opts
    const sd = Math.min(width, height) - 2 * padding
    const framedX = 0.5 + (world.x - centre[0]) / span
    const framedY = 0.5 + (world.y - centre[1]) / span
    const clipX = ((framedX - 0.5) / ratio) * 2 * (sd / width) * cr
    const clipY = ((framedY - 0.5) / ratio) * 2 * (sd / height) * cr
    return { x: ((1 + clipX) * width) / 2, y: ((1 - clipY) * height) / 2 }
  }

  /** A generalized f64 oracle that supports any camera x,y (not just 0.5). */
  function sigmaProjectAt(world: MutablePosition, opts: typeof VIEW, cam: { x: number; y: number }): MutablePosition {
    const { span, centre, width, height, ratio, padding, cr } = opts
    const sd = Math.min(width, height) - 2 * padding
    const framedX = 0.5 + (world.x - centre[0]) / span
    const framedY = 0.5 + (world.y - centre[1]) / span
    const clipX = ((framedX - cam.x) / ratio) * 2 * (sd / width) * cr
    const clipY = ((framedY - cam.y) / ratio) * 2 * (sd / height) * cr
    return { x: ((1 + clipX) * width) / 2, y: ((1 - clipY) * height) / 2 }
  }

  function frameOf(ratio: number, cam: { x: number; y: number } = { x: 0.5, y: 0.5 }): ViewFrame {
    return {
      bbox: { x: [VIEW.centre[0] - VIEW.span / 2, VIEW.centre[0] + VIEW.span / 2], y: [VIEW.centre[1] - VIEW.span / 2, VIEW.centre[1] + VIEW.span / 2] },
      camera: { x: cam.x, y: cam.y, ratio, angle: 0 },
      dimensions: { width: VIEW.width, height: VIEW.height },
      padding: VIEW.padding,
    }
  }

  function probeAffine(ratio: number, cam: { x: number; y: number } = { x: 0.5, y: 0.5 }) {
    const opts = { ...VIEW, ratio }
    const origin = sigmaProjectAt({ x: 0, y: 0 }, opts, cam)
    const unitX = sigmaProjectAt({ x: 1, y: 0 }, opts, cam)
    const unitY = sigmaProjectAt({ x: 0, y: 1 }, opts, cam)
    return affineFromProbes(origin, unitX, unitY)!
  }

  it('equals the 3-probe recovery within 1e-9 at the home camera, several zooms', () => {
    for (const ratio of [1, 0.4, 2.5, 5]) {
      const closed = viewportAffine(frameOf(ratio))!
      const probed = probeAffine(ratio)
      expect(Math.abs(closed.k - probed.k)).toBeLessThan(1e-9)
      expect(Math.abs(closed.tx - probed.tx)).toBeLessThan(1e-9)
      expect(Math.abs(closed.ty - probed.ty)).toBeLessThan(1e-9)
      expect(Math.abs(closed.ySign - probed.ySign)).toBeLessThan(1e-9)
    }
  })

  it('equals the 3-probe recovery within 1e-9 when the camera is panned (not just home)', () => {
    const cams = [{ x: 0.5, y: 0.5 }, { x: 0.82, y: 0.14 }, { x: 0.3, y: 0.7 }]
    for (const cam of cams) {
      const closed = viewportAffine(frameOf(1, cam))!
      const probed = probeAffine(1, cam)
      expect(Math.abs(closed.k - probed.k)).toBeLessThan(1e-9)
      expect(Math.abs(closed.tx - probed.tx)).toBeLessThan(1e-9)
      expect(Math.abs(closed.ty - probed.ty)).toBeLessThan(1e-9)
      expect(Math.abs(closed.ySign - probed.ySign)).toBeLessThan(1e-9)
    }
  })

  it('projects arbitrary world points the same as the oracle (home camera, ratio 1)', () => {
    const closed = viewportAffine(frameOf(1))!
    for (const w of [{ x: 0, y: 0 }, { x: 55, y: -30 }, { x: -120, y: 87.5 }]) {
      const expected = sigmaProject(w, VIEW)
      expect(w.x * closed.k + closed.tx).toBeCloseTo(expected.x, 9)
      expect(w.y * closed.ySign * closed.k + closed.ty).toBeCloseTo(expected.y, 9)
    }
  })
})
