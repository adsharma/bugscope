import { describe, it, expect } from 'vitest'
import type { GraphNode } from '../types/graph.ts'
import type { MutablePosition } from './forceSeam.ts'
import { KeyedTweenLayer } from './sage/field/lod/keyedTween.ts'
import type { TweenTarget } from './sage/field/lod/keyedTween.ts'
import {
  TRANSITION_EASE,
  TRANSITION_EXIT_RADIUS,
  TRANSITION_MAX_FRAMES,
  TRANSITION_RADIUS_FRACTION,
  applyTweenFrame,
  bboxSpan,
  fillTweenTargets,
  isTransitionDone,
  reconcileOptsFor,
  seedTargets,
  transitionEndEpsilon,
  unionNodes,
} from './drillTransition.ts'
import type { OutgoingNode } from './drillTransition.ts'

const node = (id: string): GraphNode => ({ id, name: id, label: 'Bug' })
const out = (id: string, x: number, y: number, size = 10): OutgoingNode => ({ node: node(id), x, y, size })
const attrs = (entries: Array<[string, number, number]>): Map<string, MutablePosition> =>
  new Map(entries.map(([id, x, y]) => [id, { x, y }]))

describe('bboxSpan', () => {
  it('is the larger of the two dimensions', () => {
    expect(bboxSpan({ x: [-10, 10], y: [-2, 2] })).toBe(20)
    expect(bboxSpan({ x: [-1, 1], y: [-50, 50] })).toBe(100)
  })

  it('is 0 for no pinned frame at all', () => {
    expect(bboxSpan(null)).toBe(0)
  })
})

describe('reconcileOptsFor', () => {
  it('scales both radii to the frame span', () => {
    const opts = reconcileOptsFor(200)
    expect(opts.adoptRadius).toBeCloseTo(200 * TRANSITION_RADIUS_FRACTION, 10)
    expect(opts.mergeRadius).toBe(opts.adoptRadius)
    expect(opts.ease).toBe(TRANSITION_EASE)
    expect(opts.exitRadius).toBe(TRANSITION_EXIT_RADIUS)
  })

  it('never collapses to a zero reach on a degenerate frame', () => {
    // A span of 0 (no pin yet) must not produce radius 0, which would make every enter a pop and
    // every exit a fade-in-place — the transition would silently stop being a transition.
    expect(reconcileOptsFor(0).adoptRadius).toBeGreaterThan(0)
  })

  it('reaches across the worst drill the clustered fixture asks for', () => {
    // Measured on the fixture: a leaf drill settles into a 187-unit span, and the furthest a leaf
    // node sits from the cluster ghost it came from is ~116 units.
    expect(reconcileOptsFor(187).adoptRadius).toBeGreaterThan(116)
  })
})

describe('transitionEndEpsilon', () => {
  it('scales with the frame and stays strictly positive', () => {
    expect(transitionEndEpsilon(1000)).toBeCloseTo(1, 10)
    expect(transitionEndEpsilon(0)).toBeGreaterThan(0)
  })
})

describe('unionNodes', () => {
  it('keeps incoming order first, then appends only the nodes that are leaving', () => {
    const next = [node('a'), node('b')]
    const outgoing = [out('b', 0, 0), out('c', 5, 5), out('d', 9, 9)]
    const { nodes, exitingIds } = unionNodes(next, outgoing)
    expect(nodes.map(n => n.id)).toEqual(['a', 'b', 'c', 'd'])
    // 'b' survives, so it is NOT exiting even though it appears in the outgoing picture.
    expect(exitingIds).toEqual(['c', 'd'])
  })

  it('collapses a duplicate outgoing id (an interrupted drill can name one twice)', () => {
    const { nodes, exitingIds } = unionNodes([node('a')], [out('c', 0, 0), out('c', 1, 1)])
    expect(nodes.map(n => n.id)).toEqual(['a', 'c'])
    expect(exitingIds).toEqual(['c'])
  })

  it('reports nothing exiting when the incoming graph covers the whole outgoing set', () => {
    const { nodes, exitingIds } = unionNodes([node('a'), node('b')], [out('a', 0, 0), out('b', 1, 1)])
    expect(nodes.map(n => n.id)).toEqual(['a', 'b'])
    expect(exitingIds).toEqual([])
  })
})

describe('seedTargets', () => {
  it('plants every outgoing node on its own drawn position and size', () => {
    expect(seedTargets([out('a', 3, 4, 12)])).toEqual([{ key: 'a', x: 3, y: 4, radius: 12, count: 1 }])
  })

  it('seeding a cleared layer moves nothing (the ease is a no-op)', () => {
    const layer = new KeyedTweenLayer()
    layer.reconcile(seedTargets([out('a', 3, 4, 12)]), reconcileOptsFor(100))
    const sprite = layer.live.find(s => s.key === 'a')!
    expect(sprite.x).toBeCloseTo(3, 10)
    expect(sprite.y).toBeCloseTo(4, 10)
    expect(sprite.radius).toBeCloseTo(12, 10)
  })
})

describe('fillTweenTargets', () => {
  // The dense-index seam: `ids` is lexically sorted, so slot i belongs to ids[i] and never to the
  // i-th node of the graph. Insertion order here is deliberately the reverse.
  const ids = ['a', 'b', 'c']
  const positions = Float32Array.of(1, 2, 3, 4, 5, 6)
  const nodesById = new Map([['c', node('c')], ['b', node('b')], ['a', node('a')]])

  it('reads each id out of its own dense slot', () => {
    const targets: TweenTarget[] = []
    const n = fillTweenTargets(targets, ids, positions, nodesById, () => 7)
    expect(n).toBe(3)
    expect(targets.map(t => [t.key, t.x, t.y])).toEqual([['a', 1, 2], ['b', 3, 4], ['c', 5, 6]])
    expect(targets.every(t => t.radius === 7)).toBe(true)
  })

  it('skips ids the incoming graph does not have, and compacts the result', () => {
    const targets: TweenTarget[] = []
    const partial = new Map([['a', node('a')], ['c', node('c')]])
    const n = fillTweenTargets(targets, ids, positions, partial, () => 1)
    expect(n).toBe(2)
    expect(targets.slice(0, n).map(t => [t.key, t.x])).toEqual([['a', 1], ['c', 5]])
  })

  it('recycles the target objects across frames (no per-frame allocation)', () => {
    const targets: TweenTarget[] = []
    fillTweenTargets(targets, ids, positions, nodesById, () => 1)
    const first = targets[0]
    fillTweenTargets(targets, ids, Float32Array.of(9, 9, 9, 9, 9, 9), nodesById, () => 2)
    expect(targets[0]).toBe(first)
    expect(first.x).toBe(9)
    expect(first.radius).toBe(2)
  })

  it('re-reads the size every frame, so a size that depends on the new graph is picked up', () => {
    const targets: TweenTarget[] = []
    let size = 4
    fillTweenTargets(targets, ids, positions, nodesById, () => size)
    size = 20
    fillTweenTargets(targets, ids, positions, nodesById, () => size)
    expect(targets[0].radius).toBe(20)
  })
})

describe('applyTweenFrame', () => {
  const opts = reconcileOptsFor(100)

  it('publishes eased positions into the attribute objects the graph retained', () => {
    const layer = new KeyedTweenLayer()
    const positionsById = attrs([['a', 0, 0]])
    const sizeById = new Map<string, number>()
    // Seed 'a' at the origin, then aim it at (10, 0).
    applyTweenFrame(layer, seedTargets([out('a', 0, 0)]), opts, positionsById, sizeById, [])
    applyTweenFrame(layer, [{ key: 'a', x: 10, y: 0, radius: 10, count: 1 }], opts, positionsById, sizeById, [])
    expect(positionsById.get('a')!.x).toBeCloseTo(10 * TRANSITION_EASE, 10)
    expect(sizeById.get('a')).toBeCloseTo(10, 10)
  })

  it('counts the sprites still travelling out, and shrinks them', () => {
    const layer = new KeyedTweenLayer()
    const positionsById = attrs([['a', 0, 0], ['ghost', 5, 0]])
    const sizeById = new Map<string, number>()
    applyTweenFrame(layer, seedTargets([out('a', 0, 0), out('ghost', 5, 0)]), opts, positionsById, sizeById, [])
    const result = applyTweenFrame(
      layer, [{ key: 'a', x: 0, y: 0, radius: 10, count: 1 }], opts, positionsById, sizeById, ['ghost'],
    )
    expect(result.exitingRemaining).toBe(1)
    expect(sizeById.get('ghost')!).toBeLessThan(10)
    expect(sizeById.get('ghost')!).toBeGreaterThan(0)
  })

  it('pins an exiting id at size 0 once the layer has dropped it, so it cannot pop back', () => {
    const layer = new KeyedTweenLayer()
    const positionsById = attrs([['a', 0, 0], ['ghost', 5, 0]])
    const sizeById = new Map<string, number>()
    applyTweenFrame(layer, seedTargets([out('a', 0, 0), out('ghost', 5, 0)]), opts, positionsById, sizeById, [])
    let result = { exitingRemaining: 1, maxDelta: 0 }
    for (let i = 0; i < 60 && result.exitingRemaining > 0; i++) {
      result = applyTweenFrame(
        layer, [{ key: 'a', x: 0, y: 0, radius: 10, count: 1 }], opts, positionsById, sizeById, ['ghost'],
      )
    }
    expect(result.exitingRemaining).toBe(0)
    expect(sizeById.get('ghost')).toBe(0)
    // …and it stays 0 on every later frame, not just the one it died on.
    applyTweenFrame(layer, [{ key: 'a', x: 0, y: 0, radius: 10, count: 1 }], opts, positionsById, sizeById, ['ghost'])
    expect(sizeById.get('ghost')).toBe(0)
  })

  // A drag during a drill. The tween is the sole displayed-position writer while a transition
  // runs, so the dragged node's own kernel target — which the pointer moves EVERY frame — used to
  // be eased like any other: the node rubber-banded behind the cursor, and its lag kept maxDelta
  // above the end epsilon so the transition could only end at the 180-frame cap.
  function dragDuringTransition(pinnedKey: string | null) {
    const layer = new KeyedTweenLayer()
    const positionsById = attrs([['a', 0, 0], ['drag', 0, 0]])
    const sizeById = new Map<string, number>()
    applyTweenFrame(layer, seedTargets([out('a', 0, 0), out('drag', 0, 0)]), opts, positionsById, sizeById, [])
    let result = { exitingRemaining: 0, maxDelta: 0 }
    let frames = 0
    for (let i = 1; i <= 40; i++) {
      frames += 1
      result = applyTweenFrame(
        layer,
        [
          { key: 'a', x: 0, y: 0, radius: 10, count: 1 },
          { key: 'drag', x: 5 * i, y: 0, radius: 10, count: 1 },   // the pointer, moving every frame
        ],
        opts, positionsById, sizeById, [], pinnedKey,
      )
    }
    return { result, frames, x: positionsById.get('drag')!.x }
  }

  it('a dragged key sits exactly under the pointer and cannot hold the transition open', () => {
    const { result, frames, x } = dragDuringTransition('drag')
    expect(x).toBe(200)                                            // no rubber band
    expect(result.maxDelta).toBe(0)
    expect(isTransitionDone(result, frames, transitionEndEpsilon(100))).toBe(true)
  })

  it('and without the marker the same run lags the pointer and never converges', () => {
    const { result, frames, x } = dragDuringTransition(null)
    expect(x).toBeLessThan(200 - 20)
    expect(result.maxDelta).toBeGreaterThan(transitionEndEpsilon(100))
    expect(isTransitionDone(result, frames, transitionEndEpsilon(100))).toBe(false)
  })

  it('reports the largest survivor lag, which is what the end test waits on', () => {
    const layer = new KeyedTweenLayer()
    const positionsById = attrs([['a', 0, 0]])
    const sizeById = new Map<string, number>()
    applyTweenFrame(layer, seedTargets([out('a', 0, 0)]), opts, positionsById, sizeById, [])
    const target = [{ key: 'a', x: 100, y: 0, radius: 10, count: 1 }]
    const first = applyTweenFrame(layer, target, opts, positionsById, sizeById, [])
    // Eased 18% of the way, so 82 units of lag remain.
    expect(first.maxDelta).toBeCloseTo(100 * (1 - TRANSITION_EASE), 4)
    let last = first
    for (let i = 0; i < 200; i++) last = applyTweenFrame(layer, target, opts, positionsById, sizeById, [])
    expect(last.maxDelta).toBeLessThan(transitionEndEpsilon(100))
  })
})

describe('isTransitionDone', () => {
  it('needs BOTH no ghosts left and the survivors caught up', () => {
    expect(isTransitionDone({ exitingRemaining: 1, maxDelta: 0 }, 5, 0.2)).toBe(false)
    expect(isTransitionDone({ exitingRemaining: 0, maxDelta: 5 }, 5, 0.2)).toBe(false)
    expect(isTransitionDone({ exitingRemaining: 0, maxDelta: 0.1 }, 5, 0.2)).toBe(true)
  })

  it('gives up at the frame cap so a never-settling kernel cannot hold the union graph forever', () => {
    expect(isTransitionDone({ exitingRemaining: 3, maxDelta: 999 }, TRANSITION_MAX_FRAMES, 0.2)).toBe(true)
  })
})

describe('a drill, end to end', () => {
  // Two cluster nodes at (-40, 0) and (40, 0) are replaced by six leaf nodes spread across a
  // 180-unit span — the shape of the fixture's level-0 -> leaf drill.
  const clusters = [out('__cluster__:0:0', -40, 0, 20), out('__cluster__:0:1', 40, 0, 20)]
  const leafIds = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5']
  const leafX = [-90, -60, -30, 30, 60, 90]
  const span = 200
  const opts = reconcileOptsFor(span)

  function run() {
    const layer = new KeyedTweenLayer()
    const positionsById = attrs([
      ['__cluster__:0:0', -40, 0],
      ['__cluster__:0:1', 40, 0],
      ...leafIds.map((id, i): [string, number, number] => [id, leafX[i], 0]),
    ])
    const sizeById = new Map<string, number>()
    const exitingIds = clusters.map(c => c.node.id)
    // Only the clusters are seeded — the leaves do not exist on screen yet.
    applyTweenFrame(layer, seedTargets(clusters), opts, positionsById, sizeById, [])
    const targets: TweenTarget[] = leafIds.map((id, i) => ({ key: id, x: leafX[i], y: 0, radius: 8, count: 1 }))
    return { layer, positionsById, sizeById, exitingIds, targets }
  }

  it('births every child on the cluster it came out of, not on its own resting spot', () => {
    const { layer, positionsById, sizeById, exitingIds, targets } = run()
    applyTweenFrame(layer, targets, opts, positionsById, sizeById, exitingIds)
    // L0 rests at -90; born on the left cluster (-40) it has only eased 18% of the way there.
    const born = -40 + (-90 - -40) * TRANSITION_EASE
    expect(positionsById.get('L0')!.x).toBeCloseTo(born, 6)
    // The right-hand leaves adopt the RIGHT cluster — adoption is nearest-exiting, not first.
    expect(positionsById.get('L5')!.x).toBeCloseTo(40 + (90 - 40) * TRANSITION_EASE, 6)
  })

  it('slides the clusters into their nearest successor while they shrink, then ends', () => {
    const { layer, positionsById, sizeById, exitingIds, targets } = run()
    let result = applyTweenFrame(layer, targets, opts, positionsById, sizeById, exitingIds)
    // The left cluster sat at -40; its nearest live successor is the leaf resting at -30 (10 away,
    // against 20 for the one at -60), so it slides RIGHT into it rather than fading where it stood.
    expect(positionsById.get('__cluster__:0:0')!.x).toBeCloseTo(-40 + (-30 - -40) * TRANSITION_EASE, 6)
    expect(sizeById.get('__cluster__:0:0')!).toBeLessThan(20)

    let frames = 1
    while (!isTransitionDone(result, frames, transitionEndEpsilon(span)) && frames < TRANSITION_MAX_FRAMES) {
      result = applyTweenFrame(layer, targets, opts, positionsById, sizeById, exitingIds)
      frames += 1
    }
    // Ended on its own terms, not on the safety cap.
    expect(frames).toBeLessThan(TRANSITION_MAX_FRAMES)
    expect(result.exitingRemaining).toBe(0)
    for (const id of exitingIds) expect(sizeById.get(id)).toBe(0)
    // Every leaf has arrived to within the end epsilon, which is the whole point of waiting for it:
    // handing position ownership back to the plain per-frame write is now a sub-pixel step, not a
    // visible snap. (0.1% of a 200-unit span is 0.2 units — under one pixel at the fit camera.)
    leafIds.forEach((id, i) => {
      expect(Math.abs(positionsById.get(id)!.x - leafX[i])).toBeLessThanOrEqual(transitionEndEpsilon(span))
    })
  })

  it('survives an interruption: re-seeding from mid-flight positions keeps the picture continuous', () => {
    const { layer, positionsById, sizeById, exitingIds, targets } = run()
    for (let i = 0; i < 4; i++) applyTweenFrame(layer, targets, opts, positionsById, sizeById, exitingIds)
    const midL0 = positionsById.get('L0')!.x
    const midGhost = positionsById.get('__cluster__:0:0')!.x
    const midGhostSize = sizeById.get('__cluster__:0:0')!
    expect(midGhostSize).toBeGreaterThan(0)

    // A second drill: rebuild the outgoing set from what is on screen RIGHT NOW (the component
    // does exactly this, ghosts at size 0 excluded), clear, re-seed, continue.
    const drawn: OutgoingNode[] = []
    for (const [id, pos] of positionsById) {
      const size = sizeById.get(id)
      if (size === 0) continue
      drawn.push({ node: node(id), x: pos.x, y: pos.y, size: size ?? 8 })
    }
    layer.clear()
    applyTweenFrame(layer, seedTargets(drawn), opts, positionsById, sizeById, [])
    // The seed frame moved nothing: the picture is byte-for-byte where the interruption found it.
    expect(positionsById.get('L0')!.x).toBeCloseTo(midL0, 6)
    expect(positionsById.get('__cluster__:0:0')!.x).toBeCloseTo(midGhost, 6)
    expect(sizeById.get('__cluster__:0:0')).toBeCloseTo(midGhostSize, 6)

    // And the ghost is still a live sprite, so it can go on travelling out under the new targets.
    const after = applyTweenFrame(layer, targets, opts, positionsById, sizeById, exitingIds)
    expect(after.exitingRemaining).toBe(2)
  })
})
