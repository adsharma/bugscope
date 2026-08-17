// FORK CITATIONS below (`file.ts:NNN`) point into the sigma.js fork this code was ported from:
// https://github.com/adsharma/sigma.js @ `icebug-arrow-graph` (a878d4de), paths relative to
// `packages/sigma/src/`. E6 removed the fork as a dependency; these line numbers are FROZEN at
// the state it was ported from and are deliberately not re-verified against upstream drift.
/**
 * GraphStore — the owned graph container (Project Sigma-Ectomy, Phase E2).
 *
 * Replaced `IcebugSigmaGraph` at the construction site (`buildGraphBundle`) so that sigma
 * could keep rendering from OUR container through the interim phases. Since E5 the owned
 * `GraphRenderer` is its only consumer, and this is simply the app's graph container.
 *
 * WHAT IT DROPS, AND WHY.
 *   * Apache-Arrow tables. The fork builds two `tableFromArrays(...)` tables straight out of its
 *     constructor (`helium/icebug.ts:165-166, 277-299`) that NOTHING in sigma or the app reads.
 *     Pure per-swap waste; this container builds none.
 *   * Graph-event emission. sigma's constructor bound 10 graph events (`sigma.ts:639-648`) but the
 *     app triggered none of them — every pixel change is driven by the app's own frame calling
 *     `renderer.render()` (see GraphView). Through E2–E4 this class carried inert `on` /
 *     `removeListener` no-op stubs and `extends EventEmitter` purely so sigma's `SigmaGraph` type
 *     accepted it. E6 deleted all of it along with the fork: the owned renderer subscribes to
 *     nothing, so the container is not an emitter at all.
 *
 * INVARIANTS.
 *   #1 Retention by reference: `nodeAttributes = nodes.map(n => n.attributes)`. `getNodeAttributes`
 *      returns the EXACT object that was passed in, and two GraphStores built over the same node
 *      attribute objects (the union/drill path — the union MUST reuse the incoming graph's objects
 *      so both graphs move together) return the SAME object. In-place mutation through one store is
 *      visible through the other. Edge attribute objects (`edgeAttributes`) are retained by
 *      reference the same way.
 *   #2 CSR-order edge iteration: `forEachEdge` (and `edges()`) visit edges in CSR array order —
 *      the order the edge program draws in, which is also the order `last-hit-wins` picking runs
 *      in. The palette's per-edge colours depend on this order being stable across the fork and
 *      this container (see GraphView:1725).
 *   #3 Structure is immutable by convention: this class has no add/remove/drop surface. Structural
 *      change = build a new GraphStore and `renderer.setGraph(store)` (the drill path's union
 *      graph relies on exactly this). Only attribute objects (node and edge) are mutable, in place,
 *      by reference.
 *
 * This module imports nothing: no React, no DOM, no node builtins, no renderer code.
 */

export type Attributes = Record<string, unknown>

/** The CSR arrays the constructor accepts. Mirrors the fork's CSRArray (number[] | Uint32Array | BigUint64Array). */
export type CSRArray = number[] | Uint32Array | BigUint64Array

/** A single node slot: the attribute object is retained BY REFERENCE (invariant #1). */
export interface GraphStoreNodeInput<N extends Attributes> {
  key: string
  attributes: N
}

/**
 * The constructor's shape — the same CSR shape as the fork's `IcebugSigmaGraphCSROptions`.
 *
 * `nodes` are kept in insertion order (that is `order`, `nodes()`, `forEachNode` order).
 * `edgeAttributes` / `edgeKeys` are perpendicular arrays indexed by ORIGINAL edge id (link order);
 * each CSR edge position carries an `edgeIds[ptr]` that maps back to that id. `edgeAttributes`
 * objects and `edgeKeys` strings are retained by reference through that mapping.
 */
export interface GraphStoreCSROptions<N extends Attributes, E extends Attributes> {
  directed?: boolean
  nodes: Array<GraphStoreNodeInput<N>>
  csr: {
    indptr: CSRArray
    indices: CSRArray
    edgeIds?: CSRArray | null
  }
  edgeAttributes?: E[]
  edgeKeys?: string[]
}

function toNumber(value: number | bigint): number {
  return typeof value === 'bigint' ? Number(value) : value
}

function readCSRValue(values: CSRArray, index: number): number {
  return toNumber(values[index] as number | bigint)
}

/**
 * The graph container. Through E2–E4 it structurally implemented the fork's `SigmaGraph<N, E, G>`
 * interface (`graph.ts:1-49`) — the parity that let sigma render from it. Since E5 its only
 * consumer is the owned `GraphRenderer`, whose `RendererGraph` needs a far smaller surface, and E6
 * deleted the leftovers that existed only for that type (the emitter base, the `on` /
 * `removeListener` stubs, and the unused graph-attributes slot).
 */
export class GraphStore<
  N extends Attributes = Attributes,
  E extends Attributes = Attributes,
> {
  readonly directed: boolean

  private readonly nodeOrder: string[]
  private readonly nodeIndex: Map<string, number>
  private readonly nodeAttributes: N[]

  private readonly indptr: CSRArray
  private readonly indices: CSRArray
  private readonly edgeOrder: string[]
  private readonly edgeIndex: Map<string, number>
  private readonly edgeAttributes: E[]
  private readonly edgeSources: Uint32Array
  private readonly edgeTargets: Uint32Array

  constructor(options: GraphStoreCSROptions<N, E>) {
    this.directed = options.directed ?? true
    this.nodeOrder = options.nodes.map(node => node.key)
    this.nodeIndex = new Map(this.nodeOrder.map((key, index) => [key, index]))
    // Invariant #1 (nodes): by reference — this is the SAME object the caller passed in.
    this.nodeAttributes = options.nodes.map(node => node.attributes)

    this.indptr = options.csr.indptr
    this.indices = options.csr.indices

    const edgeCount = this.indices.length
    this.edgeSources = new Uint32Array(edgeCount)
    this.edgeTargets = new Uint32Array(edgeCount)
    this.edgeOrder = new Array<string>(edgeCount)
    this.edgeAttributes = new Array<E>(edgeCount)

    for (let source = 0; source < this.nodeOrder.length; source++) {
      const start = readCSRValue(this.indptr, source)
      const end = readCSRValue(this.indptr, source + 1)
      for (let ptr = start; ptr < end; ptr++) {
        // Invariant #2: edges are held in CSR array order (ptr order) — the paint order.
        // `edgeIds[ptr]` maps this CSR position back to the ORIGINAL edge id, which indexes the
        // caller's perpendicular `edgeKeys` / `edgeAttributes` arrays (retained by reference).
        const edgeId = options.csr.edgeIds ? readCSRValue(options.csr.edgeIds, ptr) : ptr
        this.edgeSources[ptr] = source
        this.edgeTargets[ptr] = readCSRValue(this.indices, ptr)
        this.edgeOrder[ptr] = options.edgeKeys?.[edgeId] ?? String(edgeId)
        this.edgeAttributes[ptr] = options.edgeAttributes?.[edgeId] ?? ({} as E)
      }
    }

    this.edgeIndex = new Map(this.edgeOrder.map((key, index) => [key, index]))
  }

  get order(): number {
    return this.nodeOrder.length
  }

  get size(): number {
    return this.edgeOrder.length
  }

  nodes(): string[] {
    return this.nodeOrder.slice()
  }

  edges(): string[] {
    return this.edgeOrder.slice()
  }

  forEachNode(callback: (node: string, attributes: N) => void): void {
    for (let i = 0; i < this.nodeOrder.length; i++) {
      callback(this.nodeOrder[i], this.nodeAttributes[i])
    }
  }

  /**
   * Visits edges in CSR array order — invariant #2. This is the order sigma's edge program draws
   * them in and the order CPU picking falls back to, and it must match what the fork's
   * `IcebugSigmaGraph.forEachEdge` produced.
   */
  forEachEdge(
    callback: (edge: string, attributes: E, source: string, target: string, sourceAttributes: N, targetAttributes: N) => void,
  ): void {
    for (let i = 0; i < this.edgeOrder.length; i++) {
      const sourceIndex = this.edgeSources[i]
      const targetIndex = this.edgeTargets[i]
      callback(
        this.edgeOrder[i],
        this.edgeAttributes[i],
        this.nodeOrder[sourceIndex],
        this.nodeOrder[targetIndex],
        this.nodeAttributes[sourceIndex],
        this.nodeAttributes[targetIndex],
      )
    }
  }

  /**
   * Visits edges in CSR array order with their SOURCE and TARGET NODE ORDER INDICES (invariant
   * #2 — the CSR position is the paint order). The indices index the same order
   * `forEachNode`/`nodes()` visit, which is what lets the display pipeline index its per-node
   * cache while filling the edge programs in draw order.
   */
  forEachCsrEdge(
    callback: (position: number, sourceIndex: number, targetIndex: number, key: string, attributes: E) => void,
  ): void {
    for (let i = 0; i < this.edgeOrder.length; i++) {
      callback(i, this.edgeSources[i], this.edgeTargets[i], this.edgeOrder[i], this.edgeAttributes[i])
    }
  }

  /**
   * RANDOM ACCESS BY CSR POSITION — the four reads `forEachCsrEdge` hands its callback, for a
   * consumer that already knows WHICH edges it wants. The overlay's edge-label pass is driven by a
   * candidate list from the frame assembly (displayPipeline's `edgeLabelCandidates`) instead of a
   * second full CSR walk, and these are what let it resolve a position without one.
   *
   * No bounds checking, deliberately: a position always comes from an iteration or from
   * `edgeIndexOf` of this same store, and the render path must not pay a compare per edge for a
   * hazard the callers cannot produce.
   */
  edgeSourceIndexAt(position: number): number {
    return this.edgeSources[position]
  }

  edgeTargetIndexAt(position: number): number {
    return this.edgeTargets[position]
  }

  edgeKeyAt(position: number): string {
    return this.edgeOrder[position]
  }

  edgeAttributesAt(position: number): E {
    return this.edgeAttributes[position]
  }

  /** The edge's CSR position — the paint-order index every per-edge array is keyed by. `-1` for an
   *  unknown key. (The `nodeIndexOf` of the edge side.) */
  edgeIndexOf(edge: string): number {
    const index = this.edgeIndex.get(edge)
    return index === undefined ? -1 : index
  }

  filterNodes(callback: (node: string, attributes: N) => boolean): string[] {
    const result: string[] = []
    for (let i = 0; i < this.nodeOrder.length; i++) {
      if (callback(this.nodeOrder[i], this.nodeAttributes[i])) result.push(this.nodeOrder[i])
    }
    return result
  }

  hasNode(node: string): boolean {
    return this.nodeIndex.has(node)
  }

  /**
   * The node's position in NODE ORDER — the index every parallel per-node array in the render
   * path is keyed by (the display cache's typed arrays, the disc instance slots, the CSR edge
   * pass's source/target indices). `-1` for an unknown node.
   *
   * Added for the owned overlay (E4 s2): the hover pass and the edge-label selection know the
   * hovered node by ID (the dispatcher's currency) but read it out of the display cache by INDEX.
   * Exposing the map the store already keeps beats every consumer rebuilding its own.
   */
  nodeIndexOf(node: string): number {
    const index = this.nodeIndex.get(node)
    return index === undefined ? -1 : index
  }

  hasEdge(edge: string): boolean {
    return this.edgeIndex.has(edge)
  }

  source(edge: string): string {
    return this.nodeOrder[this.edgeSources[this.getEdgeIndex(edge)]]
  }

  target(edge: string): string {
    return this.nodeOrder[this.edgeTargets[this.getEdgeIndex(edge)]]
  }

  extremities(edge: string): [string, string] {
    const index = this.getEdgeIndex(edge)
    return [
      this.nodeOrder[this.edgeSources[index]],
      this.nodeOrder[this.edgeTargets[index]],
    ]
  }

  /** Invariant #1 (nodes): returns the exact attribute object that was passed in. */
  getNodeAttributes(node: string): N {
    return this.nodeAttributes[this.getNodeIndex(node)]
  }

  getNodeAttribute(node: string, name: string): unknown {
    return this.getNodeAttributes(node)[name]
  }

  /**
   * Writes a copy of the node's attributes with `name` set to `value`, replacing the reference.
   * NOTE this BREAKS invariant #1 for that node (the returned object differs from the one passed
   * in) and does NOT emit any event (the emitter is inert). The rendering path never calls this —
   * it mutates the retained objects in place (see forceSeam.writePositions) — so it is kept only
   * for structural `SigmaGraph` parity.
   */
  setNodeAttribute(node: string, name: string, value: unknown): void {
    const index = this.getNodeIndex(node)
    this.nodeAttributes[index] = { ...this.nodeAttributes[index], [name]: value }
  }

  /** Invariant #1 (edges): returns the exact edge-attribute object that was passed in. */
  getEdgeAttributes(edge: string): E {
    return this.edgeAttributes[this.getEdgeIndex(edge)]
  }

  degree(node: string): number {
    const index = this.getNodeIndex(node)
    return readCSRValue(this.indptr, index + 1) - readCSRValue(this.indptr, index)
  }

  neighbors(node: string): string[] {
    const index = this.getNodeIndex(node)
    const start = readCSRValue(this.indptr, index)
    const end = readCSRValue(this.indptr, index + 1)
    const result: string[] = []
    for (let ptr = start; ptr < end; ptr++) {
      result.push(this.nodeOrder[readCSRValue(this.indices, ptr)])
    }
    return result
  }

  private getNodeIndex(node: string): number {
    const index = this.nodeIndex.get(node)
    if (index === undefined) throw new Error(`GraphStore: node "${node}" not found.`)
    return index
  }

  private getEdgeIndex(edge: string): number {
    const index = this.edgeIndex.get(edge)
    if (index === undefined) throw new Error(`GraphStore: edge "${edge}" not found.`)
    return index
  }
}