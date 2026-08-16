import { describe, it, expect } from 'vitest'
import { buildClusteredGraphFixture, FIXTURE_EXPANDER_ID } from '../fixtures/graphFixtures.ts'
import { buildCommunityClusterLevels, parseExpanderNodeId } from './clusters.ts'
import { buildGenealogy, resolveBirths, resolveDeaths } from './genealogy.ts'
import { normalizeGraphData } from './normalize.ts'

const source = normalizeGraphData(buildClusteredGraphFixture())
const levels = buildCommunityClusterLevels(source)
const g = buildGenealogy(source, levels)

// The fixture hierarchy, for reference:
//   level 0: clusters 0..5     level 1: clusters 0 and 1
//   level-0 cluster -> level-1 parent: [0, 0, 0, 1, 1, 1]
//   node '1:0' (index 0) is in level-0 cluster 0; node '3:4' (index 22) in level-0 cluster 5.
const set = (...ids: string[]) => new Set(ids)

describe('parseExpanderNodeId', () => {
  it('splits the parent id from the offset, colons in the parent id and all', () => {
    expect(parseExpanderNodeId(FIXTURE_EXPANDER_ID)).toEqual({ parentId: '1:0', offset: 12 })
  })

  it('is null for every id that is not an expander', () => {
    expect(parseExpanderNodeId('1:0')).toBeNull()
    expect(parseExpanderNodeId('__cluster__:0:3')).toBeNull()
    expect(parseExpanderNodeId('__expand__:node:1:0:x')).toBeNull()   // offset is not a number
    expect(parseExpanderNodeId('__expand__:node:')).toBeNull()        // no parent, no offset
  })
})

describe('ancestorsOf', () => {
  it('walks a real node up every cluster level, most specific first', () => {
    expect(g.ancestorsOf('1:0')).toEqual(['__cluster__:0:0', '__cluster__:1:0'])
    expect(g.ancestorsOf('3:4')).toEqual(['__cluster__:0:5', '__cluster__:1:1'])
  })

  it('walks a cluster up to its parent cluster', () => {
    expect(g.ancestorsOf('__cluster__:0:1')).toEqual(['__cluster__:1:0'])
    expect(g.ancestorsOf('__cluster__:0:5')).toEqual(['__cluster__:1:1'])
  })

  it('stops at the coarsest level (a top cluster has no ancestors)', () => {
    expect(g.ancestorsOf('__cluster__:1:0')).toEqual([])
  })

  it('gives an expander its parent NODE first, then that node own chain', () => {
    expect(g.ancestorsOf(FIXTURE_EXPANDER_ID)).toEqual(['1:0', '__cluster__:0:0', '__cluster__:1:0'])
  })

  it('is empty for an id the source graph does not place at all', () => {
    expect(g.ancestorsOf('9:9')).toEqual([])
    expect(g.ancestorsOf('__cluster__:7:7')).toEqual([])
  })

  it('is empty for every node when the graph has no cluster levels', () => {
    const flat = buildGenealogy(source, [])
    expect(flat.ancestorsOf('1:0')).toEqual([])
    // …but the expander/parent link is structural, not hierarchical, so it survives.
    expect(flat.ancestorsOf(FIXTURE_EXPANDER_ID)).toEqual(['1:0'])
  })
})

describe('resolveBirths', () => {
  it('sends each level-0 cluster back into the level-1 cluster that contains it', () => {
    // The adversarial pair. Drilling level 1 -> level 0 births six clusters out of two; spatial
    // nearest gets 0:1 and 0:5 WRONG on the settled fixture (3 correct, 2 wrong, 1 unadopted),
    // because the incoming Halton lattice has nothing to do with the outgoing layout.
    const entering = ['__cluster__:0:0', '__cluster__:0:1', '__cluster__:0:5']
    const births = resolveBirths(entering, set('__cluster__:1:0', '__cluster__:1:1'), g)
    expect(births.get('__cluster__:0:0')).toBe('__cluster__:1:0')
    expect(births.get('__cluster__:0:1')).toBe('__cluster__:1:0')
    expect(births.get('__cluster__:0:5')).toBe('__cluster__:1:1')
  })

  it('picks the first ancestor that is actually on screen, not the most specific one', () => {
    // A leaf node born while the LEVEL-1 rung is on screen: its level-0 cluster is not drawn, so
    // the answer is the level-1 cluster it walks up to next.
    const births = resolveBirths(['1:0'], set('__cluster__:1:0', '__cluster__:1:1'), g)
    expect(births.get('1:0')).toBe('__cluster__:1:0')
    // …and when both rungs are on screen the specific one wins.
    const both = resolveBirths(['1:0'], set('__cluster__:0:0', '__cluster__:1:0'), g)
    expect(both.get('1:0')).toBe('__cluster__:0:0')
  })

  it('gives an expander its predecessor expander even when an ancestor is also present', () => {
    const older = '__expand__:node:1:0:5'
    const births = resolveBirths([FIXTURE_EXPANDER_ID], set(older, '__cluster__:0:0'), g)
    expect(births.get(FIXTURE_EXPANDER_ID)).toBe(older)
  })

  it('falls through to the hierarchy when no expander of the same parent is leaving', () => {
    // An expander of a DIFFERENT parent is not family, so the chain runs: parent node first.
    const births = resolveBirths([FIXTURE_EXPANDER_ID], set('__expand__:node:2:0:5', '1:0', '__cluster__:0:0'), g)
    expect(births.get(FIXTURE_EXPANDER_ID)).toBe('1:0')
  })

  it('uses the anchor only for the ids it names', () => {
    const anchor = { id: FIXTURE_EXPANDER_ID, forIds: set('1:6') }
    const births = resolveBirths(['1:6', '1:1'], set(FIXTURE_EXPANDER_ID, '1:0'), g, anchor)
    expect(births.get('1:6')).toBe(FIXTURE_EXPANDER_ID)
    // '1:1' is not in forIds and has no ancestor on screen (the leaf rung draws no clusters).
    expect(births.has('1:1')).toBe(false)
  })

  it('ignores an anchor that is not in the outgoing picture', () => {
    const anchor = { id: FIXTURE_EXPANDER_ID, forIds: set('1:6') }
    const births = resolveBirths(['1:6'], set('1:0'), g, anchor)
    expect(births.has('1:6')).toBe(false)
  })

  it('leaves a node with no ancestor on screen out of the map entirely (a genuine enter)', () => {
    const births = resolveBirths(['1:0', '9:9'], set('__cluster__:0:3'), g)
    expect(births.size).toBe(0)
  })

  it('keeps entering order and maps every resolvable id', () => {
    const births = resolveBirths(['3:4', '1:0'], set('__cluster__:1:0', '__cluster__:1:1'), g)
    expect([...births.keys()]).toEqual(['3:4', '1:0'])
  })
})

describe('resolveDeaths', () => {
  it('sends a dying member into the cluster that swallows it', () => {
    const deaths = resolveDeaths(['1:0', '3:4'], set('__cluster__:0:0', '__cluster__:0:5'), g)
    expect(deaths.get('1:0')).toBe('__cluster__:0:0')
    expect(deaths.get('3:4')).toBe('__cluster__:0:5')
  })

  it('gives a SPLITTING parent no successor at all', () => {
    // Drilling into level-1 cluster 0: it dies because its children are being born out of it. Its
    // own ancestors (nothing — it is a top cluster) are not on screen, so it fades where it stands
    // instead of sliding into whichever child the old spatial merge found nearest.
    const deaths = resolveDeaths(
      ['__cluster__:1:0'],
      set('__cluster__:0:0', '__cluster__:0:1', '__cluster__:0:2'),
      g,
    )
    expect(deaths.has('__cluster__:1:0')).toBe(false)
  })

  it('hands a replaced expander to the one that takes its place', () => {
    const older = '__expand__:node:1:0:5'
    const deaths = resolveDeaths([older], set(FIXTURE_EXPANDER_ID, '1:0'), g)
    expect(deaths.get(older)).toBe(FIXTURE_EXPANDER_ID)
  })

  it('sends an expander with no replacement back into the node it hung off', () => {
    const deaths = resolveDeaths([FIXTURE_EXPANDER_ID], set('1:0'), g)
    expect(deaths.get(FIXTURE_EXPANDER_ID)).toBe('1:0')
  })

  it('leaves a node whose successors are all absent out of the map', () => {
    const deaths = resolveDeaths(['1:0'], set('3:4'), g)
    expect(deaths.size).toBe(0)
  })
})
