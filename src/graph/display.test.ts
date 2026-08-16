// Characterization tests: these lock in what display.ts does TODAY.

import { describe, it, expect } from 'vitest'
import type { GraphNode } from '../types/graph.ts'
import { AUTO_DISPLAY_COLUMN, getNodeClusterLabel, getNodeDisplayName, sampleLabels } from './display.ts'

function bug(properties: Record<string, string>, name = 'Crash on launch'): GraphNode {
  return { id: '1:0', name, label: 'Bug', properties }
}

describe('getNodeDisplayName', () => {
  it('falls back to name when no display column is chosen for the label', () => {
    expect(getNodeDisplayName(bug({ title: 'Crash on launch' }), {})).toBe('Crash on launch')
  })

  it('falls back to the id when the node has no name', () => {
    expect(getNodeDisplayName(bug({ title: 'x' }, ''), {})).toBe('1:0')
  })

  it('uses the selected column when it holds a non-blank value', () => {
    expect(getNodeDisplayName(bug({ status: 'triaged' }), { Bug: 'status' })).toBe('triaged')
  })

  it('returns the selected column value verbatim, without trimming it', () => {
    expect(getNodeDisplayName(bug({ status: '  triaged  ' }), { Bug: 'status' })).toBe('  triaged  ')
  })

  it('ignores the __auto__ sentinel and uses the name instead', () => {
    expect(getNodeDisplayName(bug({ status: 'triaged' }), { Bug: AUTO_DISPLAY_COLUMN })).toBe('Crash on launch')
  })

  it('falls through to the name when the selected column is empty or whitespace', () => {
    expect(getNodeDisplayName(bug({ notes: '' }), { Bug: 'notes' })).toBe('Crash on launch')
    expect(getNodeDisplayName(bug({ notes: '   ' }), { Bug: 'notes' })).toBe('Crash on launch')
  })

  it('falls through to the name when the selected column is missing from the node', () => {
    expect(getNodeDisplayName(bug({ title: 'x' }), { Bug: 'no_such_column' })).toBe('Crash on launch')
  })

  it('only applies a display column chosen for the label of that node', () => {
    expect(getNodeDisplayName(bug({ status: 'triaged' }), { Person: 'status' })).toBe('Crash on launch')
  })

  it('short-circuits for expander nodes, ignoring any display column', () => {
    const expander: GraphNode = {
      id: '__expand__:node:1:0:12',
      name: '+7',
      label: 'More',
      expansionKind: 'node',
      properties: { status: 'triaged' },
    }

    expect(getNodeDisplayName(expander, { More: 'status' })).toBe('+7')
  })

  it('short-circuits for cluster nodes, ignoring any display column', () => {
    const cluster: GraphNode = {
      id: '__cluster__:1:0',
      name: 'Product defects',
      label: 'Cluster',
      expansionKind: 'cluster',
      properties: { status: 'triaged' },
    }

    expect(getNodeDisplayName(cluster, { Cluster: 'status' })).toBe('Product defects')
    expect(getNodeDisplayName({ ...cluster, name: '' }, {})).toBe('__cluster__:1:0')
  })
})

describe('getNodeClusterLabel', () => {
  it('joins the label and the display name with a colon', () => {
    expect(getNodeClusterLabel(bug({ title: 'x' }), {})).toBe('Bug: Crash on launch')
  })

  it('uses the selected display column in the joined label', () => {
    expect(getNodeClusterLabel(bug({ status: 'triaged' }), { Bug: 'status' })).toBe('Bug: triaged')
  })

  it('collapses to just the label when the display name repeats it', () => {
    expect(getNodeClusterLabel(bug({ title: 'x' }, 'Bug'), {})).toBe('Bug')
  })

  it('trims both halves before comparing and joining them', () => {
    const node: GraphNode = { id: '1:0', name: '  Crash  ', label: '  Bug  ', properties: {} }
    expect(getNodeClusterLabel(node, {})).toBe('Bug: Crash')
  })

  it('returns just the label when there is no display name at all', () => {
    const node: GraphNode = { id: '', name: '', label: 'Bug', properties: {} }
    expect(getNodeClusterLabel(node, {})).toBe('Bug')
  })
})

describe('sampleLabels', () => {
  // sampleLabels shuffles, so no test here may assert on ordering.
  const labels = ['Bug: a', 'Bug: b', 'Bug: a', '', 'Bug: c', 'Bug: d']

  it('drops duplicates and falsy entries', () => {
    expect(sampleLabels(labels, 10).slice().sort()).toEqual(['Bug: a', 'Bug: b', 'Bug: c', 'Bug: d'])
  })

  it('caps the result at the requested sample size', () => {
    expect(sampleLabels(labels, 2)).toHaveLength(2)
    expect(sampleLabels(labels, 0)).toHaveLength(0)
  })

  it('never invents a label that was not in the input', () => {
    const allowed = new Set(labels)
    sampleLabels(labels, 3).forEach(label => expect(allowed.has(label)).toBe(true))
  })

  it('returns distinct labels even when the sample size exceeds the input', () => {
    const sampled = sampleLabels(labels, 100)
    expect(new Set(sampled).size).toBe(sampled.length)
  })

  it('leaves the input array alone', () => {
    const input = [...labels]
    sampleLabels(input, 3)
    expect(input).toEqual(labels)
  })
})
