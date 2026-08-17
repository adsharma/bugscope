import { describe, it, expect } from 'vitest'
import { DisplayPipeline, getRenderParams, type PipelineEdgeAttrs, type PipelineNodeAttrs } from './displayPipeline.ts'
import { createStyleResolver } from './styleResolver.ts'
import { NodeDiscsProgram } from './programs/discs.ts'
import { EdgeBodyProgram } from './programs/edgeBody.ts'
import { ArrowHeadProgram } from './programs/arrowHead.ts'
import { createRecordingGl } from './glTestStub.ts'
import { floatColor } from './colors.ts'
import { GraphStore } from '../graph/graphStore.ts'
import type { GraphNode } from '../types/graph.ts'
import type { ViewFrame } from './viewTransform.ts'

function graphNode(id: string): GraphNode {
  return { id, name: id, label: id }
}

// Graph: nodes a(0,0 size10), b(4,3 size8), h(100,100 size5, HIDDEN via size channel).
// Edges (CSR, paint order): a->b (red, size2), a->h (green, size2, hidden endpoint), b->a (blue, size2).
function buildGraph() {
  const nodes: Array<{ key: string; attributes: PipelineNodeAttrs }> = [
    { key: 'a', attributes: { x: 0, y: 0, nodeType: 'leaf' } },
    { key: 'b', attributes: { x: 4, y: 3, nodeType: 'leaf' } },
    { key: 'h', attributes: { x: 100, y: 100, nodeType: 'leaf' } },
  ]
  const edgeAttributes: PipelineEdgeAttrs[] = [
    { color: '#ff0000', size: 2 },
    { color: '#00ff00', size: 2 },
    { color: '#0000ff', size: 2 },
  ]
  return new GraphStore<PipelineNodeAttrs, PipelineEdgeAttrs>({
    directed: true,
    nodes,
    csr: {
      indptr: [0, 2, 3, 3],
      indices: [1, 2, 0],
      edgeIds: [0, 1, 2],
    },
    edgeAttributes,
    edgeKeys: ['a->b', 'a->h', 'b->a'],
  })
}

function makeResolver(graph: GraphStore<PipelineNodeAttrs, PipelineEdgeAttrs>) {
  return createStyleResolver({
    lookupNode: id => (graph.hasNode(id) ? graphNode(id) : undefined),
    getNodeDisplayName: n => n.name.toUpperCase(),
    getNodeSize: n => ({ a: 10, b: 8, h: 5 })[n.id] ?? 2,
    getNodeColor: n => ({ a: '#111111', b: '#222222', h: '#333333' })[n.id] ?? '#999',
    // h is hidden (size below TRANSITION_HIDE_BELOW).
    sizeOf: id => (id === 'h' ? 0.01 : undefined),
    colorOf: () => undefined,
    hasForcedLabel: () => false,
    isNewlyExpanded: () => false,
    getFocusedNodeId: () => null,
  })
}

function makePipeline() {
  const graph = buildGraph()
  const style = makeResolver(graph)
  const rec = createRecordingGl()
  const discs = new NodeDiscsProgram(rec.gl)
  const body = new EdgeBodyProgram(rec.gl)
  const head = new ArrowHeadProgram(rec.gl)
  const pipeline = new DisplayPipeline()
  return { graph, style, rec, discs, body, head, pipeline }
}

describe('DisplayPipeline.fillFrame', () => {
  it('writes RAW WORLD positions into the disc cache/array (no normalisation in the buffer)', () => {
    const { graph, style, discs, body, head, pipeline } = makePipeline()
    pipeline.fillFrame({ graph, style, discs, body, head })
    const c = pipeline.nodeCache
    expect(Array.from(c.positions)).toEqual([0, 0, 4, 3, 100, 100]) // world, untouched
    expect(c.sizes[0]).toBe(10)
    expect(c.sizes[1]).toBe(8)
    expect(c.sizes[2]).toBeCloseTo(0.01, 5) // hidden node's sizeOf channel (Float32-rounded)
    // disc array holds the same raw world x/y.
    expect(discs.array[0]).toBe(0)
    expect(discs.array[4 * 1]).toBe(4)
  })

  it('zeroes a hidden node\'s disc slot (rendering/node.ts:44-47) and keeps it in the cache', () => {
    const { graph, style, discs, body, head, pipeline } = makePipeline()
    pipeline.fillFrame({ graph, style, discs, body, head })
    expect(pipeline.nodeCache.hiddenFlags[2]).toBe(1)
    expect(discs.array.subarray(2 * 4, 3 * 4)).toEqual(new Float32Array([0, 0, 0, 0]))
    expect(discs.array[2 * 4 + 2]).toBe(0) // size slot zeroed too
  })

  it('skips an edge with a hidden endpoint, zeroing both the body and head slots (rendering/edge.ts:54-55)', () => {
    const { graph, style, discs, body, head, pipeline } = makePipeline()
    pipeline.fillFrame({ graph, style, discs, body, head })
    // Edge CSR position 1 is a->h (h hidden).
    expect(body.array.subarray(1 * 8, 2 * 8)).toEqual(new Float32Array(8))
    expect(head.array.subarray(1 * 6, 2 * 6)).toEqual(new Float32Array(6))
    // Edge position 0 (a->b) is drawn.
    expect(body.array[6]).toBe(floatColor('#ff0000'))
  })

  it('fills BOTH edge programs from one CSR pass with the hand-computed records', () => {
    const { graph, style, discs, body, head, pipeline } = makePipeline()
    pipeline.fillFrame({ graph, style, discs, body, head })
    // Edge 0: a(0,0)->b(4,3), thickness 2, color red.
    //   dx=4, dy=3, |d|^2=25, len=0.2 -> n1 = -3*0.2*2 = -1.2, n2 = 4*0.2*2 = 1.6.
    expectArrayCloseTo(body.array.subarray(0, 8), [0, 0, 4, 3, -1.2, 1.6, floatColor('#ff0000'), 8])
    expectArrayCloseTo(head.array.subarray(0, 6), [4, 3, 1.2, -1.6, 8, floatColor('#ff0000')])
    // Edge 2: b(4,3)->a(0,0), thickness 2, color blue.
    //   dx=-4, dy=-3, len=0.2 -> n1 = -(-3)*0.2*2 = 1.2, n2 = (-4)*0.2*2 = -1.6. target radius = a.size = 10.
    expectArrayCloseTo(body.array.subarray(2 * 8, 2 * 8 + 8), [4, 3, 0, 0, 1.2, -1.6, floatColor('#0000ff'), 10])
    expectArrayCloseTo(head.array.subarray(2 * 6, 2 * 6 + 6), [0, 0, -1.2, 1.6, 10, floatColor('#0000ff')])
  })

  it('sets the program counts to the node/edge counts and leaves the cache sized', () => {
    const { graph, style, discs, body, head, pipeline } = makePipeline()
    pipeline.fillFrame({ graph, style, discs, body, head })
    expect(pipeline.nodeCount).toBe(3)
    expect(pipeline.edgeCount).toBe(3)
    expect(discs.count).toBe(3)
    expect(body.count).toBe(3)
    expect(head.count).toBe(3)
    expect(pipeline.nodeCache.count).toBe(3)
  })

  it('is grow-only: refilling a stable graph does not reallocate the backing arrays', () => {
    const { graph, style, discs, body, head, pipeline } = makePipeline()
    pipeline.fillFrame({ graph, style, discs, body, head })
    const discArray = discs.array
    const cacheArray = pipeline.nodeCache.positions
    pipeline.fillFrame({ graph, style, discs, body, head })
    expect(discs.array).toBe(discArray)
    expect(pipeline.nodeCache.positions).toBe(cacheArray)
  })

  it('the clamped quad\'s SIX vertices: hand-computed geometry from the constant table + instance (edge-clamped vert.glsl:11-48)', () => {
    const { graph, style, discs, body, head, pipeline } = makePipeline()
    pipeline.fillFrame({ graph, style, discs, body, head })
    const vertices = expandClampedQuad(body, 0, { cr: 1, sizeRatio: 1, minThickness: 1.7, lengthRatio: 2.5 })
    // Hand-derived for source (0,0) size10, target (4,3) size8, thickness 2:
    //   rows: (0,1,0) (0,-1,0) (1,1,1) (1,1,1) (0,-1,0) (1,-1,-1)
    const expected: number[][] = [
      [-1.2, 1.6],
      [1.2, -1.6],
      [-18, -11],
      [-18, -11],
      [1.2, -1.6],
      [-15.6, -14.2],
    ]
    expect(vertices.length).toBe(6)
    for (let i = 0; i < 6; i++) {
      expect(vertices[i][0]).toBeCloseTo(expected[i][0], 5)
      expect(vertices[i][1]).toBeCloseTo(expected[i][1], 5)
    }
  })

  it('the arrow head\'s delta: the three barycentric rows pick tip/base corners (edge-arrow-head vert.glsl:24-43)', () => {
    const { graph, style, discs, body, head, pipeline } = makePipeline()
    pipeline.fillFrame({ graph, style, discs, body, head })
    // Head for edge 0 at target (4,3), radius 8, thickness 2; cr=1, sizeRatio=1, minThickness=1.7,
    // lengthRatio=2.5, widenessRatio=2.
    const delta = arrowDeltas(head, 0, { cr: 1, sizeRatio: 1, minThickness: 1.7, lengthRatio: 2.5, widenessRatio: 2 })
    const unit = { x: 0.6, y: -0.8 } // a_normal = (1.2,-1.6) -> unitNormal
    const radius = 8
    const webGLThickness = 2
    const webGLNodeRadius = radius * 2 // *cr/sizeRatio = *1
    const headLen = webGLThickness * 2.5 * 2
    const headThk = webGLThickness * 2
    // da row [1,0,0]: tip sits at webGLNodeRadius along the normal (the disc edge at the target).
    expect(delta[0][0]).toBeCloseTo(webGLNodeRadius * unit.y, 5)
    expect(delta[0][1]).toBeCloseTo(-webGLNodeRadius * unit.x, 5)
    base1 = { x: (radius * 2 + headLen) * unit.y + headThk * unit.x, y: -(radius * 2 + headLen) * unit.x + headThk * unit.y }
    base2 = { x: (radius * 2 + headLen) * unit.y - headThk * unit.x, y: -(radius * 2 + headLen) * unit.x - headThk * unit.y }
    expect(delta[1][0]).toBeCloseTo(base1.x, 5)
    expect(delta[1][1]).toBeCloseTo(base1.y, 5)
    expect(delta[2][0]).toBeCloseTo(base2.x, 5)
    expect(delta[2][1]).toBeCloseTo(base2.y, 5)
  })
})

describe('getRenderParams (owned equivalent of sigma.ts:1573-1588)', () => {
  const frame: ViewFrame = {
    bbox: { x: [0, 4], y: [0, 3] },
    camera: { x: 0.5, y: 0.5, ratio: 1, angle: 0 },
    dimensions: { width: 1000, height: 1000 },
    padding: 30,
  }

  it('sizeRatio = sqrt(ratio) (1/scaleSize, sigma.ts:1582 + :2428-2434)', () => {
    expect(getRenderParams(frame).sizeRatio).toBe(1)
    expect(getRenderParams({ ...frame, camera: { ...frame.camera, ratio: 4 } }).sizeRatio).toBe(2)
  })

  it('uses the WORLD matrix (normalisation folded in) and a positive correctionRatio', () => {
    const p = getRenderParams(frame, 2)
    expect(p.matrix.length).toBe(9)
    expect(p.correctionRatio).toBeGreaterThan(0)
    expect(p.pixelRatio).toBe(2)
    expect(p.minEdgeThickness).toBe(1.7)
    expect(p.antiAliasingFeather).toBe(1)
  })

  it('a bbox change alters the matrix but NOT the buffers (the torn-transform window dies)', () => {
    const { graph, style, discs, body, head, pipeline } = makePipeline()
    pipeline.fillFrame({ graph, style, discs, body, head })
    const before = Array.from(discs.array)
    const small: ViewFrame = { ...frame, bbox: { x: [0, 1], y: [0, 1] } }
    const big: ViewFrame = { ...frame, bbox: { x: [0, 100], y: [0, 100] } }
    expect(getRenderParams(small).matrix).not.toEqual(getRenderParams(big).matrix)
    // And the buffers never changed between the two frames — positions stayed RAW WORLD.
    const after = Array.from(discs.array)
    expect(after).toEqual(before)
  })
})

// --- GLSL-mirror helpers (replicate the fork's vert shaders for hand-checked geometry) -------

function expandClampedQuad(
  body: EdgeBodyProgram,
  index: number,
  u: { cr: number; sizeRatio: number; minThickness: number; lengthRatio: number },
): number[][] {
  const base = index * body.stride
  const x1 = body.array[base], y1 = body.array[base + 1]
  const x2 = body.array[base + 2], y2 = body.array[base + 3]
  const n1 = body.array[base + 4], n2 = body.array[base + 5]
  const radius = body.array[base + 7]
  const normalLength = Math.hypot(n1, n2) || 1
  const pixelsThickness = Math.max(normalLength, u.minThickness * u.sizeRatio)
  const webGLThickness = (pixelsThickness * u.cr) / u.sizeRatio
  const webGLArrowHeadLength = webGLThickness * u.lengthRatio * 2

  const def = body.getDefinition()
  const rows: number[][] = []
  for (const row of def.CONSTANT_DATA) {
    const [pc, nc, rc] = row
    const normal = { x: n1 * nc, y: n2 * nc }
    const nl = Math.hypot(normal.x, normal.y) || 1
    const un = { x: normal.x / nl, y: normal.y / nl }
    const position = { x: x1 * (1 - pc) + x2 * pc, y: y1 * (1 - pc) + y2 * pc }
    const r = radius * rc
    const dir = Math.sign(r)
    const nodeRadius = (dir * r * 2 * u.cr) / u.sizeRatio
    const compLen = nodeRadius + webGLArrowHeadLength
    const comp = { x: -dir * un.y * compLen, y: dir * un.x * compLen }
    rows.push([position.x + un.x * webGLThickness + comp.x, position.y + un.y * webGLThickness + comp.y])
  }
  return rows
}

let base1: { x: number; y: number }
let base2: { x: number; y: number }

function expectArrayCloseTo(actual: ArrayLike<number>, expected: number[], precision = 5): void {
  expect(actual.length).toBe(expected.length)
  for (let i = 0; i < expected.length; i++) expect(actual[i]).toBeCloseTo(expected[i], precision)
}

function arrowDeltas(
  head: ArrowHeadProgram,
  index: number,
  u: { cr: number; sizeRatio: number; minThickness: number; lengthRatio: number; widenessRatio: number },
): number[][] {
  const base = index * head.stride
  // The vert shader's a_normal is EXACTLY what the instance stored at base+2/base+3 (the NEGATED
  // edge normal, -n1/-n2) — the head points along the edge toward the target.
  const an1 = head.array[base + 2]
  const an2 = head.array[base + 3]
  const radius = head.array[base + 4]
  const normalLength = Math.hypot(an1, an2) || 1
  const unit = { x: an1 / normalLength, y: an2 / normalLength }
  const pixelsThickness = Math.max(normalLength / u.sizeRatio, u.minThickness)
  const webGLThickness = pixelsThickness * u.cr
  const webGLNodeRadius = (radius * 2 * u.cr) / u.sizeRatio
  const webGLArrowHeadLength = webGLThickness * u.lengthRatio * 2
  const webGLArrowHeadThickness = webGLThickness * u.widenessRatio

  return head.getDefinition().CONSTANT_DATA.map(row => {
    const [da, db, dc] = row
    const x =
      da * (webGLNodeRadius * unit.y)
      + db * ((webGLNodeRadius + webGLArrowHeadLength) * unit.y + webGLArrowHeadThickness * unit.x)
      + dc * ((webGLNodeRadius + webGLArrowHeadLength) * unit.y - webGLArrowHeadThickness * unit.x)
    const y =
      da * (-webGLNodeRadius * unit.x)
      + db * (-(webGLNodeRadius + webGLArrowHeadLength) * unit.x + webGLArrowHeadThickness * unit.y)
      + dc * (-(webGLNodeRadius + webGLArrowHeadLength) * unit.x - webGLArrowHeadThickness * unit.y)
    return [x, y]
  })
}
