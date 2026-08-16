// Characterization tests: these lock in the color-assignment behavior App.tsx
// has always had (extracted from its inline colorMapRef/edgeColorMapRef logic).

import { describe, it, expect } from 'vitest'
import { createFirstEncounterPalette, EDGE_COLOR_PALETTE, NODE_COLOR_PALETTE } from './palette.ts'

const TEST_PALETTE = ['c0', 'c1', 'c2'] as const

describe('createFirstEncounterPalette', () => {
  it('assigns colors in first-encounter order', () => {
    const palette = createFirstEncounterPalette(TEST_PALETTE)

    expect(palette('a')).toBe('c0')
    expect(palette('b')).toBe('c1')
    expect(palette('c')).toBe('c2')
  })

  it('is stable across repeat calls for the same key', () => {
    const palette = createFirstEncounterPalette(TEST_PALETTE)

    expect(palette('a')).toBe('c0')
    expect(palette('b')).toBe('c1')
    expect(palette('a')).toBe('c0')
    expect(palette('a')).toBe('c0')
    expect(palette('b')).toBe('c1')
  })

  it('does not consume a palette slot when a key is seen again', () => {
    const palette = createFirstEncounterPalette(TEST_PALETTE)

    palette('a')
    palette('a')
    palette('a')

    expect(palette('b')).toBe('c1')
  })

  it('wraps around by modulo once the palette is exhausted', () => {
    const palette = createFirstEncounterPalette(TEST_PALETTE)

    expect(['k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6'].map(palette)).toEqual([
      'c0',
      'c1',
      'c2',
      'c0',
      'c1',
      'c2',
      'c0',
    ])
  })

  it('wraps at the 11th key for a 10-color palette', () => {
    const palette = createFirstEncounterPalette(NODE_COLOR_PALETTE)
    const keys = Array.from({ length: 11 }, (_, index) => `key-${index}`)
    const colors = keys.map(palette)

    expect(colors.slice(0, 10)).toEqual([...NODE_COLOR_PALETTE])
    expect(colors[10]).toBe(NODE_COLOR_PALETTE[0])
    // ...and the earlier keys keep the color they were first given.
    expect(palette('key-0')).toBe(NODE_COLOR_PALETTE[0])
    expect(palette('key-9')).toBe(NODE_COLOR_PALETTE[9])
  })

  it('never clears assignments, so color depends on first-encounter order', () => {
    const first = createFirstEncounterPalette(TEST_PALETTE)
    const second = createFirstEncounterPalette(TEST_PALETTE)

    expect(first('a')).toBe('c0')
    expect(first('b')).toBe('c1')

    expect(second('b')).toBe('c0')
    expect(second('a')).toBe('c1')
  })

  it('keeps independent instances from sharing state', () => {
    const nodes = createFirstEncounterPalette(NODE_COLOR_PALETTE)
    const edges = createFirstEncounterPalette(EDGE_COLOR_PALETTE)

    expect(nodes('shared-key')).toBe(NODE_COLOR_PALETTE[0])
    expect(edges('shared-key')).toBe(EDGE_COLOR_PALETTE[0])
    expect(nodes('other')).toBe(NODE_COLOR_PALETTE[1])
    expect(edges('other')).toBe(EDGE_COLOR_PALETTE[1])
  })

  it('two instances of the same palette do not interfere', () => {
    const a = createFirstEncounterPalette(TEST_PALETTE)
    const b = createFirstEncounterPalette(TEST_PALETTE)

    a('x')
    a('y')

    expect(b('z')).toBe('c0')
  })
})

describe('palette constants', () => {
  it('exposes the node palette used by the app', () => {
    expect(NODE_COLOR_PALETTE).toEqual([
      '#4e79a7',
      '#f28e2c',
      '#e15759',
      '#76b7b2',
      '#59a14f',
      '#edc949',
      '#af7aa1',
      '#ff9da7',
      '#9c755f',
      '#bab0ab',
    ])
  })

  it('exposes the edge palette used by the app', () => {
    expect(EDGE_COLOR_PALETTE).toEqual([
      '#5a9bd5',
      '#e07b39',
      '#d94452',
      '#6cc4a4',
      '#8cc63f',
      '#f0c040',
      '#c47ab6',
      '#ff7f7f',
      '#b8860b',
      '#7b9ea8',
    ])
  })
})
