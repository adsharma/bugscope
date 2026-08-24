import { describe, expect, it } from 'vitest'
import { pickGeneratorIds } from './voronoi.ts'

// paintVoronoi needs a real 2D context; the geometry policy tests live here and
// the pixel path is exercised in the browser. The canvas2dTestStub lacks the
// path API surface paintVoronoi drives (moveTo/lineTo/fill/stroke), and faking
// it would only re-test d3-delaunay.

describe('pickGeneratorIds', () => {
  it('picks the best-rank member per community', () => {
    const generators = pickGeneratorIds([
      { id: 'a', community: 1, pageRank: 3 },
      { id: 'b', community: 1, pageRank: 1 },
      { id: 'c', community: 1, pageRank: 7 },
      { id: 'd', community: 2, pageRank: 2 },
      // No rank: never a generator, even as a community's only member.
      { id: 'e', community: 3 },
      // No community: never a generator.
      { id: 'f', pageRank: 0 },
    ])
    expect(generators).toEqual(new Set(['b', 'd']))
  })

  it('returns an empty set for unranked input', () => {
    expect(pickGeneratorIds([{ id: 'a' }, { id: 'b', community: 9 }])).toEqual(new Set())
  })
})
