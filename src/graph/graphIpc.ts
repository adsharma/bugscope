import { tableFromIPC, type Table, type Vector } from 'apache-arrow'

/**
 * Zero-copy decode of the bulk link columns from `get_graph_link_indices`.
 *
 * The backend serializes link endpoints as u32 node indices in one Arrow IPC
 * stream (raw binary IPC, no JSON round-trip). `table.getChild(...).toArray()`
 * returns typed-array VIEWS over the Arrow buffers — no per-element loop, no
 * allocation beyond the view object. Indices refer to positions in the
 * `nodes` array of the JSON GraphData payload (deterministically sorted by id
 * on the backend).
 */
export interface GraphLinkIndices {
  readonly sourceIdx: Uint32Array
  readonly targetIdx: Uint32Array
  readonly linkCount: number
}

function u32Column(table: Table, name: string): Uint32Array {
  const column: Vector | null = table.getChild(name)
  if (!column || column.nullCount > 0) {
    throw new Error(`Arrow column '${name}' missing or contains nulls`)
  }
  const values = column.toArray()
  if (!(values instanceof Uint32Array)) {
    throw new Error(`Arrow column '${name}' is ${values.constructor.name}, expected Uint32Array`)
  }
  return values
}

export function decodeLinkIndices(ipcBytes: ArrayBuffer | Uint8Array): GraphLinkIndices {
  const table = tableFromIPC(ipcBytes)
  const sourceIdx = u32Column(table, 'source_idx')
  const targetIdx = u32Column(table, 'target_idx')
  if (sourceIdx.length !== targetIdx.length) {
    throw new Error(
      `Link index columns disagree: ${sourceIdx.length} sources vs ${targetIdx.length} targets`,
    )
  }
  return {
    sourceIdx,
    targetIdx,
    linkCount: sourceIdx.length,
  }
}

/**
 * Attach per-node PageRank scores (from the JSON payload) to the index space of
 * a decoded link table, producing a Float32Array aligned with `nodes` order.
 * Nodes without a score get NaN — the renderer can branch on Number.isNaN
 * without a second pass.
 */
export function pageRankVector(
  nodeCount: number,
  nodes: ReadonlyArray<{ pageRank?: number }>,
): Float32Array {
  const ranks = new Float32Array(nodeCount).fill(Number.NaN)
  for (let index = 0; index < nodeCount; index += 1) {
    const rank = nodes[index]?.pageRank
    if (typeof rank === 'number' && Number.isFinite(rank)) {
      ranks[index] = rank
    }
  }
  return ranks
}
