// The mirror is the frame's dense restatement of the displayed surface. Its contract is narrow and
// entirely mechanical: paint order preserved, missing attributes parked out of reach, sizes taken
// verbatim from the style authority, grow-only buffers with a live `count`, and a surface re-aim
// wiping it. Everything the picking scans read comes from here, so those five properties are the
// whole of what the scans depend on.

import { describe, it, expect } from 'vitest'
import { PickMirror } from './pickMirror.ts'
import type { PickMirrorSurface } from './pickMirror.ts'

function surfaceOf(entries: [string, number, number][]): PickMirrorSurface {
  return {
    ids: entries.map(([id]) => id),
    attrsById: new Map(entries.map(([id, x, y]) => [id, { x, y }])),
  }
}

describe('PickMirror', () => {
  it('mirrors positions in paint order and sizes from the style authority', () => {
    const mirror = new PickMirror()
    const surface = surfaceOf([['a', 1, 2], ['b', 3, 4], ['c', 5, 6]])
    mirror.fill(surface, id => (id === 'b' ? 7 : 11))
    expect(mirror.count).toBe(3)
    expect(mirror.ids).toEqual(['a', 'b', 'c'])
    expect([...mirror.positions.subarray(0, 6)]).toEqual([1, 2, 3, 4, 5, 6])
    expect([...mirror.sizes.subarray(0, 3)]).toEqual([11, 7, 11])
  })

  it('hidden is just a zero — there is no second hidden test anywhere downstream', () => {
    const mirror = new PickMirror()
    mirror.fill(surfaceOf([['a', 0, 0], ['b', 0, 0]]), id => (id === 'a' ? 0 : 5))
    expect(mirror.sizes[0]).toBe(0)
    expect(mirror.sizes[1]).toBe(5)
  })

  it('a node with no attributes is parked out of reach, not at the origin', () => {
    // A swap racing a fill can name an id whose attributes have already gone. At the origin it
    // would win every hit near the middle of the picture; parked at MAX_SAFE_INTEGER it wins none.
    const mirror = new PickMirror()
    const surface = surfaceOf([['a', 1, 1]])
    surface.ids.push('ghost')
    mirror.fill(surface, () => 5)
    // (Float32 cannot hold MAX_SAFE_INTEGER exactly; "astronomically far away" is the property.)
    expect(mirror.positions[2]).toBeGreaterThan(1e15)
    expect(mirror.positions[3]).toBeGreaterThan(1e15)
  })

  it('buffers are grow-only and count marks the live prefix', () => {
    const mirror = new PickMirror()
    mirror.fill(surfaceOf([['a', 0, 0], ['b', 1, 1], ['c', 2, 2]]), () => 5)
    const grown = mirror.positions
    mirror.fill(surfaceOf([['a', 9, 9]]), () => 5)
    expect(mirror.positions).toBe(grown)        // not reallocated for a smaller surface
    expect(mirror.count).toBe(1)                // ...and the stale tail is out of bounds
    expect(mirror.positions[0]).toBe(9)
  })

  it('invalidate() forgets the surface, so a stale mirror can never be read as current', () => {
    const mirror = new PickMirror()
    const surface = surfaceOf([['a', 1, 1]])
    mirror.fill(surface, () => 5)
    expect(mirror.filled).toBe(true)
    expect(mirror.surface).toBe(surface)
    mirror.invalidate()
    expect(mirror.filled).toBe(false)
    expect(mirror.surface).toBeNull()
    expect(mirror.count).toBe(0)
  })

  it('a null sizeOf fills positions only — the no-pointer frame skips a third of the work', () => {
    const mirror = new PickMirror()
    const surface = surfaceOf([['a', 1, 2], ['b', 3, 4]])
    mirror.fill(surface, null)
    expect(mirror.filled).toBe(true)
    expect(mirror.sizesFilled).toBe(false)
    expect([...mirror.positions.subarray(0, 4)]).toEqual([1, 2, 3, 4])
    // ...and the sizes arrive on demand, over the positions the same fill established.
    mirror.fillSizes(id => (id === 'a' ? 3 : 9))
    expect(mirror.sizesFilled).toBe(true)
    expect([...mirror.sizes.subarray(0, 2)]).toEqual([3, 9])
  })

  it('a positions refill marks the sizes stale — they describe the previous frame otherwise', () => {
    const mirror = new PickMirror()
    const surface = surfaceOf([['a', 1, 2]])
    mirror.fill(surface, () => 5)
    expect(mirror.sizesFilled).toBe(true)
    mirror.fill(surface, null)
    expect(mirror.sizesFilled).toBe(false)
  })

  it('a null surface clears rather than throwing', () => {
    const mirror = new PickMirror()
    mirror.fill(surfaceOf([['a', 1, 1]]), () => 5)
    mirror.fill(null, () => 5)
    expect(mirror.filled).toBe(false)
    expect(mirror.count).toBe(0)
  })

  it('writeFlexPositions reproduces fillFlexPositions — [x, y * ySign] — without a Map lookup', () => {
    const mirror = new PickMirror()
    const surface = surfaceOf([['a', 1, 2], ['b', 3, 4]])
    mirror.fill(surface, () => 5)
    const out = new Float32Array(4)
    expect(mirror.writeFlexPositions(surface, -1, out)).toBe(true)
    expect([...out]).toEqual([1, -2, 3, -4])
  })

  it('writeFlexPositions refuses a surface it does not describe (the caller then refills itself)', () => {
    const mirror = new PickMirror()
    const surface = surfaceOf([['a', 1, 2]])
    const other = surfaceOf([['a', 1, 2]])
    const out = new Float32Array(2)
    expect(mirror.writeFlexPositions(surface, 1, out)).toBe(false)   // never filled
    mirror.fill(surface, () => 5)
    expect(mirror.writeFlexPositions(other, 1, out)).toBe(false)     // a different surface
    expect(mirror.writeFlexPositions(surface, 1, out)).toBe(true)
  })
})
