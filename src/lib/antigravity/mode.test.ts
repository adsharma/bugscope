import { describe, it, expect } from 'vitest'
import type { GraphClusterLevel, NormalizedGraphData } from '../../types/graph.ts'
import { getClusterNodeId } from '../../graph/clusters.ts'
import { normalizeGraphData } from '../../graph/normalize.ts'
import { buildClusteredGraphFixture } from '../../fixtures/graphFixtures.ts'
import { buildIndex } from '../sage/force/core/graph.ts'
import { toForceGraphInput } from '../forceSeam.ts'
import { wheelNotches, wheelNotchesSigned } from '../../input/captorUtils.ts'
import { buildAntigravityGraph } from './graph.ts'
import { buildParentOrbit, minRingForOrbit, ORBIT_PAD_DEFAULT, type ParentOrbit } from './orbit.ts'
import { buildAntigravityField, createAntigravityField } from './field.ts'
import { DISCLOSURE_DEFAULTS } from './disclosure.ts'
import {
  ANTIGRAVITY_DEFAULT_ZOOM,
  ANTIGRAVITY_LAYOUT_PARAMS,
  ANTIGRAVITY_LEVER_DEFAULTS,
  ANTIGRAVITY_ROOM_WINDOW_FRAMES,
  antigravityParams,
  apparentOf,
  assertModeExclusive,
  createWheelInbox,
  effectiveRing,
  ringDisplacement,
  roomOf,
  shouldPreventDoubleClick,
  snapshotRing,
  syncAntigravityState,
  toDisclosureLevers,
  wheelDirection,
  wheelDisposition,
  writeAntigravitySizes,
  type AntigravityView,
} from './mode.ts'

// A2's wiring layer. The physics is pinned in well/disclosure and the geometry in orbit/field/graph;
// what is asserted here is everything the FRAME would otherwise have owned inline — the wheel inbox's
// clamp-and-chunk contract, the ring floor, the size channel, the two picture signals, and the state
// carry-over across a graph rebuild (which is the one place q can be silently lost).

const fixture = (): NormalizedGraphData => normalizeGraphData(buildClusteredGraphFixture())
const levelsOf = (graph: NormalizedGraphData): GraphClusterLevel[] => graph.clusterLevels ?? []
const L1_A = getClusterNodeId(1, 0)

function ringOf(sizes: number[], parentId = 'p'): ParentOrbit {
  const ranking = sizes.map((_, i) => `c${i}`)
  const sizeOf = (id: string) => sizes[ranking.indexOf(id)] ?? 1
  return buildParentOrbit({ parentId, ranking, sizeOf, capacity: 14, pad: ORBIT_PAD_DEFAULT })
}

describe('effectiveRing — the global ring floor', () => {
  it('is the lever when every orbit already clears itself', () => {
    const orbit = ringOf([1, 1, 1, 1, 1, 1, 1, 1, 1])       // nine even children: ~1.24
    expect(minRingForOrbit(orbit)).toBeLessThan(1.4)
    expect(effectiveRing([orbit], 1.4)).toBe(1.4)
  })

  it('is raised to the WORST orbit — the A1 finding the default ring violates', () => {
    // A single child needs ~1.7: at the 1.4 default its disc sits inside its host's.
    const single = ringOf([1])
    const floor = minRingForOrbit(single)
    expect(floor).toBeGreaterThan(1.4)
    expect(effectiveRing([single], 1.4)).toBeCloseTo(floor, 12)
    // …and one bad orbit lifts the whole picture, because ForceParams.radial.ring is global.
    expect(effectiveRing([ringOf([1, 1, 1, 1, 1, 1, 1, 1, 1]), single], 1.4)).toBeCloseTo(floor, 12)
  })

  it('is the lever itself when there is nothing on screen', () => {
    expect(effectiveRing([], 1.4)).toBe(1.4)
  })
})

describe('the wheel direction', () => {
  it('is the captor\'s own zoom-in convention, whatever unit it is handed', () => {
    // delta > 0 is the captor's zoom-IN direction (mouseCaptor picks 1/zoomingRatio for it), which is
    // also the sign `wheelNotchesSigned` produces — see input/captorUtils.ts.
    expect(wheelDirection(1)).toBe(1)
    expect(wheelDirection(-1)).toBe(-1)
    expect(wheelDirection(wheelNotchesSigned({ deltaY: -120, deltaMode: 0 }))).toBe(1)
    expect(wheelDirection(wheelNotchesSigned({ deltaY: 120, deltaMode: 0 }))).toBe(-1)
  })

  it('measures one deliberate notch as UNDER the per-event clamp, and a fling as over it', () => {
    expect(wheelNotches({ deltaY: -120, deltaMode: 0 })).toBeLessThan(DISCLOSURE_DEFAULTS.wheelDeltaClamp)
    expect(wheelNotches({ deltaY: -4800, deltaMode: 0 })).toBeGreaterThan(DISCLOSURE_DEFAULTS.wheelDeltaClamp)
  })
})

describe('wheelDisposition — the wheel is ONE instrument in-mode', () => {
  const at = (inMode: boolean, hasTarget: boolean, cameraModifier = false) =>
    wheelDisposition({ inMode, cameraModifier, hasTarget })

  it('injects when a target resolves, and is INERT when none does — never the camera', () => {
    expect(at(true, true)).toBe('inject')
    // The contract A2 did not have: empty stage / a leaf / an edge with no seat nearby is claimed
    // anyway (preventSigmaDefault) and does nothing. k-zoom is OFF on the wheel path in-mode.
    expect(at(true, false)).toBe('inert')
  })

  it('keeps ctrl/cmd + wheel as the one camera escape hatch, target or not', () => {
    expect(at(true, true, true)).toBe('camera')
    expect(at(true, false, true)).toBe('camera')
  })

  it('is the camera for every input out of mode — the pre-mode behaviour, unconditionally', () => {
    expect(at(false, false)).toBe('camera')
    expect(at(false, true)).toBe('camera')
    expect(at(false, true, true)).toBe('camera')
  })

  it('claims the event in both in-mode dispositions and in neither camera one', () => {
    // The whole point of the three-way answer: `inject` and `inert` are the same answer for the
    // captor, which is what makes the wheel mean exactly one thing everywhere inside the mode.
    const claimed = (d: ReturnType<typeof wheelDisposition>) => d !== 'camera'
    expect([at(true, true), at(true, false)].map(claimed)).toEqual([true, true])
    expect([at(true, true, true), at(false, true)].map(claimed)).toEqual([false, false])
  })
})

describe('shouldPreventDoubleClick — the OTHER k-zoom on the pointer', () => {
  it('neutralizes the captor\'s 2.2x double-click zoom in-mode, with no modifier reprieve', () => {
    expect(shouldPreventDoubleClick({ inMode: true, fromTouch: false })).toBe(true)
  })

  it('leaves double-tap alone: touch is out of scope for the mode', () => {
    // Both captors are relayed through the SAME dispatcher event, so this is the only thing keeping
    // a prevent from writing back onto the touch coords the touch captor is about to test.
    expect(shouldPreventDoubleClick({ inMode: true, fromTouch: true })).toBe(false)
  })

  it('is off out of mode', () => {
    expect(shouldPreventDoubleClick({ inMode: false, fromTouch: false })).toBe(false)
    expect(shouldPreventDoubleClick({ inMode: false, fromTouch: true })).toBe(false)
  })
})

describe('WheelInbox — record-and-wake for the wheel', () => {
  const drainLog = (clamp: number, posts: Array<[string, number, 1 | -1]>) => {
    const inbox = createWheelInbox()
    for (const [id, magnitude, direction] of posts) inbox.post(id, magnitude, direction, clamp)
    const log: Array<[string, number, number]> = []
    inbox.drain(clamp, (id, magnitude, direction) => log.push([id, magnitude, direction]))
    return { inbox, log }
  }

  // Magnitudes are NOTCHES now (one mouse detent = 1), and the clamp is the module's own default of 3
  // — so these rows read as gestures rather than as raw deltaY arithmetic.
  const CLAMP = DISCLOSURE_DEFAULTS.wheelDeltaClamp

  it('starts empty and empties on drain — the frame\'s park veto reads this', () => {
    const inbox = createWheelInbox()
    expect(inbox.isEmpty()).toBe(true)
    inbox.post('a', 1, 1, CLAMP)
    expect(inbox.isEmpty()).toBe(false)
    inbox.drain(CLAMP, () => {})
    expect(inbox.isEmpty()).toBe(true)
  })

  it('CLAMPS PER EVENT but lets several events in one frame add up', () => {
    // The distinction the whole class exists for: a 40-notch momentum fling is worth one clamp…
    expect(drainLog(CLAMP, [['a', 40, 1]]).log).toEqual([['a', CLAMP, 1]])
    // …while three ordinary notches in one frame are worth three notches.
    expect(drainLog(CLAMP, [['a', 1, 1], ['a', 1, 1], ['a', 1, 1]]).log)
      .toEqual([['a', CLAMP, 1]])                            // 3 total, exactly one chunk
    // …and a coarse-wheel gesture over one clamp is chunked, reproducing the per-event sequence.
    expect(drainLog(CLAMP, [['a', 2.5, 1], ['a', 2.5, 1], ['a', 2.5, 1]]).log)
      .toEqual([['a', 3, 1], ['a', 3, 1], ['a', 1.5, 1]])    // 7.5 total, chunked at the clamp
  })

  it('nets a mid-frame reversal, and keeps hosts apart', () => {
    expect(drainLog(CLAMP, [['a', 2, 1], ['a', 0.5, -1]]).log).toEqual([['a', 1.5, 1]])
    const { log } = drainLog(CLAMP, [['a', 1, 1], ['b', 1, -1]])
    expect(log).toEqual([['a', 1, 1], ['b', 1, -1]])
  })

  it('drops a zero (or negative) magnitude rather than creating an entry', () => {
    const inbox = createWheelInbox()
    inbox.post('a', 0, 1, CLAMP)
    expect(inbox.isEmpty()).toBe(true)
  })

  it('rejects everything at a zero clamp, and cannot spin if one reaches the drain', () => {
    // post() clamps too, so a zero clamp is "no input allowed" rather than a divide-by-zero.
    expect(drainLog(0, [['a', 2, 1]]).log).toEqual([])
    // …and a clamp that changed between the post and the drain still terminates, in one chunk.
    const inbox = createWheelInbox()
    inbox.post('a', 2, 1, CLAMP)
    const log: Array<[string, number]> = []
    inbox.drain(0, (id, magnitude) => log.push([id, magnitude]))
    expect(log).toEqual([['a', 2]])
  })

  it('names the hosts it holds, for the frame\'s per-host signal work', () => {
    const inbox = createWheelInbox()
    inbox.post('a', 1, 1, CLAMP)
    inbox.post('b', 1, 1, CLAMP)
    expect([...inbox.ids()]).toEqual(['a', 'b'])
    inbox.clear()
    expect([...inbox.ids()]).toEqual([])
  })
})

describe('writeAntigravitySizes — the style resolver\'s size channel', () => {
  const orbit = ringOf([1, 1, 1], 'p')
  const ids = ['c0', 'c1', 'c2', 'other', 'p']         // lexical, i.e. the kernel's own slot order
  const indexOf = (id: string) => ids.indexOf(id)

  const fieldAt = (q: number) => {
    const state = { q: () => q, kick: () => 0 }
    return buildAntigravityField({ count: ids.length, indexOf, orbits: [orbit], state }, createAntigravityField())
  }

  it('is collideRadius x collideMul — the disk the sim is actually arranging by', () => {
    const out = writeAntigravitySizes(
      { orbits: [orbit], field: fieldAt(1), indexOf, collideRadius: 10 },
      new Map(),
    )
    expect(out.get('c0')).toBeCloseTo(10, 9)               // a committed seat claims its own unit disk
    expect(out.get('p')).toBeCloseTo(10 * orbit.hostS, 4)  // the host, fully packed (f32 channel)
  })

  it('draws a seat at EXACTLY q=0 at size 0 — hidden, and therefore unpickable', () => {
    const out = writeAntigravitySizes(
      { orbits: [orbit], field: fieldAt(0), indexOf, collideRadius: 10 },
      new Map(),
    )
    expect(out.get('c0')).toBe(0)
    expect(out.get('p')).toBeCloseTo(10, 9)                // …and its host is back to one unit disk
  })

  // THE CLAIM THE OLD DOC MADE AND THE CODE DOES NOT: "q = 0 ⇒ unpickable" is only true AT zero. A
  // peeking seat — the ~8 frames a sub-threshold push lasts — is drawn at a small nonzero size and is
  // a perfectly legal pick, which is exactly why the wheel has to filter for CANDIDACY and why the
  // gesture latches. Pinned so the honest version cannot quietly regress to the flattering one.
  it('draws a PEEKING seat at a small NONZERO size — pickable, and not a wheel target', () => {
    const out = writeAntigravitySizes(
      { orbits: [orbit], field: fieldAt(0.08), indexOf, collideRadius: 10 },
      new Map(),
    )
    const seat = out.get('c0')!
    expect(seat).toBeGreaterThan(0)
    expect(seat).toBeLessThan(10)
  })

  it('leaves everything no orbit names ALONE, so the plateau answer still applies', () => {
    const out = writeAntigravitySizes(
      { orbits: [orbit], field: fieldAt(1), indexOf, collideRadius: 10 },
      new Map(),
    )
    expect(out.has('other')).toBe(false)
  })

  it('reuses the map (cleared first) — one channel object for the mode\'s whole life', () => {
    const held = new Map<string, number>([['stale', 99]])
    const out = writeAntigravitySizes(
      { orbits: [orbit], field: fieldAt(1), indexOf, collideRadius: 10 },
      held,
    )
    expect(out).toBe(held)
    expect(held.has('stale')).toBe(false)
  })
})

describe('the two picture signals', () => {
  it('Â is the host disk\'s radius against a fraction of the short side, clamped', () => {
    const base = { collideRadius: 10, hostS: 2, width: 800, height: 400 }
    // radius = 10 * 2 * k px; the reference is 0.5 * 400 = 200px.
    expect(apparentOf({ ...base, k: 1 })).toBeCloseTo(20 / 200, 9)
    expect(apparentOf({ ...base, k: 10 })).toBe(1)               // clamped, not 1.0+
    expect(apparentOf({ ...base, k: 0 })).toBe(0)
    // A viewport with no area cannot answer.
    expect(apparentOf({ ...base, k: 1, width: 0, height: 0 })).toBe(0)
    // The sign of k never matters (the affine's ySign lives elsewhere).
    expect(apparentOf({ ...base, k: -1 })).toBeCloseTo(20 / 200, 9)
  })

  it('D̂ is the mean ring displacement over the footprint, and defaults to "plenty"', () => {
    expect(roomOf(0, 3, 10)).toBe(0)                            // nothing budged: fully crowded
    expect(roomOf(15, 3, 10)).toBeCloseTo(0.5, 9)
    expect(roomOf(100, 3, 10)).toBe(1)                          // clamped
    expect(roomOf(5, 0, 10)).toBe(1)                            // nothing to measure ⇒ no veto
    expect(roomOf(5, 3, 0)).toBe(1)
  })

  // THE FIX FOR A ONE-WAY VETO. A snapshot taken this frame has measured nothing, and answering 0 there
  // pinned the effective barrier at its max clamp from frame zero of EVERY gesture — so `roomVeto`'s
  // documented "plenty of room ⇒ no penalty" case was unreachable and the lever could only ever punish.
  it('D̂ is "plenty" until the snapshot has aged past the gesture window', () => {
    expect(ANTIGRAVITY_ROOM_WINDOW_FRAMES).toBeGreaterThan(0)
    for (let age = 0; age < ANTIGRAVITY_ROOM_WINDOW_FRAMES; age++) {
      expect(roomOf(0, 3, 10, age)).toBe(1)                     // no answer yet, NOT "no room"
    }
    // …and past it the real shortfall applies, in both directions.
    expect(roomOf(0, 3, 10, ANTIGRAVITY_ROOM_WINDOW_FRAMES)).toBe(0)
    expect(roomOf(15, 3, 10, ANTIGRAVITY_ROOM_WINDOW_FRAMES)).toBeCloseTo(0.5, 9)
    expect(roomOf(100, 3, 10, ANTIGRAVITY_ROOM_WINDOW_FRAMES)).toBe(1)
  })

  it('snapshots a ring and measures how far it travelled', () => {
    const orbit = ringOf([1, 1], 'p')
    const ids = ['c0', 'c1', 'p']
    const indexOf = (id: string) => ids.indexOf(id)
    const before = new Float32Array([0, 0, 10, 0, 5, 5])
    const snapshot = snapshotRing(orbit, before, indexOf)
    expect(snapshot.ids).toEqual(['c0', 'c1'])                  // seats only — never the host
    expect(snapshot.frames).toBe(0)                             // …and it has measured nothing yet
    expect(ringDisplacement(snapshot, before, indexOf)).toEqual({ sum: 0, count: 2 })
    const after = new Float32Array([3, 4, 10, 0, 5, 5])         // c0 moved 5
    expect(ringDisplacement(snapshot, after, indexOf)).toEqual({ sum: 5, count: 2 })
  })

  it('ignores a seat the kernel does not hold, in both halves', () => {
    const orbit = ringOf([1, 1], 'p')
    const held = ['c1']
    const indexOf = (id: string) => held.indexOf(id)
    const positions = new Float32Array([7, 7])
    const snapshot = snapshotRing(orbit, positions, indexOf)
    expect(Number.isNaN(snapshot.at[0])).toBe(true)             // c0 has no slot
    expect(ringDisplacement(snapshot, positions, indexOf)).toEqual({ sum: 0, count: 1 })
  })
})

describe('assertModeExclusive', () => {
  it('throws only when a band and a disclosure are BOTH live', () => {
    expect(() => assertModeExclusive(null, null)).not.toThrow()
    expect(() => assertModeExclusive({}, null)).not.toThrow()
    expect(() => assertModeExclusive(null, {})).not.toThrow()
    expect(() => assertModeExclusive({}, {})).toThrow(/cannot both be live/)
  })
})

describe('the levers', () => {
  it('are ABSOLUTE, and default to the physics module\'s own values', () => {
    // The four header selects were relative multipliers because a header has no room for a range.
    // The panel has ranges, so every lever is now the value the physics receives — and "untouched"
    // has to still mean exactly DISCLOSURE_DEFAULTS or the calibration session starts from a lie.
    expect(toDisclosureLevers(ANTIGRAVITY_LEVER_DEFAULTS)).toEqual(DISCLOSURE_DEFAULTS)
  })

  it('hand every DisclosureLevers key straight through', () => {
    const turned = toDisclosureLevers({
      ...ANTIGRAVITY_LEVER_DEFAULTS,
      escapeGain: 0.12,
      kickGain: 0.02,
      wellDepth: 2,
      escapeBarrier: 0.45,
      escapeDamping: 0.4,
      barrierFloor: 0.1,
      deadband: 0.01,
      apparentEase: 0.5,
      roomVeto: 0.25,
      wheelDeltaClamp: 200,
      kickMax: 3,
      kickDecay: 0.95,
      driveWindowFrames: 5,
    })
    expect(turned).toEqual({
      W: 2,
      qb0: 0.45,
      damping: 0.4,
      qbMin: 0.1,
      apparentEase: 0.5,
      roomVeto: 0.25,
      driveWindowFrames: 5,
      escapeGain: 0.12,
      wheelDeltaClamp: 200,
      kickGain: 0.02,
      kickMax: 3,
      kickDecay: 0.95,
      deadband: 0.01,
    })
  })

  // THE OPERATING POINT, asserted where a future retune has to walk past it. These are not feel
  // choices: they are the values at which one notch peeks, three quick notches commit and slow idle
  // scrolling does nothing (pinned as trajectories in disclosure.test.ts). What is pinned here is the
  // UNIT — everything is notches, so the numbers mean the same thing on every device.
  it('denominate the wheel in NOTCHES, at the derived operating point', () => {
    expect(ANTIGRAVITY_LEVER_DEFAULTS.driveWindowFrames).toBe(8)
    expect(ANTIGRAVITY_LEVER_DEFAULTS.escapeGain).toBe(7.2)
    // escapeGain ≡ 0.9 bars for ONE notch dropped into a τ-frame window.
    expect(ANTIGRAVITY_LEVER_DEFAULTS.escapeGain / ANTIGRAVITY_LEVER_DEFAULTS.driveWindowFrames)
      .toBeCloseTo(0.9, 12)
    // The sustained commit divide, in notches per SECOND at 60Hz: ~8.3/s.
    expect(60 / ANTIGRAVITY_LEVER_DEFAULTS.escapeGain).toBeCloseTo(8.333, 3)
    // A clamp of a few notches actually clamps; the old 120 was raw deltaY, i.e. exactly one notch.
    expect(ANTIGRAVITY_LEVER_DEFAULTS.wheelDeltaClamp).toBe(3)
    expect(ANTIGRAVITY_LEVER_DEFAULTS.wheelDeltaClamp).toBeGreaterThan(1)
    // chargeMul saturates at 1 + kickMax = 20x, and one notch alone is a visible expulsion.
    expect(ANTIGRAVITY_LEVER_DEFAULTS.kickGain).toBe(6)
    expect(1 + ANTIGRAVITY_LEVER_DEFAULTS.kickMax).toBe(20)
  })

  it('open the mode at a still frame and a slightly-out zoom (the calibration directives)', () => {
    expect(ANTIGRAVITY_LEVER_DEFAULTS.autoFrame).toBe(false)
    expect(ANTIGRAVITY_LEVER_DEFAULTS.zoom).toBe(ANTIGRAVITY_DEFAULT_ZOOM)
    // Sigma convention: > 1 is zoomed OUT of the pinned frame, i.e. margin for the first push.
    expect(ANTIGRAVITY_DEFAULT_ZOOM).toBeGreaterThan(1)
  })

  it('turn collision ON in mode — the unit every disk and ring radius is measured in', () => {
    expect(ANTIGRAVITY_LAYOUT_PARAMS.collideRadius).toBeGreaterThan(0)
  })
})

describe('syncAntigravityState — the state that outlives a swap', () => {
  const source = fixture()
  const levels = levelsOf(source)

  const buildView = (
    committed: Set<string>,
    levers = ANTIGRAVITY_LEVER_DEFAULTS,
  ): { view: AntigravityView; kernelIds: string[] } => {
    const built = buildAntigravityGraph(source, levels, {
      committed,
      capacity: { capacity: levers.orbitCapacity },
    })
    const kernelIds = buildIndex(toForceGraphInput(built.graph)).ids
    return {
      view: {
        levers: toDisclosureLevers(levers),
        orbits: built.orbits,
        candidateIds: built.candidateIds,
        committed,
        ring: effectiveRing(built.orbits, levers.ring),
        radialStrength: levers.radialStrength,
        collideRadius: ANTIGRAVITY_LAYOUT_PARAMS.collideRadius,
        apparentRef: levers.apparentRef,
        wheelStageSlop: levers.wheelStageSlop,
        dragMode: levers.dragNodes ? 'node' : 'pan',
        autoFrame: levers.autoFrame,
        zoom: levers.zoom,
        onCommitted: () => {},
      },
      kernelIds,
    }
  }

  it('sizes the field at the kernel\'s body count, so the frame can never grow it', () => {
    const { view, kernelIds } = buildView(new Set())
    const state = syncAntigravityState(null, view, kernelIds)
    expect(state).not.toBeNull()
    expect(state!.field.count).toBe(kernelIds.length)
    expect(state!.field.collideMul.length).toBeGreaterThanOrEqual(kernelIds.length)
    expect(state!.field.radial.ring).toBeCloseTo(view.ring, 12)
  })

  // The grow guard is armed HERE, not by the caller. It used to be left null and re-armed by hand in
  // GraphView on the one path that happened to remember; a null silently disables the guard.
  it('arms `published` with the very arrays antigravityParams hands the kernel', () => {
    const { view, kernelIds } = buildView(new Set())
    const state = syncAntigravityState(null, view, kernelIds)!
    const params = antigravityParams(state)
    expect(state.published).not.toBeNull()
    expect(state.published!.collideMul).toBe(params.collideMul)
    expect(state.published!.chargeMul).toBe(params.chargeMul)
    // …and the SECOND state (the levers path, no swap) is armed too.
    const again = syncAntigravityState(state, buildView(new Set()).view, kernelIds)!
    expect(again.published!.collideMul).toBe(again.field.collideMul)
  })

  it('carries q across a graph rebuild — a gesture survives the swap it caused', () => {
    const first = buildView(new Set())
    const state = syncAntigravityState(null, first.view, first.kernelIds)!
    state.disclosure.setQ(L1_A, 1)
    // The commit spawns a generation: a new graph, a new kernel, a new dense order.
    const second = buildView(new Set([L1_A]))
    const next = syncAntigravityState(state, second.view, second.kernelIds)!
    expect(next.disclosure).toBe(state.disclosure)          // the very same book of wells
    expect(next.disclosure.q(L1_A)).toBe(1)
    expect(next.field.count).toBe(second.kernelIds.length)  // …re-projected onto the new slot order
    // And the size channel now knows about the newly displayed children.
    const seat = second.view.orbits.find(orbit => orbit.hostId === L1_A)!.seats[0].id
    expect(next.sizeById.get(seat)).toBeGreaterThan(0)
  })

  it('rebuilds the physics on a lever change and re-seeds every committed host', () => {
    const first = buildView(new Set())
    const state = syncAntigravityState(null, first.view, first.kernelIds)!
    state.disclosure.setQ(L1_A, 1)
    const hotter = buildView(new Set([L1_A]), { ...ANTIGRAVITY_LEVER_DEFAULTS, escapeGain: 0.12 })
    const next = syncAntigravityState(state, hotter.view, hotter.kernelIds)!
    expect(next.disclosure).not.toBe(state.disclosure)      // levers are constructor-only
    expect(next.disclosure.isCommitted(L1_A)).toBe(true)    // …but a commit is real state
    expect(next.disclosure.tuning.escapeGain).toBeCloseTo(0.12, 12)
  })

  it('builds the field with the radial strength the levers name', () => {
    const soft = buildView(new Set(), { ...ANTIGRAVITY_LEVER_DEFAULTS, radialStrength: 0.25 })
    const state = syncAntigravityState(null, soft.view, soft.kernelIds)!
    expect(state.field.radial.strength).toBeCloseTo(0.25, 12)
  })

  it('keeps the same physics when the lever bag is a fresh object with the same values', () => {
    const first = buildView(new Set())
    const state = syncAntigravityState(null, first.view, first.kernelIds)!
    const again = buildView(new Set())
    const next = syncAntigravityState(state, again.view, again.kernelIds)!
    expect(next.disclosure).toBe(state.disclosure)
  })

  it('drops everything when the mode is off', () => {
    const { view, kernelIds } = buildView(new Set())
    const state = syncAntigravityState(null, view, kernelIds)
    expect(syncAntigravityState(state, null, kernelIds)).toBeNull()
  })

  // THE OFF -> ON CYCLE. Exit returns null, so a re-entry has no `prev` and the lever path's
  // prev-based restore never runs — while App's committed set is PERMANENT, so the incoming graph
  // still draws those hosts' children. Without view.committed the wells come back at q = 0 and every
  // one of those children is snapped shut behind a parent the user opened.
  it('restores App\'s committed hosts on a FRESH entry, not just across a lever rebuild', () => {
    const first = buildView(new Set())
    const opened = syncAntigravityState(null, first.view, first.kernelIds)!
    opened.disclosure.setQ(L1_A, 1)
    expect(opened.disclosure.isCommitted(L1_A)).toBe(true)

    // The commit reached App, which spawned the generation and remembers the host forever…
    const committed = new Set([L1_A])
    // …then the toggle goes off (the mode's whole state dies with it) and on again.
    expect(syncAntigravityState(opened, null, first.kernelIds)).toBeNull()
    const again = buildView(committed)
    const reentered = syncAntigravityState(null, again.view, again.kernelIds)!

    expect(reentered.disclosure.q(L1_A)).toBe(1)
    expect(reentered.disclosure.isCommitted(L1_A)).toBe(true)
    // …and the ring the graph is drawing is drawn at a real radius rather than at 0.
    const seat = again.view.orbits.find(orbit => orbit.hostId === L1_A)!.seats[0].id
    expect(reentered.sizeById.get(seat)).toBeGreaterThan(0)
  })

  it('does NOT resurrect a committed host this picture does not contain', () => {
    // The database-switch hazard: cluster ids are per-world (`__cluster__:{L}:{c}`), so a committed
    // set carried across worlds would name a stranger. Anything with no ring in THIS picture is not
    // a legal wheel target and must not be a legal restore either.
    const { view, kernelIds } = buildView(new Set())
    const foreign = '__cluster__:9:99'
    expect(view.candidateIds.has(foreign)).toBe(false)
    const state = syncAntigravityState(null, { ...view, committed: new Set([foreign]) }, kernelIds)!
    expect(state.disclosure.q(foreign)).toBe(0)
    expect(state.disclosure.isCommitted(foreign)).toBe(false)
  })

  // THE EXIT DROPS PENDING WHEEL INPUT. Not tidiness: a non-empty wheel inbox VETOES the frame loop's
  // park, and the only drain is the in-mode step this exit just switched off.
  it('clears the wheel inbox on a mode exit — the park veto has no other release', () => {
    const { view, kernelIds } = buildView(new Set())
    const inbox = createWheelInbox()
    const state = syncAntigravityState(null, view, kernelIds, inbox)
    inbox.post(L1_A, 100, 1, 120)                           // a wheel landing in the exit's frame window
    expect(inbox.isEmpty()).toBe(false)
    expect(syncAntigravityState(state, null, kernelIds, inbox)).toBeNull()
    expect(inbox.isEmpty()).toBe(true)
  })

  it('leaves a live gesture\'s input alone across a swap that stays in mode', () => {
    const first = buildView(new Set())
    const inbox = createWheelInbox()
    const state = syncAntigravityState(null, first.view, first.kernelIds, inbox)!
    inbox.post(L1_A, 100, 1, 120)
    // A spawn: new graph, new kernel, same mode — the delta is still aimed at a host that exists.
    const second = buildView(new Set([L1_A]))
    expect(syncAntigravityState(state, second.view, second.kernelIds, inbox)).not.toBeNull()
    expect(inbox.isEmpty()).toBe(false)
  })
})

describe('antigravityParams — publishing and RETRACTING the dense channels', () => {
  it('publishes the field\'s own arrays, by identity', () => {
    const source = fixture()
    const built = buildAntigravityGraph(source, levelsOf(source), { committed: new Set<string>() })
    const kernelIds = buildIndex(toForceGraphInput(built.graph)).ids
    const state = syncAntigravityState(null, {
      levers: {},
      orbits: built.orbits,
      candidateIds: built.candidateIds,
      committed: new Set<string>(),
      ring: 1.4,
      radialStrength: 0.6,
      collideRadius: 10,
      apparentRef: 0.5,
      autoFrame: false,
      zoom: ANTIGRAVITY_DEFAULT_ZOOM,
      wheelStageSlop: 24,
      dragMode: 'pan',
      onCommitted: () => {},
    }, kernelIds)!
    const params = antigravityParams(state)
    expect(params.collideMul).toBe(state.field.collideMul)
    expect(params.chargeMul).toBe(state.field.chargeMul)
    expect(params.radial).toBe(state.field.radial)
  })

  it('retracts by naming every key undefined — applyPlanParams then DELETES them', () => {
    const params = antigravityParams(null)
    for (const key of ['collideMul', 'chargeMul', 'radial', 'nodeS'] as const) {
      expect(key in params).toBe(true)
      expect(params[key]).toBeUndefined()
    }
  })
})
