import type { NormalizedGraphData } from '../types/graph.ts'
import type { GraphInput } from './sage/force/core/types.ts'

// The bugscope <-> @sage/force seam, kept out of GraphView so it is testable in a node
// environment (importing the sigma root entry evaluates WebGL2RenderingContext at module scope
// and throws outside a browser).
//
// THE CONTRACT THIS MODULE EXISTS TO PROTECT: the kernel does not work in bugscope's node
// order. `buildIndex` (core/graph.ts) sorts ids LEXICALLY and every per-node array in or out of
// the kernel — including the interleaved buffer from `positions()` — is in that dense order.
// Sigma iterates in insertion order. So slot i belongs to `ids[i]`, never to the i-th node of
// the graph, and the only legal crossing is through ids[i] / indexOf(id).

// A minimum viable position holder: the live IcebugSigmaGraph node-attribute objects satisfy it.
export interface MutablePosition {
  x: number
  y: number
}

export interface BBox {
  x: [number, number]
  y: [number, number]
}

// Straight projection with NO filtering: the kernel already absorbs every degenerate case in
// buildIndex/buildCSR (core/graph.ts) —
//   * duplicate node ids  collapse to one dense slot (buildIndex: Array.from(new Set(...)))
//   * self-loops          dropped         (buildCSR: `a === b` -> continue)
//   * parallel edges      collapsed, weights summed (keyed on the unordered pair)
//   * dangling endpoints  dropped         (buildCSR: `a < 0 || b < 0` -> continue)
// Pre-filtering here would only risk drifting from those rules. Weight is left off so every
// edge takes the kernel's default of 1.
export function toForceGraphInput(data: NormalizedGraphData): GraphInput {
  return {
    nodes: data.nodes.map(node => ({ id: node.id })),
    edges: data.links.map(link => ({ source: link.source, target: link.target })),
  }
}

// The kernel's view of a zoom BAND: the fine stratum only. A band graph holds two whole levels,
// but simulating both would have the coarse discs repel the very children they are dissolving
// into — the coarse half is never simulated, it is DRAWN at the mean of its members' kernel
// positions (lib/bandFrame.ts). So the kernel gets the fine nodes and the links wholly inside the
// fine stratum; a link with a coarse endpoint belongs to the coarse picture and is dropped with
// it. Same no-filtering philosophy as above for everything else — degenerate edges still go to
// the kernel, which absorbs them.
export function toBandForceInput(data: NormalizedGraphData, isCoarse: (id: string) => boolean): GraphInput {
  const nodes: Array<{ id: string }> = []
  for (const node of data.nodes) {
    if (!isCoarse(node.id)) nodes.push({ id: node.id })
  }
  const edges: Array<{ source: string; target: string }> = []
  for (const link of data.links) {
    if (isCoarse(link.source) || isCoarse(link.target)) continue
    edges.push({ source: link.source, target: link.target })
  }
  return { nodes, edges }
}

// Kernel -> sigma. `positions` is interleaved [x0,y0,x1,y1,...] in DENSE order, so it is read
// alongside `ids` and written through the map by id. Mutating the attribute objects in place is
// what makes motion visible without setNodeAttribute (which replaces the object, breaking the
// reference IcebugSigmaGraph retained, and emits one event per node).
export function writePositions(
  positions: Float32Array,
  ids: readonly string[],
  positionsById: Map<string, MutablePosition>,
): void {
  for (let i = 0; i < ids.length; i++) {
    const target = positionsById.get(ids[i])
    if (!target) continue
    target.x = positions[2 * i]
    target.y = positions[2 * i + 1]
  }
}

// A raw (unpadded) world extent plus how many points produced it — what the frame assembly's one
// node pass accumulates while it places nodes (src/render/displayPipeline.ts FrameExtent), so that
// the frame never scans positions again just to find its box. `count <= 0` means "no honest extent".
export interface PositionExtent {
  minX: number
  maxX: number
  minY: number
  maxY: number
  count: number
}

// The PADDING ARITHMETIC, split out of positionsBBox: an extent plus a padding factor is a box, and
// the same extent answers for as many paddings as the caller wants (the frame asks for the settled
// padding and, only when the picture has outgrown its frame, the growth one — which used to be a
// second full scan of every position).
//
// Writes into `out` and returns it: the frame's coverage test runs every frame and must not
// allocate, while a box that gets PINNED must be a fresh object (the renderer stores it by
// reference — see GraphRenderer.setViewFrame). Callers that pin pass a fresh `out`.
export function writeBBoxFromExtent(extent: PositionExtent, padding: number, out: BBox): BBox {
  if (extent.count <= 0 || !Number.isFinite(extent.minX) || !Number.isFinite(extent.minY)) {
    out.x[0] = -1
    out.x[1] = 1
    out.y[0] = -1
    out.y[1] = 1
    return out
  }
  const cx = (extent.minX + extent.maxX) / 2, cy = (extent.minY + extent.maxY) / 2
  const halfW = Math.max((extent.maxX - extent.minX) / 2, 1) * padding
  const halfH = Math.max((extent.maxY - extent.minY) / 2, 1) * padding
  out.x[0] = cx - halfW
  out.x[1] = cx + halfW
  out.y[0] = cy - halfH
  out.y[1] = cy + halfH
  return out
}

/** A fresh box with the same numbers — for pinning a box computed into scratch. */
export function cloneBBox(box: BBox): BBox {
  return { x: [box.x[0], box.x[1]], y: [box.y[0], box.y[1]] }
}

// Module scratch for the scanning wrapper below. Safe as a singleton: `positionsBBox` fills it and
// consumes it synchronously before returning.
const SCAN_EXTENT: PositionExtent = { minX: 0, maxX: 0, minY: 0, maxY: 0, count: 0 }

// Bounding box of an interleaved position buffer, scaled about its own center by `padding`.
// Degenerate inputs (no nodes, one node, a fully collapsed axis) still have to produce a box
// with non-zero width, or sigma's normalization divides by zero.
export function positionsBBox(positions: Float32Array, padding: number): BBox {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  let count = 0
  for (let i = 0; i + 1 < positions.length; i += 2) {
    const x = positions[i], y = positions[i + 1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    count += 1
  }
  SCAN_EXTENT.minX = minX
  SCAN_EXTENT.maxX = maxX
  SCAN_EXTENT.minY = minY
  SCAN_EXTENT.maxY = maxY
  SCAN_EXTENT.count = count
  return writeBBoxFromExtent(SCAN_EXTENT, padding, { x: [0, 0], y: [0, 0] })
}

// Is `inner` entirely inside `outer`? Used to keep the pinned normalization frame grow-only
// while the layout relaxes: re-pinning only when nodes would otherwise leave the frame is what
// separates "the view zooms out a few times" from the per-frame rescale that makes a live
// layout breathe.
export function bboxCovers(outer: BBox, inner: BBox): boolean {
  return outer.x[0] <= inner.x[0] && outer.x[1] >= inner.x[1]
    && outer.y[0] <= inner.y[0] && outer.y[1] >= inner.y[1]
}
