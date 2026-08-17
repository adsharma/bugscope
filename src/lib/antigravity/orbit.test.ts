import { describe, it, expect } from 'vitest'
import { getClusterNodeId, parseClusterNodeId, parseExpanderNodeId } from '../../graph/clusters.ts'
import {
  ORBIT_CAPACITY_CEILING, ORBIT_CAPACITY_DEFAULT, ORBIT_CAPACITY_FLOOR, ORBIT_PAD_DEFAULT,
  buildParentOrbit, computeNodeS, getMoreNodeId, isMoreNode, minRingForChild, orbitCapacity,
  minRingForOrbit, orbitClears, packSize, parseMoreNodeId, rankChildren, resolveOrbitHost,
  ringPitchMargin,
  type ParentOrbit,
} from './orbit.ts'

// The hand-computed fixture:
//        R
//      /   \
//     A     B          S(a1)=S(a2)=S(B)=1
//    / \               S(A) = sqrt(1+1)·1.4     = 1.9798990
//   a1 a2              S(R) = sqrt(S(A)²+1)·1.4 = 3.1053541
const TREE: Record<string, string[]> = { R: ['A', 'B'], A: ['a1', 'a2'], B: [], a1: [], a2: [] }
const childrenOf = (id: string) => TREE[id] ?? []
const S_A = Math.sqrt(2) * 1.4
const S_R = Math.sqrt(S_A * S_A + 1) * 1.4

const sizesFrom = (map: Map<string, number>) => (id: string) => map.get(id) ?? 1

describe('computeNodeS', () => {
  it('packs the hand-computed tree', () => {
    const sizes = computeNodeS(Object.keys(TREE), childrenOf)
    expect(sizes.get('a1')).toBe(1)
    expect(sizes.get('B')).toBe(1)
    expect(sizes.get('A')).toBeCloseTo(1.9798990, 6)
    expect(sizes.get('R')).toBeCloseTo(3.1053502, 6)
    expect(sizes.get('A')).toBeCloseTo(S_A, 12)
    expect(sizes.get('R')).toBeCloseTo(S_R, 12)
  })

  it('adds AREAS, not radii — the whole point of the recurrence', () => {
    const sizes = computeNodeS(Object.keys(TREE), childrenOf)
    const packed = sizes.get('A')! / ORBIT_PAD_DEFAULT
    expect(packed * packed).toBeCloseTo(2, 12)        // two unit children ⇒ area 2
    expect(sizes.get('A')).toBeLessThan(2 * ORBIT_PAD_DEFAULT)
  })

  it('scales linearly with pad', () => {
    const one = computeNodeS(['A'], childrenOf, { pad: 1 })
    const two = computeNodeS(['A'], childrenOf, { pad: 2 })
    expect(two.get('A')).toBeCloseTo(2 * one.get('A')!, 12)
  })

  it('honours the depth budget, counting levels BELOW the node', () => {
    const flat = computeNodeS(['R'], childrenOf, { depth: 0 })
    expect(flat.get('R')).toBe(1)
    const shallow = computeNodeS(['R'], childrenOf, { depth: 1 })
    expect(shallow.get('R')).toBeCloseTo(Math.sqrt(2) * 1.4, 12)   // A and B both look like leaves
    const deep = computeNodeS(['R'], childrenOf, { depth: 2 })
    expect(deep.get('R')).toBeCloseTo(S_R, 12)
  })

  it('gives the same answer whatever order the ids are asked in — the memo cannot leak depth', () => {
    const forward = computeNodeS(['R', 'A', 'B', 'a1', 'a2'], childrenOf, { depth: 1 })
    const backward = computeNodeS(['a2', 'a1', 'B', 'A', 'R'], childrenOf, { depth: 1 })
    for (const id of ['R', 'A', 'B', 'a1', 'a2']) expect(forward.get(id)).toBe(backward.get(id))
    // Asking for A first at full budget must not enlarge R's depth-1 view of it.
    expect(forward.get('R')).toBeCloseTo(Math.sqrt(2) * 1.4, 12)
  })

  it('terminates on a cyclic hierarchy', () => {
    const cyclic = (id: string) => (id === 'x' ? ['y'] : ['x'])
    const sizes = computeNodeS(['x', 'y'], cyclic, { depth: 3 })
    expect(Number.isFinite(sizes.get('x')!)).toBe(true)
    expect(sizes.get('x')).toBeGreaterThan(0)
  })

  it('packSize agrees with the recurrence', () => {
    expect(packSize([1, 1])).toBeCloseTo(S_A, 12)
    expect(packSize([])).toBe(1)
  })
})

describe('the __more__ id contract', () => {
  it('round-trips through a parent id that itself contains colons', () => {
    for (const parent of ['R', getClusterNodeId(2, 7), 'table:5:9']) {
      for (const page of [1, 2, 17]) {
        const id = getMoreNodeId(parent, page)
        expect(parseMoreNodeId(id)).toEqual({ parentId: parent, page })
        expect(isMoreNode(id)).toBe(true)
      }
    }
  })

  it('does not collide with the cluster or expander vocabularies', () => {
    const more = getMoreNodeId(getClusterNodeId(1, 3), 2)
    expect(parseClusterNodeId(more)).toBeNull()
    expect(parseExpanderNodeId(more)).toBeNull()
    expect(parseMoreNodeId(getClusterNodeId(1, 3))).toBeNull()
    expect(parseMoreNodeId('__expand__:node:table:5:2')).toBeNull()
    expect(parseMoreNodeId('plain')).toBeNull()
  })

  it('resolves the host of a ring: a page for a remainder, page 0 for anything else', () => {
    expect(resolveOrbitHost('R')).toEqual({ parentId: 'R', page: 0 })
    expect(resolveOrbitHost(getMoreNodeId('R', 3))).toEqual({ parentId: 'R', page: 3 })
  })
})

describe('orbitCapacity', () => {
  it('defaults, and clamps to the ceiling and the floor', () => {
    expect(orbitCapacity(undefined)).toBe(ORBIT_CAPACITY_DEFAULT)
    expect(orbitCapacity(undefined, { capacity: 40 })).toBe(ORBIT_CAPACITY_CEILING)
    expect(orbitCapacity(undefined, { capacity: 0 })).toBe(ORBIT_CAPACITY_FLOOR)
    expect(orbitCapacity(undefined, { capacity: 6 })).toBe(6)
  })

  it('lets a per-type override win, keyed by the existing label vocabulary', () => {
    const levers = { capacity: 9, byType: { Cluster: 5, 'Cluster L1': 12, users: 3 } }
    expect(orbitCapacity('Cluster', levers)).toBe(5)
    expect(orbitCapacity('Cluster L1', levers)).toBe(12)
    expect(orbitCapacity('users', levers)).toBe(3)
    expect(orbitCapacity('unknown', levers)).toBe(9)
    expect(orbitCapacity('Cluster', { capacity: 9, byType: { Cluster: 99 } })).toBe(ORBIT_CAPACITY_CEILING)
  })
})

describe('rankChildren', () => {
  const sizes = new Map([['big', 4], ['mid', 2], ['tieA', 1], ['tieB', 1]])
  const sizeOf = sizesFrom(sizes)

  it('ranks by size, biggest first, and breaks ties by id', () => {
    expect(rankChildren(['tieB', 'mid', 'tieA', 'big'], { sizeOf })).toEqual(['big', 'mid', 'tieA', 'tieB'])
  })

  it('is independent of input order — nothing viewport-shaped can reach it', () => {
    const a = rankChildren(['big', 'tieA', 'tieB', 'mid'], { sizeOf })
    const b = rankChildren(['tieB', 'tieA', 'mid', 'big'], { sizeOf })
    expect(a).toEqual(b)
  })

  it('ranks by degree when asked', () => {
    const degreeOf = (id: string) => (id === 'tieA' ? 100 : 0)
    expect(rankChildren(['big', 'mid', 'tieA', 'tieB'], { sizeOf, degreeOf, rank: 'degree' })[0]).toBe('tieA')
  })

  it('falls back to size when degree mode has no degree source', () => {
    expect(rankChildren(['mid', 'big'], { sizeOf, rank: 'degree' })).toEqual(['big', 'mid'])
  })

  it('does not mutate its input', () => {
    const input = ['tieB', 'big']
    rankChildren(input, { sizeOf })
    expect(input).toEqual(['tieB', 'big'])
  })
})

describe('buildParentOrbit', () => {
  const uniform = (n: number) => Array.from({ length: n }, (_, i) => `c${String(i).padStart(3, '0')}`)
  const unit = () => 1

  it('seats everything and grows no remainder when the children fit', () => {
    const orbit = buildParentOrbit({ parentId: 'R', ranking: uniform(9), sizeOf: unit, capacity: 9 })
    expect(orbit.seats).toHaveLength(9)
    expect(orbit.remainderId).toBeNull()
    expect(orbit.remainderCount).toBe(0)
    expect(orbit.hostId).toBe('R')
    expect(orbit.hostS).toBeCloseTo(3 * ORBIT_PAD_DEFAULT, 12)      // sqrt(9)·pad
  })

  it('gives the last slot to the remainder once it overflows', () => {
    const orbit = buildParentOrbit({ parentId: 'R', ranking: uniform(30), sizeOf: unit, capacity: 9 })
    expect(orbit.seats).toHaveLength(9)
    expect(orbit.seats.slice(0, 8).every(seat => !seat.isRemainder)).toBe(true)
    expect(orbit.seats[8].isRemainder).toBe(true)
    expect(orbit.seats[8].id).toBe(getMoreNodeId('R', 1))
    expect(orbit.remainderCount).toBe(22)
  })

  it('DERIVED-SIZE PACK: the remainder claims exactly its contents', () => {
    const sizes = new Map(uniform(30).map((id, i) => [id, 1 + (i % 3)]))
    const ranking = rankChildren(uniform(30), { sizeOf: sizesFrom(sizes) })
    const orbit = buildParentOrbit({ parentId: 'R', ranking, sizeOf: sizesFrom(sizes), capacity: 9 })
    const hidden = ranking.slice(8)
    const area = hidden.reduce((sum, id) => sum + sizes.get(id)! ** 2, 0)
    const remainder = orbit.seats[8]
    expect(remainder.nodeS ** 2).toBeCloseTo(area * ORBIT_PAD_DEFAULT ** 2, 9)
    expect(remainder.nodeS).toBeGreaterThan(orbit.seats[0].nodeS)   // 22 hidden children are BIG
  })

  it('pages: every page consumes real children and the chain terminates', () => {
    const ranking = uniform(30)
    const seen: string[] = []
    const pages: ParentOrbit[] = []
    let page = 0
    for (let guard = 0; guard < 50; guard++) {
      const orbit = buildParentOrbit({ parentId: 'R', ranking, sizeOf: unit, capacity: 9, page })
      pages.push(orbit)
      for (const seat of orbit.seats) if (!seat.isRemainder) seen.push(seat.id)
      if (orbit.remainderId === null) break
      page = parseMoreNodeId(orbit.remainderId)!.page
    }
    expect(pages[pages.length - 1].remainderId).toBeNull()
    expect(seen).toEqual(ranking)                                   // every child reachable, once
    expect(new Set(seen).size).toBe(ranking.length)
    // page 0: 8 + remainder; pages 1..: the next 8 + remainder; the last page seats what is left.
    expect(pages[0].seats.filter(s => !s.isRemainder)).toHaveLength(8)
    expect(pages[1].hostId).toBe(getMoreNodeId('R', 1))
    expect(pages[1].offset).toBe(8)
    expect(pages[1].seats[0].id).toBe(ranking[8])
    expect(pages[1].seats.filter(s => !s.isRemainder)).toHaveLength(8)
    expect(pages[2].offset).toBe(16)
    expect(pages).toHaveLength(4)                                   // 8 + 8 + 8 + 6
    expect(pages[3].offset).toBe(24)
    expect(pages[3].seats).toHaveLength(6)
    expect(pages[3].remainderId).toBeNull()
  })

  it('never seats a child twice across the chain, even at the minimum capacity', () => {
    const ranking = uniform(11)
    const seen = new Set<string>()
    for (let page = 0; page < 20; page++) {
      const orbit = buildParentOrbit({ parentId: 'R', ranking, sizeOf: unit, capacity: ORBIT_CAPACITY_FLOOR, page })
      for (const seat of orbit.seats) {
        if (seat.isRemainder) continue
        expect(seen.has(seat.id)).toBe(false)
        seen.add(seat.id)
      }
      if (orbit.remainderId === null) break
    }
    expect(seen.size).toBe(11)
  })

  it('handles the degenerate hosts: no children, one child', () => {
    const empty = buildParentOrbit({ parentId: 'R', ranking: [], sizeOf: unit })
    expect(empty.seats).toHaveLength(0)
    expect(empty.hostS).toBe(1)                                     // a leaf claims its unit disk
    const single = buildParentOrbit({ parentId: 'R', ranking: ['c'], sizeOf: unit })
    expect(single.seats).toHaveLength(1)
    expect(single.seats[0].angle).toBeCloseTo(Math.PI, 12)          // its own arc is the whole ring
  })
})

describe('size-proportional angles', () => {
  it('gives each body an arc in proportion to its size, centred in it', () => {
    const sizes = new Map([['a', 3], ['b', 1], ['c', 2]])
    const ranking = rankChildren(['a', 'b', 'c'], { sizeOf: sizesFrom(sizes) })   // a, c, b
    const orbit = buildParentOrbit({ parentId: 'R', ranking, sizeOf: sizesFrom(sizes) })
    const total = 6
    expect(orbit.seats.map(s => s.id)).toEqual(['a', 'c', 'b'])
    expect(orbit.seats[0].angle).toBeCloseTo(2 * Math.PI * (1.5 / total), 12)
    expect(orbit.seats[1].angle).toBeCloseTo(2 * Math.PI * (4 / total), 12)
    expect(orbit.seats[2].angle).toBeCloseTo(2 * Math.PI * (5.5 / total), 12)
  })

  it('is monotone, inside [0, 2π), and the gaps close the circle exactly', () => {
    const sizes = new Map(Array.from({ length: 7 }, (_, i) => [`c${i}`, 1 + i]))
    const ranking = rankChildren([...sizes.keys()], { sizeOf: sizesFrom(sizes) })
    const orbit = buildParentOrbit({ parentId: 'R', ranking, sizeOf: sizesFrom(sizes), capacity: 9 })
    let previous = -1
    let span = 0
    for (let i = 0; i < orbit.seats.length; i++) {
      const seat = orbit.seats[i]
      expect(seat.angle).toBeGreaterThanOrEqual(0)
      expect(seat.angle).toBeLessThan(2 * Math.PI)
      expect(seat.angle).toBeGreaterThan(previous)
      previous = seat.angle
      const next = orbit.seats[(i + 1) % orbit.seats.length]
      let delta = next.angle - seat.angle
      if (delta <= 0) delta += 2 * Math.PI
      span += delta
    }
    expect(span).toBeCloseTo(2 * Math.PI, 12)
  })

  it('falls back to even spacing when every size is zero', () => {
    const orbit = buildParentOrbit({ parentId: 'R', ranking: ['a', 'b'], sizeOf: () => 0 })
    expect(orbit.seats[0].angle).toBe(0)
    expect(orbit.seats[1].angle).toBeCloseTo(Math.PI, 12)
  })
})

describe('the geometric bounds', () => {
  it('minRingForChild is where the two disks touch', () => {
    expect(minRingForChild(1, 4.2)).toBeCloseTo(1 + 1 / 4.2, 12)
    expect(minRingForChild(4.2, 4.2)).toBe(2)
    expect(minRingForChild(1, 0)).toBe(Infinity)
  })

  it('ringPitchMargin clears a default ring and fails a crowded one', () => {
    expect(ringPitchMargin(1.4, 1.4, 9)).toBeGreaterThan(1)          // 2.01
    expect(ringPitchMargin(1.4, 1.4, ORBIT_CAPACITY_CEILING)).toBeGreaterThan(1)   // 1.63
    expect(ringPitchMargin(1.4, 1.4, 100)).toBeLessThan(1)           // why the ceiling exists
    expect(ringPitchMargin(1.4, 1.4, 1)).toBe(Infinity)
  })

  it('a nine-child ring clears the default ring of 1.4 with room to spare', () => {
    const orbit = buildParentOrbit({ parentId: 'R', ranking: Array.from({ length: 9 }, (_, i) => `c${i}`), sizeOf: () => 1 })
    expect(minRingForOrbit(orbit)).toBeCloseTo(1 + 1 / (3 * ORBIT_PAD_DEFAULT), 12)   // 1.2381
    expect(orbitClears(orbit, 1.4)).toBe(true)
    expect(orbitClears(orbit, 1.1)).toBe(false)                      // too tight to clear the host
  })

  it('FINDING: small rings need a WIDER ring than big ones, and 1.4 is not enough for them', () => {
    // Capacity is the seat count here — the point is the ring's SIZE, not its overflow.
    const ringFor = (n: number) => minRingForOrbit(buildParentOrbit({
      parentId: 'R',
      ranking: Array.from({ length: n }, (_, i) => `c${i}`),
      sizeOf: () => 1,
      capacity: ORBIT_CAPACITY_CEILING,
    }))
    expect(ringFor(1)).toBeCloseTo(1.7142857, 6)                     // 1 + 1/1.4
    expect(ringFor(2)).toBeCloseTo(1.5050763, 6)
    expect(ringFor(4)).toBeCloseTo(1.3571429, 6)
    expect(ringFor(9)).toBeCloseTo(1.2380952, 6)
    expect(ringFor(14)).toBeCloseTo(1.1909009, 6)
    // Monotone: the more children pack into the host, the relatively smaller each one is.
    for (const n of [2, 4, 9, 14]) expect(ringFor(n)).toBeLessThan(ringFor(n - 1))
    // ...and a ring of 1.4 fails every parent with THREE OR FEWER children. Four is where it
    // starts clearing, so a global ring of 1.4 wants a floor of ~1.72 to cover every parent.
    expect(ringFor(3)).toBeCloseTo(1.4123930, 6)
    for (const n of [1, 2, 3]) expect(ringFor(n)).toBeGreaterThan(1.4)
    for (const n of [4, 9, 14]) expect(ringFor(n)).toBeLessThan(1.4)
    expect(ringFor(1)).toBeLessThan(1.72)
  })

  it('FINDING: a ring dominated by a fat remainder also needs more than 1.4', () => {
    const sizes = new Map(Array.from({ length: 30 }, (_, i) => [`c${String(i).padStart(3, '0')}`, 1 + (i % 4)]))
    const ranking = rankChildren([...sizes.keys()], { sizeOf: sizesFrom(sizes) })
    const orbit = buildParentOrbit({ parentId: 'R', ranking, sizeOf: sizesFrom(sizes), capacity: 9 })
    const remainder = orbit.seats[orbit.seats.length - 1]
    expect(remainder.isRemainder).toBe(true)
    // The bound is the remainder clearing the host it hangs off, not the pitch between seats.
    expect(minRingForOrbit(orbit)).toBeCloseTo(minRingForChild(remainder.nodeS, orbit.hostS), 12)
    expect(minRingForOrbit(orbit)).toBeGreaterThan(1.4)
    expect(minRingForOrbit(orbit)).toBeLessThan(1.7)
    expect(orbitClears(orbit, minRingForOrbit(orbit))).toBe(true)
    expect(orbitClears(orbit, minRingForOrbit(orbit) * 0.999)).toBe(false)
  })

  it('an empty orbit has no bound at all', () => {
    expect(minRingForOrbit(buildParentOrbit({ parentId: 'R', ranking: [], sizeOf: () => 1 }))).toBe(0)
    expect(orbitClears(buildParentOrbit({ parentId: 'R', ranking: [], sizeOf: () => 1 }), 0)).toBe(true)
  })
})
