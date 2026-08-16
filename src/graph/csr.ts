import { tableFromIPC } from 'apache-arrow'
import type { GraphCsr, GraphCsrArrays, NormalizedGraphData } from '../types/graph.ts'

export function buildGraphCsr(graphData: NormalizedGraphData): GraphCsr {
  if (
    graphData.csr &&
    graphData.csr.indptr.length === graphData.nodes.length + 1 &&
    graphData.csr.indices.length === graphData.links.length
  ) {
    return graphData.csr
  }

  const nodeIndex = new Map(graphData.nodes.map((node, index) => [node.id, index]))
  const outgoing: Array<Array<{ target: number; edgeIndex: number }>> = Array.from({ length: graphData.nodes.length }, () => [])

  graphData.links.forEach((link, edgeIndex) => {
    const sourceIndex = nodeIndex.get(link.source)
    const targetIndex = nodeIndex.get(link.target)
    if (sourceIndex === undefined || targetIndex === undefined) return
    outgoing[sourceIndex].push({ target: targetIndex, edgeIndex })
  })

  const indptr: number[] = []
  const indices: number[] = []
  const edgeIds: number[] = []

  outgoing.forEach(neighbors => {
    indptr.push(indices.length)
    neighbors.forEach(({ target, edgeIndex }) => {
      indices.push(target)
      edgeIds.push(edgeIndex)
    })
  })
  indptr.push(indices.length)

  return { indptr, indices, edgeIds }
}

export function ipcBytesToUint8Array(bytes: number[] | Uint8Array) {
  return bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes)
}

export function arrowColumnToBigUint64Array(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  table: any,
  columnName: string,
): BigUint64Array {
  const column = table.getChild(columnName)
  if (!column) return new BigUint64Array()

  const values: bigint[] = []
  for (let index = 0; index < column.length; index += 1) {
    const value = column.get(index)
    if (value !== null && value !== undefined) {
      values.push(BigInt(value))
    }
  }
  return new BigUint64Array(values)
}

export function decodeArrowCsr(graphData: NormalizedGraphData): GraphCsrArrays | null {
  if (!graphData.csrArrowIpc) return null

  try {
    const table = tableFromIPC(ipcBytesToUint8Array(graphData.csrArrowIpc))
    const indptr = arrowColumnToBigUint64Array(table, 'indptr')
    const indices = arrowColumnToBigUint64Array(table, 'indices')
    const edgeIds = arrowColumnToBigUint64Array(table, 'edge_ids')
    if (indptr.length === graphData.nodes.length + 1 && indices.length === graphData.links.length) {
      return {
        indptr,
        indices,
        edgeIds: edgeIds.length === graphData.links.length ? edgeIds : null,
      }
    }
  } catch (err) {
    console.warn('Failed to decode Arrow CSR, falling back to JSON CSR', err)
  }

  return null
}

export function graphCsrArrays(graphData: NormalizedGraphData): GraphCsrArrays {
  const arrowCsr = decodeArrowCsr(graphData)
  if (arrowCsr) return arrowCsr

  const csr = buildGraphCsr(graphData)
  return {
    indptr: new BigUint64Array(csr.indptr.map(BigInt)),
    indices: new BigUint64Array(csr.indices.map(BigInt)),
    edgeIds: csr.edgeIds ? new BigUint64Array(csr.edgeIds.map(BigInt)) : null,
  }
}
