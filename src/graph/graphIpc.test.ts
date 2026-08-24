import { describe, expect, it } from 'vitest'
import { tableFromArrays, tableToIPC } from 'apache-arrow'
import { decodeLinkIndices, pageRankVector } from './graphIpc.ts'

function fixtureIpc(source: number[], target: number[]): ArrayBuffer {
  const table = tableFromArrays({
    source_idx: new Uint32Array(source),
    target_idx: new Uint32Array(target),
  })
  const bytes = tableToIPC(table)
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

describe('decodeLinkIndices', () => {
  it('roundtrips endpoint indices as typed-array views', () => {
    const decoded = decodeLinkIndices(fixtureIpc([2, 1], [0, 1]))
    expect(decoded.linkCount).toBe(2)
    expect(decoded.sourceIdx).toBeInstanceOf(Uint32Array)
    expect(Array.from(decoded.sourceIdx)).toEqual([2, 1])
    expect(Array.from(decoded.targetIdx)).toEqual([0, 1])
  })

  it('handles an empty edge set', () => {
    const decoded = decodeLinkIndices(fixtureIpc([], []))
    expect(decoded.linkCount).toBe(0)
    expect(decoded.sourceIdx.length).toBe(0)
  })
})

describe('pageRankVector', () => {
  it('aligns scores to node order with NaN for unranked nodes', () => {
    const ranks = pageRankVector(4, [
      { pageRank: 0.5 },
      {},
      { pageRank: 1.25 },
      { pageRank: Number.NaN },
    ])
    expect(ranks).toBeInstanceOf(Float32Array)
    expect(ranks[0]).toBeCloseTo(0.5)
    expect(Number.isNaN(ranks[1])).toBe(true)
    expect(ranks[2]).toBeCloseTo(1.25)
    expect(Number.isNaN(ranks[3])).toBe(true)
  })
})
