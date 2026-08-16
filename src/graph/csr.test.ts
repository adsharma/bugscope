// Characterization tests: these lock in what csr.ts does TODAY.

import { describe, it, expect } from 'vitest'
import { tableFromArrays, tableToIPC } from 'apache-arrow'
import type { GraphCsr, NormalizedGraphData } from '../types/graph.ts'
import { buildGraphCsr, decodeArrowCsr, graphCsrArrays, ipcBytesToUint8Array } from './csr.ts'

/**
 * Four nodes, four directed links:
 *   a -> b, a -> c, b -> c, d -> a
 * which sorts into indptr [0,2,3,3,4] / indices [1,2,2,0].
 */
function handGraph(): NormalizedGraphData {
  return {
    nodes: [
      { id: 'a', name: 'a', label: 'N' },
      { id: 'b', name: 'b', label: 'N' },
      { id: 'c', name: 'c', label: 'N' },
      { id: 'd', name: 'd', label: 'N' },
    ],
    links: [
      { source: 'a', target: 'b', label: 'e0' },
      { source: 'a', target: 'c', label: 'e1' },
      { source: 'b', target: 'c', label: 'e2' },
      { source: 'd', target: 'a', label: 'e3' },
    ],
  }
}

function arrowIpc(indptr: bigint[], indices: bigint[], edgeIds?: bigint[]) {
  const columns: Record<string, BigUint64Array> = {
    indptr: BigUint64Array.from(indptr),
    indices: BigUint64Array.from(indices),
  }
  if (edgeIds) columns.edge_ids = BigUint64Array.from(edgeIds)
  return tableToIPC(tableFromArrays(columns))
}

describe('buildGraphCsr', () => {
  it('builds indptr, indices and edgeIds from the node and link order', () => {
    const csr = buildGraphCsr(handGraph())

    expect(csr.indptr).toEqual([0, 2, 3, 3, 4])
    expect(csr.indices).toEqual([1, 2, 2, 0])
    expect(csr.edgeIds).toEqual([0, 1, 2, 3])
  })

  it('emits one indptr entry per node plus a terminating total', () => {
    const graph = handGraph()
    const csr = buildGraphCsr(graph)

    expect(csr.indptr).toHaveLength(graph.nodes.length + 1)
    expect(csr.indptr[csr.indptr.length - 1]).toBe(csr.indices.length)
  })

  it('reuses an existing csr by reference whenever its lengths line up', () => {
    const graph = handGraph()
    // Deliberately wrong contents: only the LENGTHS are checked, never the values.
    const existing: GraphCsr = { indptr: [9, 9, 9, 9, 9], indices: [7, 7, 7, 7], edgeIds: null }
    graph.csr = existing

    expect(buildGraphCsr(graph)).toBe(existing)
  })

  it('recomputes when the supplied csr has the wrong length', () => {
    const graph = handGraph()
    graph.csr = { indptr: [0, 1], indices: [0], edgeIds: null }

    expect(buildGraphCsr(graph).indptr).toEqual([0, 2, 3, 3, 4])
  })

  it('silently skips links whose endpoints are not in the node list', () => {
    const graph = handGraph()
    graph.links.push({ source: 'ghost', target: 'a', label: 'e4' })
    graph.links.push({ source: 'a', target: 'ghost', label: 'e5' })
    const csr = buildGraphCsr(graph)

    // Both dangling links vanish, so indices is SHORTER than links.
    expect(csr.indices).toEqual([1, 2, 2, 0])
    expect(csr.indices.length).toBeLessThan(graph.links.length)
    expect(csr.edgeIds).toEqual([0, 1, 2, 3])
  })
})

describe('ipcBytesToUint8Array', () => {
  it('passes a Uint8Array through and converts a plain number array', () => {
    const bytes = new Uint8Array([1, 2, 3])
    expect(ipcBytesToUint8Array(bytes)).toBe(bytes)
    expect(ipcBytesToUint8Array([1, 2, 3])).toEqual(new Uint8Array([1, 2, 3]))
  })
})

describe('decodeArrowCsr', () => {
  it('returns null when the graph carries no Arrow payload', () => {
    expect(decodeArrowCsr(handGraph())).toBeNull()
  })

  it('round-trips an Arrow IPC payload into BigUint64Arrays', () => {
    const graph = handGraph()
    graph.csrArrowIpc = arrowIpc([0n, 2n, 3n, 3n, 4n], [1n, 2n, 2n, 0n], [0n, 1n, 2n, 3n])
    const decoded = decodeArrowCsr(graph)

    expect(decoded?.indptr).toEqual(BigUint64Array.from([0n, 2n, 3n, 3n, 4n]))
    expect(decoded?.indices).toEqual(BigUint64Array.from([1n, 2n, 2n, 0n]))
    expect(decoded?.edgeIds).toEqual(BigUint64Array.from([0n, 1n, 2n, 3n]))
  })

  it('accepts the payload as a plain array of byte values too', () => {
    const graph = handGraph()
    graph.csrArrowIpc = [...arrowIpc([0n, 2n, 3n, 3n, 4n], [1n, 2n, 2n, 0n])]

    expect(decodeArrowCsr(graph)?.indptr).toEqual(BigUint64Array.from([0n, 2n, 3n, 3n, 4n]))
  })

  it('drops only edgeIds when the edge_ids column is missing', () => {
    const graph = handGraph()
    graph.csrArrowIpc = arrowIpc([0n, 2n, 3n, 3n, 4n], [1n, 2n, 2n, 0n])
    const decoded = decodeArrowCsr(graph)

    expect(decoded?.indices).toEqual(BigUint64Array.from([1n, 2n, 2n, 0n]))
    expect(decoded?.edgeIds).toBeNull()
  })

  it('rejects the whole payload when indptr does not match the node count', () => {
    const graph = handGraph()
    graph.csrArrowIpc = arrowIpc([0n, 2n, 4n], [1n, 2n, 2n, 0n])

    expect(decodeArrowCsr(graph)).toBeNull()
  })

  it('rejects the whole payload when indices does not match the link count', () => {
    const graph = handGraph()
    graph.csrArrowIpc = arrowIpc([0n, 2n, 3n, 3n, 4n], [1n, 2n])

    expect(decodeArrowCsr(graph)).toBeNull()
  })

  it('returns null instead of throwing on undecodable bytes', () => {
    const graph = handGraph()
    graph.csrArrowIpc = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])

    expect(decodeArrowCsr(graph)).toBeNull()
  })
})

describe('graphCsrArrays', () => {
  it('prefers a decodable Arrow payload over the JSON csr', () => {
    const graph = handGraph()
    // Same lengths as the real CSR but different values, so the winner is visible.
    graph.csrArrowIpc = arrowIpc([0n, 2n, 3n, 3n, 4n], [3n, 3n, 3n, 3n], [9n, 9n, 9n, 9n])
    const arrays = graphCsrArrays(graph)

    expect(arrays.indices).toEqual(BigUint64Array.from([3n, 3n, 3n, 3n]))
    expect(arrays.edgeIds).toEqual(BigUint64Array.from([9n, 9n, 9n, 9n]))
  })

  it('falls back to the JSON csr when the Arrow payload is unusable', () => {
    const graph = handGraph()
    graph.csrArrowIpc = new Uint8Array([0, 0, 0, 0])
    const arrays = graphCsrArrays(graph)

    expect(arrays.indptr).toEqual(BigUint64Array.from([0n, 2n, 3n, 3n, 4n]))
    expect(arrays.indices).toEqual(BigUint64Array.from([1n, 2n, 2n, 0n]))
    expect(arrays.edgeIds).toEqual(BigUint64Array.from([0n, 1n, 2n, 3n]))
  })

  it('returns a null edgeIds array when the reused JSON csr has none', () => {
    const graph = handGraph()
    graph.csr = { indptr: [0, 2, 3, 3, 4], indices: [1, 2, 2, 0], edgeIds: null }

    expect(graphCsrArrays(graph).edgeIds).toBeNull()
  })
})
