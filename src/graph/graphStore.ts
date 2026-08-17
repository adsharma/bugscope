/**
 * GraphStore — the owned graph container (Project Sigma-Ectomy, Phase E2).
 *
 * Replaced `IcebugSigmaGraph` at the construction site (`buildSigmaGraphBundle`) so that sigma
 * could keep rendering from OUR container through the interim phases. Since E5 the owned
 * `GraphRenderer` is its only consumer, and this is simply the app's graph container.
 *
 * WHAT IT DROPS, AND WHY.
 *   * Apache-Arrow tables. The fork builds two `tableFromArrays(...)` tables straight out of its
 *     constructor (`helium/icebug.ts:165-166, 277-299`) that NOTHING in sigma or the app reads.
 *     Pure per-swap waste; this container builds none.
 *   * Graph-event emission. sigma's constructor bound 10 graph events (`sigma.ts:639-648`) but the
 *     app triggers none of them — every pixel change is driven by the app's own frame calling
 *     `renderer.render()` (see SigmaGraphView). `on` / `removeListener` are therefore inert no-op
 *     stubs, and since E5 nothing observes them at all: the owned renderer subscribes to nothing.
 *     They survive this phase only because the `SigmaGraph` type parity they exist for dies as one
 *     piece with the fork itself, in E6 (with `extends EventEmitter` and the unused `attributes`).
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
 *      this container (see SigmaGraphView:1725).
 *   #3 Structure is immutable by convention: this class has no add/remove/drop surface. Structural
 *      change = build a new GraphStore and `renderer.setGraph(store)` (the drill path's union
 *      graph relies on exactly this). Only attribute objects (node and edge) are mutable, in place,
 *      by reference.
 *
 * This module intentionally imports no React, no DOM and no sigma code — but it DOES extend node's
 * `EventEmitter` (like the fork's IcebugSigmaGraph does), because sigma's `SigmaGraph` interface
 * is `Pick<EventEmitter, 'on' | 'removeListener'>` and `new Sigma(graph, ...)` type-checks only if
 * the container's `on`/`removeListener` return `this: EventEmitter`. The emitter is inert:
 * GraphStore never calls `emit`, and the app triggers no graph events.
 */

import { EventEmitter } from 'events'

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
 * The graph container. Still structurally implements the fork's `SigmaGraph<N, E, G>` interface
 * (`.deps/sigma.js/packages/sigma/src/graph.ts`) — the parity that let sigma render from it
 * through E2–E4. Since E5 its only consumer is the owned `GraphRenderer`, whose `RendererGraph`
 * needs a far smaller surface; the leftovers go with the fork in E6.
 */
export class GraphStore<
  N extends Attributes = Attributes,
  E extends Attributes = Attributes,
  G extends Attributes = Attributes,
> extends EventEmitter {
  /** Unused; present for the `SigmaGraph` type parity that dies with the fork in E6. */
  attributes?: G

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
    super()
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

  /**
   * Inert emitter stub — see module doc. Sigma's `bindGraphHandlers` subscribed 10 graph events at
   * construction (`sigma.ts:639-648`); the app triggered none, so it is a no-op that still
   * satisfies sigma's `SigmaGraph` type and `validateGraph`. Deleted in E6 with that type.
   */
  override on(_eventName: string | symbol, _listener: (...args: unknown[]) => void): this {
    void _eventName
    void _listener
    return this
  }

  /**
   * Inert emitter stub (counterpart of `on`). Deleted in E6.
   */
  override removeListener(_eventName: string | symbol, _listener: (...args: unknown[]) => void): this {
    void _eventName
    void _listener
    return this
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