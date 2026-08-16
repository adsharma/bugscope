// Characterization tests: these lock in what normalize.ts does TODAY.

import { describe, it, expect } from 'vitest'
import type { GraphData } from '../types/graph.ts'
import { expandSchemaSelfLinks, getEndpointId, normalizeGraphData } from './normalize.ts'
import { buildClusteredGraphFixture, buildSchemaFixture } from '../fixtures/graphFixtures.ts'

describe('getEndpointId', () => {
  it('passes a string endpoint through unchanged', () => {
    expect(getEndpointId('1:0')).toBe('1:0')
  })

  it('reads .id off an object endpoint and stringifies it', () => {
    expect(getEndpointId({ id: '1:0' })).toBe('1:0')
    expect(getEndpointId({ id: 42 })).toBe('42')
  })

  it('produces the literal string "undefined" for an object with no id', () => {
    expect(getEndpointId({})).toBe('undefined')
  })
})

describe('normalizeGraphData', () => {
  it('flattens object link endpoints down to plain string ids', () => {
    const graph: GraphData = {
      nodes: [{ id: 'a', name: 'a', label: 'N' }, { id: 'b', name: 'b', label: 'N' }],
      links: [
        { source: { id: 'a' }, target: { id: 'b' }, label: 'X' },
        { source: 'a', target: 'b', label: 'Y' },
      ],
    }
    const normalized = normalizeGraphData(graph)

    expect(normalized.links).toEqual([
      { source: 'a', target: 'b', label: 'X' },
      { source: 'a', target: 'b', label: 'Y' },
    ])
  })

  it('returns fresh node and link objects, so top-level edits do not reach the input', () => {
    const graph = buildClusteredGraphFixture()
    const normalized = normalizeGraphData(graph)

    normalized.nodes[0].name = 'edited'
    normalized.links[0].label = 'edited'

    expect(graph.nodes[0].name).not.toBe('edited')
    expect(graph.links[0].label).not.toBe('edited')
  })

  it('copies nodes only shallowly, so the properties object stays shared with the input', () => {
    const graph = buildClusteredGraphFixture()
    const normalized = normalizeGraphData(graph)

    expect(normalized.nodes[0].properties).toBe(graph.nodes[0].properties)
  })

  it('carries csr, clusterLevels and clusterDebug across by reference', () => {
    const graph = buildClusteredGraphFixture()
    graph.csr = { indptr: [0], indices: [], edgeIds: null }
    const normalized = normalizeGraphData(graph)

    expect(normalized.csr).toBe(graph.csr)
    expect(normalized.clusterLevels).toBe(graph.clusterLevels)
    expect(normalized.clusterDebug).toBe(graph.clusterDebug)
  })
})

describe('expandSchemaSelfLinks', () => {
  it('leaves a graph without self-links alone apart from rebuilding the csr', () => {
    const schema = normalizeGraphData(buildSchemaFixture())
    schema.links = schema.links.filter(link => link.source !== link.target)
    const expanded = expandSchemaSelfLinks(schema)

    expect(expanded.nodes).toHaveLength(schema.nodes.length)
    expect(expanded.links).toEqual(schema.links)
    expect(expanded.links[0]).not.toBe(schema.links[0])
  })

  it('adds one duplicate node per self-link, keyed by label, target and link index', () => {
    const schema = normalizeGraphData(buildSchemaFixture())
    const expanded = expandSchemaSelfLinks(schema)

    // Bug -[DUPLICATE_OF]-> Bug is link index 1 in the schema fixture.
    expect(expanded.nodes).toHaveLength(schema.nodes.length + 1)
    expect(expanded.nodes[expanded.nodes.length - 1].id).toBe('__schema_self_target__:DUPLICATE_OF:Bug:1')
  })

  it('copies the source node onto the duplicate but blanks its properties', () => {
    const schema = normalizeGraphData(buildSchemaFixture())
    const expanded = expandSchemaSelfLinks(schema)
    const duplicate = expanded.nodes[expanded.nodes.length - 1]

    expect(duplicate.name).toBe('Bug')
    expect(duplicate.label).toBe('Node Table')
    expect(duplicate.colorKey).toBe('schema-node:Bug')
    expect(duplicate.properties).toEqual({})
  })

  it('retargets the self-link at the duplicate and leaves its source and label alone', () => {
    const schema = normalizeGraphData(buildSchemaFixture())
    const expanded = expandSchemaSelfLinks(schema)

    expect(expanded.links[1]).toEqual({
      source: 'Bug',
      target: '__schema_self_target__:DUPLICATE_OF:Bug:1',
      label: 'DUPLICATE_OF',
    })
  })

  it('leaves non-self links untouched and in their original positions', () => {
    const schema = normalizeGraphData(buildSchemaFixture())
    const expanded = expandSchemaSelfLinks(schema)

    expect(expanded.links[0]).toEqual({ source: 'Bug', target: 'Component', label: 'AFFECTS' })
    expect(expanded.links[2]).toEqual({ source: 'Person', target: 'Bug', label: 'REPORTED' })
    expect(expanded.links[3]).toEqual({ source: 'Person', target: 'Team', label: 'MEMBER_OF' })
  })

  it('invents a "Node Table" placeholder when the self-linked node is not in the node list', () => {
    const schema = normalizeGraphData(buildSchemaFixture())
    schema.nodes = schema.nodes.filter(node => node.id !== 'Bug')
    const expanded = expandSchemaSelfLinks(schema)
    const duplicate = expanded.nodes[expanded.nodes.length - 1]

    expect(duplicate.name).toBe('Bug')
    expect(duplicate.label).toBe('Node Table')
    expect(duplicate.id).toBe('__schema_self_target__:DUPLICATE_OF:Bug:1')
  })

  it('clears csrArrowIpc and rebuilds the csr over the expanded node and link lists', () => {
    const schema = normalizeGraphData(buildSchemaFixture())
    schema.csrArrowIpc = new Uint8Array([1, 2, 3])
    const expanded = expandSchemaSelfLinks(schema)

    expect(expanded.csrArrowIpc).toBeUndefined()
    expect(expanded.csr?.indptr).toEqual([0, 2, 2, 4, 4, 4])
    expect(expanded.csr?.indices).toEqual([1, 4, 0, 3])
  })

  it('does not mutate the graph it was given', () => {
    const schema = normalizeGraphData(buildSchemaFixture())
    const expanded = expandSchemaSelfLinks(schema)

    expect(schema.nodes).toHaveLength(4)
    expect(schema.links[1].target).toBe('Bug')
    expect(expanded.nodes).toHaveLength(5)
  })
})
